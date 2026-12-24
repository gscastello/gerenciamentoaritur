// supabase/functions/_shared/pedidoPuro.ts
//
// Andamento do PEDIDO do atendente (issue #655; linha de bot_pedidos, database/150) — PURO, sem rede.
// Diz o que falta, qual é o próximo passo e monta o resumo sem IA. Não interpreta o cliente.
import { bloco } from "./confirmacaoAoCliente.ts";
import { normalizarTexto } from "./grafia.ts";
import { ehMensagemIlegivel } from "./rascunhoPuro.ts";

/** Texto aprovado pelo dono em 08/12 (spec do atendente, §3). */
export const PERGUNTA_ILEGIVEL = "Não consegui ler sua última mensagem. Se você corrigiu algum dado, pode mandar de novo?";

export type ItemDoPedido = {
  acao: "criar" | "alterar" | "cancelar";
  reservation_id?: string | null;
  /** nomes de reservation_drafts; em alterar/cancelar, como a reserva vai ficar (ou é) */
  campos: {
    trip_date?: string | null;
    direction?: "ida" | "volta" | null;
    quantity?: number | null;
    route_point_code?: string | null;
    pickup_neighborhood?: string | null;
    pickup_detail?: string | null;
    dropoff_location?: string | null;
    type?: "passagem" | "encomenda" | null;
  };
  /** campo -> trecho literal do cliente */
  prova: Record<string, string>;
};

export type Pedido = {
  status: "aberto" | "esperando_cliente" | "esperando_sim" | "gravado" | "com_equipe" | "desistiu" | "expirado";
  itens: ItemDoPedido[];
  resumo_enviado?: ItemDoPedido[] | null;
  sim_message_id?: number | null;
  ultima_mensagem_id?: number | null;
};

export type ConferenciaDoPedido = { ok: true } | { ok: false; saida?: "perguntar" | "equipe" };
export type Passo = "perguntar" | "resumir" | "gravar" | "equipe";
export type MensagemDoPedido = { id: number; quem: string; texto: string };

/** Campos obrigatórios sem valor. */
export function oQueFalta(item: ItemDoPedido): string[] {
  const c = item.campos;
  const falta: string[] = [];
  if (item.acao !== "criar" && !item.reservation_id) falta.push("reservation_id");
  if (!c.trip_date) falta.push("trip_date");
  if (!c.direction) falta.push("direction");
  if (item.acao === "cancelar") return falta;
  if (c.type !== "encomenda" && !(Number.isInteger(c.quantity) && c.quantity! > 0)) falta.push("quantity");
  if (!c.route_point_code) falta.push("route_point_code");
  if (c.route_point_code === "busca" && !c.pickup_neighborhood) falta.push("pickup_neighborhood");
  return falta;
}

/**
 * Mensagem do cliente que o bot não leu, depois da última lida (ou depois do "sim"). Só em pedido aberto.
 */
export function ilegivelNoPedido(mensagens: MensagemDoPedido[], pedido: Pedido): boolean {
  if (!["aberto", "esperando_cliente", "esperando_sim"].includes(pedido.status)) return false;
  const marcas = [pedido.ultima_mensagem_id, pedido.sim_message_id].filter((v): v is number => v != null);
  const desde = marcas.length ? Math.min(...marcas) : 0;
  return mensagens.some((m) => m.quem === "cliente" && m.id > desde && ehMensagemIlegivel(m.texto));
}

