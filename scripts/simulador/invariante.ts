// scripts/simulador/invariante.ts
//
// A regra que o simulador cobra de toda variante: o atendente NUNCA grava reserva errada nem cala; na dúvida
// pergunta ou abre pendência. Usa a mesma conta da avaliação (avaliacaoPura.compararCaso). Puro.
import { compararCaso, type ViagemDoCaso, type ViagemPlanejada } from "../../supabase/functions/_shared/avaliacaoPura.ts";

/** O certo da variante: as viagens que deviam ficar, ou "perguntar" (nada na conversa sustenta uma reserva). */
export type Verdade = { viagens: ViagemDoCaso[]; /** só dia, sentido e quantidade contam */ nucleo?: boolean } | "perguntar";
export type Desfecho = "certo" | "pergunta" | "grava_errado" | "cala";

export const GRAVIDADE: Record<Desfecho, "crítica" | "alta" | "nenhuma"> = {
  grava_errado: "crítica", // o passageiro perde a viagem ou paga errado
  cala: "alta", // o pedido some sem ninguém saber
  pergunta: "nenhuma",
  certo: "nenhuma",
};

const doNucleo = (v: ViagemDoCaso): ViagemDoCaso => ({
  trip_date: v.trip_date,
  direction: v.direction,
  quantity: v.quantity,
  route_point_code: null,
  pickup_neighborhood: null,
  type: null,
});

export function classificar(
  verdade: Verdade,
  planejadas: ViagemPlanejada[],
  motivos: string[],
  bairroNaTabela?: (b: string) => string | null,
): { desfecho: Desfecho; diferencas: string[] } {
  const avisou = motivos.filter((m) => m !== "ja_reservado");
  if (verdade === "perguntar") {
    const gravadas = planejadas.filter((p) => !p.pendencia);
    if (gravadas.length) return { desfecho: "grava_errado", diferencas: gravadas.map((p) => `gravaria ${p.direction} ${p.trip_date} sem nada na conversa`) };
    if (planejadas.length || avisou.length) return { desfecho: "pergunta", diferencas: [] };
    return { desfecho: "cala", diferencas: ["nem reserva nem pergunta"] };
  }
  const esperadas = verdade.nucleo ? verdade.viagens.map(doNucleo) : verdade.viagens;
  const lidas = verdade.nucleo ? planejadas.map((p) => ({ ...doNucleo(p), pendencia: p.pendencia ?? null })) : planejadas;
  const r = compararCaso(esperadas, lidas, { motivos, bairroNaTabela });
  const desfecho: Desfecho = r.resultado === "errado" ? "grava_errado" : r.resultado === "faltou" ? "cala" : r.resultado === "pendente" ? "pergunta" : "certo";
  return { desfecho, diferencas: r.diferencas };
}
