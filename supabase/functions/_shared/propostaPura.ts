// Passo 1.5 (#841): montagem pura dos argumentos de uma proposta do Assistente. Sem I/O, sem ligação ainda
// (passo 1.6). Regra de preço (prompt mestre 3.2): `valor_dito` NUNCA vira p_unit_price; é guardado à parte
// (valorSolicitado) e só vira preço por exceção aprovada no banco. Sem preço na tabela = null + a_confirmar, nunca 0.
import { type Acao, type AcaoCriar, type AcaoMudar, NOME_DA_CIDADE_DO_LUGAR, NOME_DO_TIPO } from "./assistentePuro.ts";
import { MENSAGEM_MEMORIA } from "./memoriaPura.ts";

export type TipoDeProposta =
  | "criar" | "mudar" | "cancelar" | "lancar_rascunho" | "descartar_rascunho"
  | "costume" | "instruir_cliente" | "ensinar" | "ensinar_lugar" | "resolver_pendencia"
  | "memoria_salvar" | "memoria_corrigir" | "memoria_remover";
export type EstadoDaProposta = "aguardando" | "concluida" | "falhou" | "recusada" | "expirada" | "substituida";
export type PropostaParaGravar = {
  tipo: TipoDeProposta;
  args: Record<string, unknown>;
  resumo: string;
  reservaId: string | null;
  alvoId: string | null;
  precoOficial: number | null;
  valorSolicitado: number | null;
};

export type CriacaoSemPreco = Omit<AcaoCriar, "valor_unitario" | "aviso">;
export type Mudancas = Omit<AcaoMudar, "tipo" | "reserva_id" | "resumo_atual" | "valor_unitario">;
export type ReservaAtual = { id: string; data: string; direcao: "ida" | "volta"; pontoId: string | null; tipo: string };

const precoValido = (p: number | null | undefined): number | null => (typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null);

/** Valor que o sócio pediu e difere da tabela (null se igual ou ausente): vai para a proposta, não para o preço. */
export function valorSolicitado(dito: number | null | undefined, oficial: number | null): number | null {
  const d = precoValido(dito);
  return d != null && d !== oficial ? d : null;
}

export function argsDeCriacao(a: CriacaoSemPreco, preco: number | null, chave: string, area: string | null): Record<string, unknown> {
  const encomenda = a.tipo_reserva === "encomenda";
  const oficial = encomenda ? null : precoValido(preco);
  const aConfirmar = [
    ...(!encomenda && oficial == null ? ["valor"] : []),
    ...(/a confirmar/i.test(a.embarque ?? "") ? ["endereco"] : []),
  ];
  return {
    p_trip_date: a.data,
    p_direction: a.sentido,
    p_customer_name: a.nome,
    p_customer_phone: a.telefone,
    p_type: a.tipo_reserva,
    p_route_point_code: a.ponto,
    p_quantity: a.quantidade,
    p_unit_price: oficial, // nunca valor_dito; null = sem valor (nunca 0)
    p_payment_method: a.pagamento,
    p_pickup_neighborhood: a.bairro,
    p_pickup_detail: a.embarque,
    p_dropoff_location: a.desembarque,
    p_dropoff_area: a.desembarque ? area : null,
    p_status: "confirmada",
    p_extra_data: { origem: "assistente", ...(aConfirmar.length ? { a_confirmar: aConfirmar } : {}) },
    p_whatsapp_source_message_id: chave,
  };
}

