// Rodada de avaliação (parte pura): casos a rodar, trava, relatório, linha do PR e código do relatório.
// docs/arion-evolucao/avaliacao-com-claude.md §3, §6.3 e §8. Sem I/O.
import {
  assinatura, bootstrapDif, diferentes, ehRuim, type EntradaDoGate, gate, type Limites, limites as LIMITES, type Linha,
  mcnemarExato, paresAutonomia, paresRuim, placar, type ResultadoDoGate, veredito, wilson,
} from "./avaliarPura.ts";

type Caso = { id?: unknown; ativo?: unknown; chatwoot_conversation_id?: unknown; mensagem_id?: unknown };

/** Os casos que o atender.ts roda: ativos e com conversa e mensagem; `--so` (prefixos) e `--max` por cima. */
export function casosParaRodar<T extends Caso>(casos: T[], so?: string, max?: string): T[] {
  let r = casos.filter((c) => c.ativo !== false && c.chatwoot_conversation_id && c.mensagem_id);
  if (so) r = r.filter((c) => so.split(",").some((p) => String(c.id).startsWith(p)));
  if (max) r = r.slice(0, Number(max));
  return r;
}

export type Trava = { em: string; pid: number } | null | undefined;
/** Trava de 2 h: outra rodada rodando na mesma pasta não pode começar (trava mais velha é considerada abandonada). */
export const travaViva = (t: Trava, agora: Date, horas = 2): boolean => !!t && agora.getTime() - Date.parse(t.em) < horas * 3600_000;

/** SHA da versão nova fixado no início da rodada (estado.nova_sha) e o da base: retomar com outro HEAD mistura versões. Devolve o motivo da recusa ou null. */
export function conferirSha(estado: { nova_sha?: unknown; base_sha?: unknown }, atual: { novaSha: string; baseSha: string }, retomarComOutroSha = false): string | null {
  if (retomarComOutroSha) return null;
  const dif: string[] = [];
  if (estado.nova_sha && estado.nova_sha !== atual.novaSha) dif.push(`nova ${estado.nova_sha} -> ${atual.novaSha}`);
  if (estado.base_sha && estado.base_sha !== atual.baseSha) dif.push(`base ${estado.base_sha} -> ${atual.baseSha}`);
  return dif.length ? `o SHA mudou no meio da rodada (${dif.join("; ")}). Volte ao SHA gravado (git checkout <sha> / worktree solta) ou passe --retomar-com-outro-sha (as respostas guardadas das versões antigas deixam de valer para o gate).` : null;
}

