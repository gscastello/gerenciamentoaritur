// Conta da avaliação gratuita (sem I/O): compara a versão nova com a que está no ar e decide se há erro novo.
export type Linha = { caso: string; resultado: string };
const RUIM = new Set(["errado", "faltou", "falha"]);
export const ehRuim = (r: string) => RUIM.has(r);

export function placar(ls: Linha[]): Record<string, number> {
  const p: Record<string, number> = {};
  for (const l of ls) p[l.resultado] = (p[l.resultado] ?? 0) + 1;
  return p;
}

/** Casos em que a versão nova deu resultado diferente da base (ou que a base não tem). */
export function diferentes(novo: Linha[], base: Linha[]): string[] {
  const b = new Map(base.map((l) => [l.caso, l.resultado]));
  return novo.filter((l) => b.get(l.caso) !== l.resultado).map((l) => l.caso);
}

/** Depois das 5 repetições: erro novo = a nova erra mais vezes que a base; senão é variação do modelo. */
export function veredito(novo: Linha[][], base: Linha[][], caso: string): "erro_novo" | "variacao" {
  const conta = (rs: Linha[][]) => rs.filter((r) => r.some((l) => l.caso === caso && ehRuim(l.resultado))).length;
  return conta(novo) > conta(base) ? "erro_novo" : "variacao";
}