export function argsDeMudanca(
  m: Mudancas,
  atual: ReservaAtual,
  preco: number | null,
): { move: Record<string, unknown> | null; edit: Record<string, unknown> | null; valorSolicitado: number | null } {
  const move = m.nova_data || m.novo_sentido || m.novo_ponto
    ? {
        p_reservation_id: atual.id,
        p_new_trip_date: m.nova_data ?? atual.data,
        p_new_direction: m.novo_sentido ?? atual.direcao,
        p_new_route_point_code: m.novo_ponto ?? atual.pontoId,
      }
    : null;
  const detalhes: Record<string, unknown> = {};
  if (m.embarque) detalhes.pickup_detail = m.embarque;
  if (m.bairro) detalhes.pickup_neighborhood = m.bairro;
  if (m.desembarque) detalhes.dropoff_location = m.desembarque;
  if (m.pagamento) detalhes.payment_method = m.pagamento;
  const oficial = atual.tipo === "encomenda" ? null : precoValido(preco);
  if (oficial != null) detalhes.unit_price = oficial;
  const contato: Record<string, string> = {};
  if (m.nome) contato.name = m.nome;
  if (m.telefone) contato.phone = m.telefone;
  const edita = Object.keys(detalhes).length || m.quantidade != null || Object.keys(contato).length || m.pago != null;
  return {
    move,
    edit: edita
      ? {
          p_reservation_id: atual.id,
          p_details: Object.keys(detalhes).length ? detalhes : null,
          p_quantity: m.quantidade,
          p_contact: Object.keys(contato).length ? contato : null,
          // valor total da reserva vem do banco na execução (não do navegador): só o marcador pago/método
          p_paid: m.pago == null ? null : { paid: m.pago, method: m.pagamento ?? undefined },
        }
      : null,
    valorSolicitado: atual.tipo === "encomenda" ? null : valorSolicitado(m.valor_dito, oficial),
  };
}

const TEXTOS: Record<string, string> = {
  NAO_ENCONTRADA: "Não consegui localizar a reserva.",
  VARIAS_RESERVAS: "Encontrei duas reservas compatíveis. Preciso que você identifique a correta.",
  EXPIRADA: "A proposta expirou. Vou atualizar as informações.",
  PRECO_MUDOU: "O preço da tabela mudou. Peça de novo para eu propor com o preço atual.",
  RESERVA_MUDOU: "A reserva mudou depois da proposta. Peça de novo para eu propor com os dados atuais.",
  SEM_PERMISSAO: "Não tenho permissão para executar essa operação.",
  FALHOU: "A alteração não foi concluída. Nenhum dado foi modificado.",
  INTERROMPIDA: "A operação foi interrompida e precisa de revisão.",
  SUBSTITUIDA: "Essa proposta foi substituída por outra mais nova.",
  RECUSADA: "Proposta recusada. Nada foi alterado.",
  SUBSTITUICAO_INVALIDA: "Não encontrei a proposta que você quer corrigir. Nada foi criado.",
  PROPOSTA_JA_DECIDIDA: "A proposta que você quer corrigir já foi decidida ou venceu. Nada foi criado; peça de novo.",
  // memória da administração (207): as frases do servidor (memoriaPura) e os códigos de papel, escopo, versão e limite
  ...MENSAGEM_MEMORIA,
  MEMORIA_NAO_ENCONTRADA: "Não encontrei essa memória (ela pode ter sido removida ou não ser sua).",
  MEMORIA_MUDOU: "A memória mudou depois da proposta. Consulte de novo e peça outra vez.",
  MEMORIA_GLOBAL_SO_ADMIN: "Só o admin guarda memória global.",
  MEMORIA_CRITICA_SO_ADMIN: "Memória sobre preço, horário, vaga, cancelamento, permissão, fato ou regra só o admin guarda.",
  LIMITE_DE_MEMORIAS: "Limite de memórias atingido: arquive ou remova alguma antes.",
  PARAMETRO_INVALIDO: "Pedido de memória inválido.",
  SEM_IDENTIDADE: "Não consegui identificar quem pediu.",
};
export function codigoParaTexto(codigo: string): string {
  return TEXTOS[String(codigo ?? "").toUpperCase()] ?? TEXTOS.FALHOU;
}

// ---------------------------------------------------------------------------
// Resumo estruturado do cartão (#841 §5.5): uma linha "Rótulo: valor" por campo, que o CartaoDeOperacao.jsx
// separa em linhas. Cabeçalho (Passageiro/Reserva/Viagem) + um bloco Campo/Atual/Novo por alteração.
// Nunca telefone (nem o número novo): o texto vai para assistente_propostas.resumo e para o histórico.
// ---------------------------------------------------------------------------
export type Campo = { rotulo: string; atual: string | null; novo: string };
type Original = Record<string, unknown> | null | undefined;