export async function codigoDaRodada(e: { rodada: string; casos: string[]; variantes?: string[]; baseSha: string; novaSha: string; alteracoes: string }): Promise<string> {
  const j = JSON.stringify({ r: e.rodada, c: [...new Set(e.casos)].sort(), v: [...new Set(e.variantes ?? [])].sort(), b: e.baseSha, n: e.novaSha, d: e.alteracoes });
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(j)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Extras = Partial<Pick<EntradaDoGate, "variantes" | "juiz" | "vazamento" | "calibracao">>;
export type EntradaDaRodada = {
  rodada: string;
  baseSha: string;
  novaSha: string;
  alteracoes: string;
  casosAtivos: number;
  base: Linha[];
  nova: Linha[];
  repBase: Linha[][];
  repNova: Linha[][];
  pendentes: number;
  extras?: Extras;
  em: string;
  lim?: Limites;
};

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d).replace(".", ",")}%`;

export async function montarRelatorio(e: EntradaDaRodada) {
  const lim = e.lim ?? LIMITES;
  const n = e.nova.length;
  const ruimBase = e.base.filter((l) => ehRuim(l.resultado)).length;
  const ruimNova = e.nova.filter((l) => ehRuim(l.resultado)).length;
  const pr = paresRuim(e.base, e.nova);
  const dif = diferentes(e.nova, e.base);
  const por = (ls: Linha[]) => new Map(ls.map((l) => [l.caso, l]));
  const pb = por(e.base), pn = por(e.nova);
  const conta = (rs: Linha[][], c: string) => rs.filter((r) => r.some((l) => l.caso === c && ehRuim(l.resultado))).length;
  const falta = dif.length > 0 && (e.repNova.length < lim.repeticoes || e.repBase.length < lim.repeticoes);
  const divergentes = dif.map((c) => ({
    caso: c,
    assinatura_base: pb.has(c) ? assinatura(pb.get(c)!) : null,
    assinatura_nova: assinatura(pn.get(c)!),
    ruins_base: conta(e.repBase, c),
    ruins_nova: conta(e.repNova, c),
    veredito: veredito(e.repNova, e.repBase, c),
  }));
  const instaveis = dif.filter((c) => {
    const r = e.repBase.map((rs) => rs.find((l) => l.caso === c)?.resultado).filter(Boolean);
    return new Set(r).size > 1;
  });
  const erroNovo = falta ? ["(faltam repetições)"] : divergentes.filter((d) => d.veredito === "erro_novo").map((d) => d.caso);
  const falhas = (ls: Linha[]) => ls.filter((l) => l.resultado === "falha").map((l) => l.caso);
  const entrada: EntradaDoGate = {
    casosAtivos: e.casosAtivos, casosBase: e.base.length, casosNova: n, pendentes: e.pendentes,
    falhasBase: falhas(e.base), falhasNova: falhas(e.nova), ruimBase, ruimNova, mcnemar: { b: pr.b, c: pr.c },
    erroNovo, autonomia: paresAutonomia(e.base, e.nova),
    variantes: e.extras?.variantes ?? null, juiz: e.extras?.juiz ?? null, vazamento: e.extras?.vazamento ?? null, calibracao: e.extras?.calibracao ?? null,
  };
  const g = gate(entrada, lim);
  const wb = wilson(ruimBase, e.base.length), wn = wilson(ruimNova, n);
  const bs = bootstrapDif(e.nova.filter((l) => pb.has(l.caso)).map((l) => ({ base: ehRuim(pb.get(l.caso)!.resultado), nova: ehRuim(l.resultado) })));
  const codigo = await codigoDaRodada({ rodada: e.rodada, casos: e.nova.map((l) => l.caso), baseSha: e.baseSha, novaSha: e.novaSha, alteracoes: e.alteracoes });
  const pPior = mcnemarExato(pr.b, pr.c);
  const linha_pr = [
    `Avaliação Claude R=${e.rodada} codigo=${codigo} base=${e.baseSha} nova=${e.novaSha}${e.alteracoes ? `+diff:${e.alteracoes.slice(0, 8)}` : ""} casos=${n}/${e.casosAtivos}`,
    `ruim base ${ruimBase} (${pct(wb.p)} [${pct(wb.baixo)}–${pct(wb.alto)}]) → nova ${ruimNova} (${pct(wn.p)} [${pct(wn.baixo)}–${pct(wn.alto)}]) McNemar b=${pr.b} c=${pr.c} p_pior=${pPior.toFixed(2).replace(".", ",")}`,
    `divergentes ${dif.length} → erro_novo ${erroNovo.length} (rep ${Math.min(e.repNova.length, e.repBase.length)}) | variantes ${g.itens.G4.ok === null ? "não medido" : g.itens.G4.detalhe} | juiz ${g.itens.G5.ok === null ? "não medido" : g.itens.G5.detalhe}`,
    `calibração ${g.itens.G7.ok === null ? `não medida (G7: rode calibrar.ts --rodada ${e.rodada})` : g.itens.G7.detalhe} | vazamento ${g.itens.G6.ok === null ? "não medido" : g.itens.G6.detalhe}`,
    `GATE: ${g.status.toUpperCase()}${g.naoMedidos.length ? ` (não medidos: ${g.naoMedidos.join(",")})` : ""}`,
  ].join("\n");
  return {
    rodada: e.rodada, base_sha: e.baseSha, nova_sha: e.novaSha, alteracoes: e.alteracoes, codigo, em: e.em,
    limites: lim,
    casos: { ativos: e.casosAtivos, base: e.base.length, nova: n },
    placar: { base: placar(e.base), nova: placar(e.nova) },
    ruim: { base: { k: ruimBase, ...wb }, nova: { k: ruimNova, ...wn }, dif_pareada: bs },
    mcnemar: { b: pr.b, c: pr.c, p_pior: pPior },
    autonomia: entrada.autonomia,
    divergentes, instaveis_da_base: instaveis, erro_novo: erroNovo,
    gate: g, linha_pr,
    limite_honesto: `com ${n} casos, ${ruimNova} ruins: teto do IC 95% = ${pct(wn.alto, 2)}. O banco de casos não prova 99,9% (isso pede ~3.000 casos sem erro); variantes não são amostras independentes.`,
  };
}
export type Relatorio = Awaited<ReturnType<typeof montarRelatorio>>;

export function relatorioMd(r: Relatorio): string {
  const g: ResultadoDoGate = r.gate;
  const L = [
    "# Relatório da rodada " + r.rodada, "", "```", r.linha_pr, "```", "",
    "## Gate", ...Object.entries(g.itens).map(([k, i]) => `- ${k}: ${i.ok === null ? "—" : i.ok ? "ok" : "FALHOU"} (${i.detalhe})`),
    ...(g.aviso ? ["", `AVISO: ${g.aviso}`] : []), "",
    "## Limites usados", "```json", JSON.stringify(r.limites, null, 1), "```", "",
    "## Placar (rep 0)", `base: ${JSON.stringify(r.placar.base)}`, `nova: ${JSON.stringify(r.placar.nova)}`, "",
    "## Divergentes", ...(r.divergentes.length ? ["| caso | base | nova | ruins base | ruins nova | veredito |", "|---|---|---|---|---|---|", ...r.divergentes.map((d) => `| ${d.caso} | ${d.assinatura_base ?? "-"} | ${d.assinatura_nova} | ${d.ruins_base} | ${d.ruins_nova} | ${d.veredito} |`)] : ["nenhum"]), "",
    "## Instáveis na base", r.instaveis_da_base.length ? r.instaveis_da_base.join(", ") : "nenhum", "",
    "## Limite honesto", r.limite_honesto, "",
  ];
  return L.join("\n");
}
