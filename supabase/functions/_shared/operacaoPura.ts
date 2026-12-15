// Máquina de estados das operações do atendente (database/159) — PURA, sem rede.
import { chaveDaReservaDoAgente } from "./chaveDaReserva.ts";

export const ESTADOS = ["autorizada", "em_execucao", "concluida", "parcialmente_concluida", "falhou", "interrompida"] as const;
export type EstadoDaOperacao = (typeof ESTADOS)[number];

const PERMITIDAS: Record<EstadoDaOperacao, readonly EstadoDaOperacao[]> = {
  autorizada: ["em_execucao", "interrompida"],
  em_execucao: ["concluida", "parcialmente_concluida", "falhou", "interrompida"],
  interrompida: ["concluida", "falhou"], // só quando a releitura prova
  concluida: [],
  parcialmente_concluida: [],
  falhou: [],
};

export function podeTransicionar(de: EstadoDaOperacao, para: EstadoDaOperacao): boolean {
  return PERMITIDAS[de]?.includes(para) ?? false;
}

export type EstadoDoPedido =
  | "RECEBIDA" | "INTERPRETADA" | "AGUARDANDO_INFORMAÇÃO" | "AGUARDANDO_CONFIRMAÇÃO"
  | "CONCLUÍDA" | "TRANSFERIDA_PARA_HUMANO" | "INTERROMPIDA";

/** bot_pedidos.status -> estado do modelo. 'aberto' é RECEBIDA ou INTERPRETADA (se já há itens). */
export function estadoDoPedido(status: string, temItens = false): EstadoDoPedido {
  switch (status) {
    case "aberto": return temItens ? "INTERPRETADA" : "RECEBIDA";
    case "esperando_cliente": return "AGUARDANDO_INFORMAÇÃO";
    case "esperando_sim": return "AGUARDANDO_CONFIRMAÇÃO";
    case "gravado": return "CONCLUÍDA";
    case "com_equipe": return "TRANSFERIDA_PARA_HUMANO";
    default: return "INTERROMPIDA"; // desistiu, expirado
  }
}

/** Chave de idempotência da operação. Criar usa a chave da reserva (alvo = "data|direcao"). */
export function chaveDaOperacao(msgId: number | string, acao: "criar" | "alterar" | "cancelar" | "espera", alvo: string): string {
  if (acao === "criar" || acao === "espera") {
    const [data, direcao] = alvo.split("|");
    return chaveDaReservaDoAgente(msgId, acao === "espera" ? "espera" : "agente", data, direcao ?? "");
  }
  return `cw-${msgId}-${acao}-${alvo}`;
}

export type PedidoEsperado = {
  trip_date?: string | null;
  direction?: string | null;
  quantity?: number | null;
  ponto?: string | null;
  status: "cancelada" | "confirmada" | "pendente";
  passageiro?: string | null;
};
export type LinhaRelida = {
  trip_date?: string | null;
  direction?: string | null;
  quantity?: number | null;
  ponto?: string | null;
  status?: string | null;
  passageiro?: string | null;
};

/** Compara o que se pediu com a reserva relida do banco; só confere os campos que o pedido traz. */
export function conferirResultado(pedido: PedidoEsperado, linha: LinhaRelida | null | undefined): { ok: boolean; divergencias: string[] } {
  if (!linha) return { ok: false, divergencias: ["reserva não encontrada na releitura"] };
  const divergencias: string[] = [];
  const campos: [string, unknown, unknown][] = [
    ["data", pedido.trip_date, linha.trip_date],
    ["sentido", pedido.direction, linha.direction],
    ["quantidade", pedido.quantity, linha.quantity],
    ["ponto", pedido.ponto, linha.ponto],
    ["passageiro", pedido.passageiro, linha.passageiro],
    ["status", pedido.status, linha.status],
  ];
  for (const [nome, esperado, lido] of campos) {
    if (esperado != null && esperado !== lido) divergencias.push(`${nome}: esperado ${esperado}, lido ${lido ?? "vazio"}`);
  }
  return { ok: divergencias.length === 0, divergencias };
}
