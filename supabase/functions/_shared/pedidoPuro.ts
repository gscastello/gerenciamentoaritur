// supabase/functions/_shared/pedidoPuro.ts
//
// Andamento do PEDIDO do atendente (issue #655; linha de bot_pedidos, database/150) — PURO, sem rede.
// Diz o que falta, qual é o próximo passo e monta o resumo sem IA. Não interpreta o cliente.
import { bloco } from "./confirmacaoAoCliente.ts";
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
    Object.entries(i.campos).filter(([, v]) => v != null && v !== "").sort(([a], [b]) => a.localeCompare(b)),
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
