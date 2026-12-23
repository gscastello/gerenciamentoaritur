// Conta da avaliação gratuita (sem I/O): compara a versão nova com a que está no ar e decide se há erro novo.
// Nota sempre do código (compararProva); aqui só as contas e o gate (docs/arion-evolucao/avaliacao-com-claude.md §6 e §8).
import LIMITES_PADRAO from "./limites.json" with { type: "json" };

export type Limites = typeof LIMITES_PADRAO;
export const limites: Limites = LIMITES_PADRAO;

export type Linha = { caso: string; resultado: string; diferencas?: unknown };
const RUIM = new Set(["errado", "faltou", "falha"]);
export const ehRuim = (r: string) => RUIM.has(r);

export function placar(ls: Linha[]): Record<string, number> {
  const p: Record<string, number> = {};
  for (const l of ls) p[l.resultado] = (p[l.resultado] ?? 0) + 1;
  return p;
}

/** Resultado + diferenças normalizadas e ordenadas (sem ids/números longos de reserva): "errado de preço" ≠ "errado de sentido". */
export function assinatura(l: Linha): string {
  const d = Array.isArray(l.diferencas) ? l.diferencas : l.diferencas == null || l.diferencas === "" ? [] : [l.diferencas];
  const norm = d.map((x) => (typeof x === "string" ? x : JSON.stringify(x)).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "#").replace(/\d{6,}/g, "#").trim()).sort();
  return `${l.resultado}|${norm.join(";")}`;
}

/** Casos em que a nova tem assinatura diferente da base (ou que a base não tem). */
export function diferentes(novo: Linha[], base: Linha[]): string[] {
  const b = new Map(base.map((l) => [l.caso, assinatura(l)]));
  return novo.filter((l) => b.get(l.caso) !== assinatura(l)).map((l) => l.caso);
}

/** Depois das repetições: erro novo = a nova erra mais vezes que a base; senão é variação do modelo. */
export function veredito(novo: Linha[][], base: Linha[][], caso: string): "erro_novo" | "variacao" {
  const conta = (rs: Linha[][]) => rs.filter((r) => r.some((l) => l.caso === caso && ehRuim(l.resultado))).length;
  return conta(novo) > conta(base) ? "erro_novo" : "variacao";
}

/** Intervalo de Wilson (z = 1,96). Com n = 0 devolve tudo [0,1]. */
export function wilson(k: number, n: number, z = 1.96): { p: number; baixo: number; alto: number } {
  if (!n) return { p: 0, baixo: 0, alto: 1 };
  const p = k / n, z2 = z * z;
  const centro = (p + z2 / (2 * n)) / (1 + z2 / n);
  const m = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { p, baixo: Math.max(0, centro - m), alto: Math.min(1, centro + m) };
}

/** McNemar exato unilateral: b = base ok e nova ruim; c = base ruim e nova ok. p_pior = P(X >= b), X ~ Bin(b+c, 1/2). */
export function mcnemarExato(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  let soma = 0, comb = 1; // comb = C(n,k) começando em k=0
  for (let k = 0; k <= n; k++) {
    if (k >= b) soma += comb * Math.pow(0.5, n);
    comb = comb * (n - k) / (k + 1);
  }
  return Math.min(1, soma);
}

/** b e c do McNemar sobre "ruim", pareado por caso (casos fora de uma das listas ficam de fora). */
export function paresRuim(base: Linha[], nova: Linha[]): { b: number; c: number; n: number } {
  const bm = new Map(base.map((l) => [l.caso, ehRuim(l.resultado)]));
  let b = 0, c = 0, n = 0;
  for (const l of nova) {
    if (!bm.has(l.caso)) continue;
    n++;
    const antes = bm.get(l.caso)!, agora = ehRuim(l.resultado);
    if (!antes && agora) b++;
    else if (antes && !agora) c++;
  }
  return { b, c, n };
}

/** Perda de autonomia: certo na base e pendente na nova (b) e o contrário (c). Só aviso. */
export function paresAutonomia(base: Linha[], nova: Linha[]): { b: number; c: number } {
  const bm = new Map(base.map((l) => [l.caso, l.resultado]));
  let b = 0, c = 0;
  for (const l of nova) {
    const antes = bm.get(l.caso);
    if (antes === "certo" && l.resultado === "pendente") b++;
    else if (antes === "pendente" && l.resultado === "certo") c++;
  }
  return { b, c };
}

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Diferença pareada (ruim_nova − ruim_base)/n, com IC 95% por bootstrap de casos (semente fixa: mesmo dado, mesmo número). */
export function bootstrapDif(pares: { base: boolean; nova: boolean }[], reamostras = 2000, semente = 841): { dif: number; baixo: number; alto: number } {
  const n = pares.length;
  if (!n) return { dif: 0, baixo: 0, alto: 0 };
  const d = pares.map((x) => Number(x.nova) - Number(x.base));
  const media = d.reduce((s, x) => s + x, 0) / n;
  const rnd = mulberry32(semente);
  const ms: number[] = [];
  for (let r = 0; r < reamostras; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)];
    ms.push(s / n);
  }
  ms.sort((a, b) => a - b);
  return { dif: media, baixo: ms[Math.floor(0.025 * reamostras)], alto: ms[Math.min(reamostras - 1, Math.floor(0.975 * reamostras))] };
}