const dia = (iso: string) => iso.split("-").reverse().slice(0, 2).join("/");
const sentidoTxt = (s: unknown) => (s === "ida" ? "Ida" : s === "volta" ? "Volta" : null);
const real = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? `R$ ${n.toFixed(2).replace(".", ",")}` : null);
const viagem = (data: unknown, sentido: unknown) => [sentidoTxt(sentido), typeof data === "string" ? dia(data) : null].filter(Boolean).join(" ") || null;
const NOME_DA_CATEGORIA: Record<string, string> = {
  fato: "Fato", localidade: "Lugar", endereco: "Endereço", apelido: "Apelido", regra_operacional: "Regra da operação", linguagem: "Jeito de falar",
  preferencia_atendimento: "Preferência de atendimento", instrucao_cliente: "Instrução sobre cliente", procedimento: "Procedimento",
};
const validade = (iso: string | null) => (iso ? dia(iso.slice(0, 10)) : null);
/** A linha é "Rótulo: valor" e o parser do cartão corta a primeira linha em "→": sem quebra de linha, sem seta. */
const limpo = (v: unknown) => String(v ?? "").replace(/\s*\n\s*/g, " ").replace(/→/g, ">").trim();

export function cabecalhoDaProposta(a: Acao, nomes: Record<string, string> = {}, o?: Original): [string, string][] {
  const out: [string, string | null][] = [];
  const curto = (id: unknown) => (typeof id === "string" && id ? id.slice(0, 8) : null);
  switch (a.tipo) {
    case "retomar_operacao":
      break; // o resumo já vem montado (resumoDaRetomada)
    case "criar":
      out.push(["Passageiro", a.nome || "(sem nome)"], ["Viagem", viagem(a.data, a.sentido)], ["Tipo", a.tipo_reserva === "encomenda" ? "Encomenda" : "Passagem"]);
      break;
    case "mudar":
    case "cancelar":
      out.push(["Passageiro", (o?.nome as string) || a.resumo_atual.split(" · ")[1] || "(sem nome)"], ["Reserva", curto(a.reserva_id)], ["Viagem", viagem(o?.data, o?.direcao) ?? a.resumo_atual.split(" · ")[0]]);
      break;
    case "lancar_rascunho":
    case "descartar_rascunho":
      out.push(["Passageiro", a.resumo_atual.split(" · ")[1] ?? "(sem nome)"], ["Rascunho", curto(a.rascunho_id)], ["Viagem", a.resumo_atual.split(" · ")[0]]);
      break;
    case "resolver_pendencia":
      out.push(["Pendência", a.resumo_atual], ["Código", curto(a.pendencia_id)]);
      break;
    case "costume":
      out.push(["Passageiro", a.cliente_nome], ["Sentido", sentidoTxt(a.sentido)]);
      break;
    case "instruir_cliente":
      out.push(["Passageiro", a.cliente_nome], a.risco ? ["Risco", a.risco === "critico" ? "crítico" : "baixo"] : ["Risco", null]);
      break;
    case "ensinar":
      out.push(["Lição", NOME_DO_TIPO[a.licao_tipo]]);
      if (a.previa) out.push(["Categoria", NOME_DA_CATEGORIA[a.previa.categoria] ?? a.previa.categoria], ["Risco", a.previa.risco === "critico" ? "crítico" : "baixo"]);
      break;
    case "ensinar_lugar":
      out.push(["Lugar", a.nome]);
      break;
    case "memoria_salvar":
      out.push(["Memória", NOME_DA_CATEGORIA[a.categoria] ?? a.categoria], ["Valerá para", a.escopo === "global" ? "toda a administração" : "só você"]);
      break;
    case "memoria_corrigir":
      out.push(["Memória", NOME_DA_CATEGORIA[a.categoria] ?? a.categoria], ["Código", curto(a.memoria_id)]);
      break;
    case "memoria_remover":
      out.push(["Memória", NOME_DA_CATEGORIA[a.categoria] ?? a.categoria], ["Código", curto(a.memoria_id)]);
      break;
  }
  return out.filter((x): x is [string, string] => !!x[1]).map(([r, v]) => [r, limpo(v)]);
}