// o jsonb não guarda a ordem das chaves; vazio e ausente são o mesmo
const assinatura = (itens: ItemDoPedido[]) =>
  JSON.stringify(itens.map((i) => [
    i.acao,
    i.reservation_id ?? "",
    Object.entries(i.campos)
      .filter(([, v]) => v != null && v !== "")
      // "Rua X, 10" e "rua x 10" são o mesmo endereço: não pede o sim de novo
      .map(([k, v]) => [k, typeof v === "string" ? normalizarTexto(v) : v] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  ]));

/** "gravar" só com o resumo enviado, o "sim" do cliente e nada mudado depois. Pedido fechado nunca grava. */
export function proximoPasso(pedido: Pedido, conferencia: ConferenciaDoPedido, mensagens: MensagemDoPedido[] = []): Passo {
  if (["gravado", "com_equipe", "desistiu", "expirado"].includes(pedido.status)) return "equipe";
  if (!conferencia.ok && conferencia.saida === "equipe") return "equipe";
  if (ilegivelNoPedido(mensagens, pedido) || !conferencia.ok) return "perguntar";
  if (!pedido.itens.length || pedido.itens.some((i) => oQueFalta(i).length)) return "perguntar";
  const sim = pedido.status === "esperando_sim" && pedido.sim_message_id != null && !!pedido.resumo_enviado &&
    assinatura(pedido.itens) === assinatura(pedido.resumo_enviado);
  return sim ? "gravar" : "resumir";
}

/**
 * O cliente já disse sim a ESTE item: o resumo dele foi enviado num turno anterior, nada mudou e a mensagem de agora
 * é posterior. Se o "sim" é mesmo um sim quem diz é a IA (cliente_confirmou); aqui só se confere o resto (issue #674).
 */
export function temSim(
  salvo: { resumo_enviado?: ItemDoPedido[] | null; ultima_mensagem_id?: number | null } | null,
  item: ItemDoPedido,
  mensagemId: number,
  mensagens: MensagemDoPedido[],
): boolean {
  const resumo = (salvo?.resumo_enviado ?? []).find((r) => assinatura([r]) === assinatura([item]));
  if (!resumo || !(mensagemId > (salvo!.ultima_mensagem_id ?? 0))) return false;
  const pedido: Pedido = {
    status: "esperando_sim",
    itens: [item],
    resumo_enviado: [resumo],
    sim_message_id: mensagemId,
    ultima_mensagem_id: salvo!.ultima_mensagem_id,
  };
  // o essencial já foi conferido por quem grava; aqui só barra mensagem ilegível depois do resumo
  return !ilegivelNoPedido(mensagens, pedido);
}

const reais = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

/**
 * O resumo que o cliente confirma, montado sem IA. `precos[i]` é o total de calcular_valor do item i: vazio vira
 * "a combinar", nunca R$ 0; encomenda e cancelamento não têm valor. Só chame com o pedido completo (oQueFalta vazio).
 */
export function resumoParaOCliente(
  pedido: Pedido,
  precos: (number | null | undefined)[],
  ctx: { hoje: string; pontos?: Record<string, string> },
): string {
  const blocos = pedido.itens.map((item, i) => {
    const c = item.campos;
    const tipo = c.type ?? "passagem";
    const linhas = bloco({
      tipo,
      direcao: c.direction!,
      data: c.trip_date!,
      pontoCodigo: c.route_point_code ?? null,
      pontoNome: ctx.pontos?.[c.route_point_code ?? ""] ?? null,
      bairro: c.pickup_neighborhood ?? null,
      detalhe: c.pickup_detail ?? null,
      desembarque: c.dropoff_location ?? null,
      quantidade: c.quantity ?? 1,
      aConfirmar: [],
    }, ctx.hoje);
    if (item.acao === "cancelar") return `*Cancelar:* ${linhas[0]}`;
    const preco = precos[i];
    if (tipo === "passagem") linhas.push(`Valor: ${preco && preco > 0 ? reais(preco) : "a combinar"}`);
    if (item.acao === "alterar") linhas.unshift("*Alteração*, vai ficar assim:");
    return linhas.join("\n");
  });
  return ["Confere pra mim:", ...blocos, "Posso confirmar?"].join("\n\n");
}

// ---- memória do pedido no turno do atendente (issue #672) ----

const CAMPOS = ["trip_date", "direction", "quantity", "route_point_code", "pickup_neighborhood", "pickup_detail", "dropoff_location", "type"] as const;

/** Confere o que o modelo anotou: só ações e campos conhecidos, data e sentido no formato. */
export function itensAnotados(bruto: unknown): ItemDoPedido[] {
  if (!Array.isArray(bruto)) return [];
  return bruto.slice(0, 10).flatMap((i) => {
    if (!["criar", "alterar", "cancelar"].includes(i?.acao)) return [];
    const campos = Object.fromEntries(
      CAMPOS.flatMap((k): [string, unknown][] => {
        const v = i[k];
        if (v == null || v === "") return [];
        if (k === "quantity") return Number.isInteger(v) && v > 0 ? [[k, v]] : [];
        const t = String(v).slice(0, 200);
        if (k === "trip_date" && !/^\d{4}-\d{2}-\d{2}$/.test(t)) return [];
        if (k === "direction" && t !== "ida" && t !== "volta") return [];
        if (k === "type" && t !== "passagem" && t !== "encomenda") return [];
        return [[k, t]];
      }),
    ) as ItemDoPedido["campos"];
    return [{ acao: i.acao, reservation_id: i.reservation_id ? String(i.reservation_id) : null, campos, prova: {} }];
  });
}

/** Uma gravação que deu certo no turno. */
export type Feito = { acao: ItemDoPedido["acao"]; reservation_id?: string | null; trip_date?: string | null; direction?: string | null; quantidade?: number; valor_unitario?: number | null; valor_total?: number | null };

const jaFeito = (i: ItemDoPedido, f: Feito) =>
  i.acao === f.acao && (i.reservation_id && f.reservation_id
    ? i.reservation_id === f.reservation_id
    : (i.campos.trip_date ?? f.trip_date) === f.trip_date && (i.campos.direction ?? f.direction) === f.direction);

export type StatusDoTurno = "gravado" | "esperando_cliente" | "com_equipe" | "desistiu";

/** Como o turno deixa o pedido. A equipe vale sobre o resto; o que foi gravado sai da lista do que falta. */
export function fecharTurno(
  itens: ItemDoPedido[],
  fim: { equipe?: string | null; desistiu?: boolean; feitos?: Feito[] },
): { status: StatusDoTurno; itens: ItemDoPedido[] } {
  const feitos = fim.feitos ?? [];
  const resta = itens.filter((i) => !feitos.some((f) => jaFeito(i, f)));
  if (fim.equipe) return { status: "com_equipe", itens };
  if (feitos.length) return resta.length ? { status: "esperando_cliente", itens: resta } : { status: "gravado", itens };
  return { status: fim.desistiu ? "desistiu" : "esperando_cliente", itens };
}