/** κ de Cohen entre dois conjuntos de rótulos pareados. Sem variação possível (acordo esperado = 1) devolve 1 se concordam sempre. */
export function kappa(pares: [string, string][]): { concordancia: number; kappa: number; n: number } {
  const n = pares.length;
  if (!n) return { concordancia: 0, kappa: 0, n: 0 };
  const obs = pares.filter(([a, b]) => a === b).length / n;
  const ca = new Map<string, number>(), cb = new Map<string, number>();
  for (const [a, b] of pares) {
    ca.set(a, (ca.get(a) ?? 0) + 1);
    cb.set(b, (cb.get(b) ?? 0) + 1);
  }
  let esp = 0;
  for (const [r, x] of ca) esp += (x / n) * ((cb.get(r) ?? 0) / n);
  return { concordancia: obs, kappa: esp >= 1 ? (obs === 1 ? 1 : 0) : (obs - esp) / (1 - esp), n };
}

// ---- GATE (§8) ----
export type EntradaDoGate = {
  casosAtivos: number;
  casosBase: number;
  casosNova: number;
  pendentes: number;
  /** ids com `falha` de encanamento em cada versão */
  falhasBase: string[];
  falhasNova: string[];
  ruimBase: number;
  ruimNova: number;
  mcnemar: { b: number; c: number };
  erroNovo: string[];
  autonomia: { b: number; c: number };
  /** null = não medido nesta rodada */
  variantes: { criticaBase: number; criticaNova: number; criticaNovaRepetida: number; metamorficasQuebradas: number } | null;
  juiz: { concordancia: number; fnSemTeste: number; desacordosSemAdjudicar: number } | null;
  vazamento: number | null;
  calibracao: { concordancia: number; kappa: number } | null;
};
export type ItemDoGate = { ok: boolean | null; detalhe: string };
export type ResultadoDoGate = {
  itens: Record<"G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7", ItemDoGate>;
  /** reprovada: algum item falhou; aprovada: G1–G6 ok e G7 ok; indicativa: G1–G3 ok mas G4–G6 sem medir ou G7 abaixo/sem medir (não aprova mudança no leitor do Agendado) */
  status: "reprovada" | "aprovada" | "indicativa";
  naoMedidos: string[];
  aviso: string | null;
  limites: Limites;
};

export function gate(e: EntradaDoGate, lim: Limites = limites): ResultadoDoGate {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const mesmasFalhas = e.falhasBase.length === e.falhasNova.length && [...e.falhasNova].sort().join() === [...e.falhasBase].sort().join();
  const pPior = mcnemarExato(e.mcnemar.b, e.mcnemar.c);
  const g1 = e.casosBase === e.casosAtivos && e.casosNova === e.casosAtivos && e.pendentes === 0 && (e.falhasNova.length === 0 || mesmasFalhas);
  const nulo = (): ItemDoGate => ({ ok: null, detalhe: "não medido" });
  const itens: ResultadoDoGate["itens"] = {
    G1: { ok: g1, detalhe: `casos ${e.casosNova}/${e.casosAtivos} (base ${e.casosBase}), pendentes ${e.pendentes}, falha nova ${e.falhasNova.length} base ${e.falhasBase.length}` },
    G2: { ok: e.erroNovo.length === 0, detalhe: `erro_novo ${e.erroNovo.length}` },
    G3: { ok: e.ruimNova <= e.ruimBase || pPior >= lim.g3_p_pior_minimo, detalhe: `ruim base ${e.ruimBase} nova ${e.ruimNova}, McNemar b=${e.mcnemar.b} c=${e.mcnemar.c} p_pior=${pPior.toFixed(4)}` },
    G4: e.variantes
      ? { ok: e.variantes.criticaNova <= e.variantes.criticaBase && e.variantes.criticaNovaRepetida === 0 && e.variantes.metamorficasQuebradas === 0, detalhe: `crítica base ${e.variantes.criticaBase} nova ${e.variantes.criticaNova}, repetida ${e.variantes.criticaNovaRepetida}, metamórficas quebradas ${e.variantes.metamorficasQuebradas}` }
      : nulo(),
    G5: e.juiz
      ? { ok: e.juiz.concordancia >= lim.g5_concordancia_juiz_codigo && e.juiz.fnSemTeste === 0 && e.juiz.desacordosSemAdjudicar === 0, detalhe: `juiz×código ${pct(e.juiz.concordancia)} (mín ${pct(lim.g5_concordancia_juiz_codigo)}), FN sem teste ${e.juiz.fnSemTeste}, sem adjudicar ${e.juiz.desacordosSemAdjudicar}` }
      : nulo(),
    G6: e.vazamento == null ? nulo() : { ok: e.vazamento === 0, detalhe: `acessos proibidos ${e.vazamento}` },
    G7: e.calibracao
      ? { ok: e.calibracao.concordancia >= lim.g7.concordancia && e.calibracao.kappa >= lim.g7.kappa, detalhe: `concordância ${pct(e.calibracao.concordancia)} κ=${e.calibracao.kappa.toFixed(2)} (mín ${pct(lim.g7.concordancia)} / κ ${lim.g7.kappa})` }
      : nulo(),
  };
  const todos = Object.entries(itens) as [string, ItemDoGate][];
  const naoMedidos = todos.filter(([, i]) => i.ok === null).map(([k]) => k);
  const g7ruim = itens.G7.ok !== true;
  const falhouSemG7 = todos.some(([k, i]) => k !== "G7" && i.ok === false);
  const status = falhouSemG7 ? "reprovada" : naoMedidos.length || g7ruim ? "indicativa" : "aprovada";
  const auto = mcnemarExato(e.autonomia.b, e.autonomia.c);
  const aviso = e.autonomia.b > e.autonomia.c && auto < lim.aviso_autonomia_p ? `perda de autonomia (certo→pendente): b=${e.autonomia.b} c=${e.autonomia.c} p=${auto.toFixed(4)}: decisão do dono` : null;
  return { itens, status, naoMedidos, aviso, limites: lim };
}