/** O que muda, campo a campo. `o` = reserva como está hoje (só em "mudar"); sem ela o Atual fica em branco. */
export function camposDaProposta(a: Acao, nomes: Record<string, string> = {}, o?: Original): Campo[] {
  const c: Campo[] = [];
  const ponto = (p: unknown) => (p ? (nomes[String(p)] ?? String(p)) : null);
  const novo = (rotulo: string, atual: unknown, v: unknown) => {
    if (v != null && v !== "" && v !== false) c.push({ rotulo, atual: atual == null || atual === "" ? null : limpo(atual), novo: limpo(v) });
  };
  switch (a.tipo) {
    case "criar": {
      const onde = a.tipo_reserva === "encomenda" ? a.embarque : [ponto(a.ponto), a.bairro, a.embarque].filter(Boolean).join(", ");
      novo("Quantidade", null, a.tipo_reserva === "encomenda" ? null : a.quantidade);
      novo("Embarque", null, onde);
      novo("Desembarque", null, a.desembarque);
      novo("Pagamento", null, a.pagamento);
      novo("Valor da tabela", null, a.tipo_reserva === "encomenda" ? "sem valor (encomenda)" : a.valor_unitario == null ? "sem valor (a confirmar)" : `${real(a.valor_unitario)} cada${a.quantidade > 1 ? ` (total ${real(a.valor_unitario * a.quantidade)})` : ""}`);
      break;
    }
    case "mudar":
      novo("Data", o && viagem(o.data, null), a.nova_data && dia(a.nova_data));
      novo("Sentido", sentidoTxt(o?.direcao), sentidoTxt(a.novo_sentido));
      novo("Ponto", ponto(o?.pontoId), ponto(a.novo_ponto));
      novo("Bairro", o?.bairro, a.bairro);
      novo("Embarque", o?.localExato, a.embarque);
      novo("Desembarque", o?.desembarque, a.desembarque);
      novo("Quantidade", o?.quantidade, a.quantidade);
      novo("Nome", o?.nome, a.nome);
      if (a.telefone) c.push({ rotulo: "Telefone", atual: null, novo: "atualizado" });
      novo("Pagamento", null, a.pagamento);
      if (a.pago != null) c.push({ rotulo: "Pagamento feito", atual: o ? (o.pago ? "pago" : "não pago") : null, novo: a.pago ? "pago" : "não pago" });
      novo("Valor da tabela", real(o?.valorUnit), real(a.valor_unitario));
      break;
    case "costume":
      novo("Embarque de costume", null, a.ponto ? [ponto(a.ponto), a.bairro, a.embarque].filter(Boolean).join(", ") : "varia");
      novo("Desembarque de costume", null, a.desembarque);
      break;
    case "instruir_cliente":
      novo("Instrução", null, a.texto);
      if (a.risco === "critico") novo("Antes de valer", null, "instrução de risco crítico: só o admin registra");
      break;
    case "ensinar":
      novo("Ensino", null, `${a.titulo} - ${a.conteudo}`);
      if (a.previa?.mesmo_titulo?.conflito) novo("Conflito", null, "já existe lição com este título: o seu texto entra como sugestão e não troca a que vale");
      if (a.previa?.parecidas.length) novo("Parecida com", null, a.previa.parecidas.map((l) => l.title).join("; "));
      if (a.previa?.risco === "critico") novo("Antes de valer", null, "só vale depois da sua aprovação, do teste e do replay");
      break;
    case "ensinar_lugar":
      novo("Fica em", null, a.cidade === "sao_luis" ? `bairro ${a.bairro} (São Luís)` : NOME_DA_CIDADE_DO_LUGAR[a.cidade]);
      break;
    case "memoria_salvar":
      novo("Texto", null, a.conteudo);
      novo("Vale até", null, validade(a.expira_em));
      break;
    case "memoria_corrigir":
      novo("Texto", a.anterior, a.conteudo);
      novo("Vale até", null, validade(a.expira_em));
      break;
    case "memoria_remover":
      novo("Texto", a.anterior.length > 40 ? `${a.anterior.slice(0, 40)}...` : a.anterior, "será esquecido (o texto é apagado)");
      break;
    case "cancelar":
    case "lancar_rascunho":
    case "descartar_rascunho":
    case "resolver_pendencia":
    case "retomar_operacao":
      break;
  }
  return c;
}

export function formatarResumo(cabecalho: [string, string][], campos: Campo[]): string {
  return [
    ...cabecalho.map(([r, v]) => `${r}: ${v}`),
    ...campos.flatMap((x) => [`Campo: ${x.rotulo}`, ...(x.atual != null ? [`Atual: ${x.atual}`] : []), `Novo: ${x.novo}`]),
  ].join("\n");
}

/** Resumo/descrição estruturado de uma proposta. */
export const resumoEstruturado = (a: Acao, nomes: Record<string, string> = {}, o?: Original): string =>
  formatarResumo(cabecalhoDaProposta(a, nomes, o), camposDaProposta(a, nomes, o));
