// Calibração (G7), parte pura: o simulador concorda com a produção? Compara a nota do simulador com a das rodadas pagas
// antigas `atendente-*` (bot_avaliacoes, já no espelho: US$ 0). docs/arion-evolucao/avaliacao-com-claude.md §6.4.
import { kappa } from "./avaliarPura.ts";

type Acao = { tipo?: string; cancelada?: boolean; trip_date?: string; direction?: string; quantity?: number };
export type Avaliacao = { caso_id: string; rodada: string; resultado: string; criado_em?: string; lido?: { acoes?: Acao[] } | null };
export type Producao = { caso: string; resultado: string; primeira: string | null };
type LinhaSim = { caso: string; resultado: string; acoes?: Acao[] };

const primeiraCriar = (acoes?: Acao[]) => {
  const a = (acoes ?? []).find((x) => x.tipo === "criar" && !x.cancelada);
  return a ? `${a.trip_date}|${a.direction}|${a.quantity}` : null;
};

/** A avaliação mais recente de cada caso entre as rodadas `atendente-*` (modelo de produção). Erro de encanamento fica de fora. */
export function producaoMaisRecente(avs: Avaliacao[]): Producao[] {
  const por = new Map<string, Avaliacao>();
  for (const a of avs) {
    if (!a.rodada?.startsWith("atendente") || a.resultado === "erro") continue;
    const antes = por.get(a.caso_id);
    if (!antes || Date.parse(a.criado_em ?? "") >= Date.parse(antes.criado_em ?? "")) por.set(a.caso_id, a);
  }
  return [...por.values()].map((a) => ({ caso: a.caso_id.slice(0, 8), resultado: a.resultado, primeira: primeiraCriar(a.lido?.acoes) }));
}

/** Concordância de resultado (+κ) e da primeira reserva criada (dia, sentido e quantidade). `faltando` = casos da produção que o simulador não rodou. */
export function calibrar(prod: Producao[], sim: LinhaSim[]) {
  const s = new Map(sim.map((l) => [l.caso, l]));
  const pares = prod.filter((p) => s.has(p.caso));
  const k = kappa(pares.map((p) => [p.resultado, s.get(p.caso)!.resultado]));
  const comAcao = pares.filter((p) => p.primeira || primeiraCriar(s.get(p.caso)!.acoes));
  const iguais = comAcao.filter((p) => p.primeira === primeiraCriar(s.get(p.caso)!.acoes)).length;
  return {
    n: pares.length, concordancia: k.concordancia, kappa: k.kappa,
    primeiraAcao: { n: comAcao.length, concordancia: comAcao.length ? iguais / comAcao.length : 0 },
    faltando: prod.filter((p) => !s.has(p.caso)).map((p) => p.caso),
  };
}
