// REPLAY GRATUITO DE LIÇÃO (plano 4.4), parte pura (sem I/O): decide o resultado e gera o "código do relatório".
// Só `aprovado` libera a lição crítica. `sem_efeito_no_simulador` (a lição não chegou ao prompt, caderno ausente,
// nenhum caso rodou) e `incompleto` (faltam respostas) NÃO liberam. Erro novo em qualquer caso = `erro_novo` (reprovado).
import { diferentes, ehRuim, type Linha, veredito } from "./avaliarPura.ts";

type Caderno = { success: true; licoes: Record<string, unknown>[]; [k: string]: unknown };

export type Licao = { id: string; kind: string; title: string; content: string };
export type Veredito = "aprovado" | "erro_novo" | "sem_efeito_no_simulador" | "incompleto";
/** Contrato para `fn_licao_registrar_replay(p_licao, p_replay)`: as chaves do plano + `codigo` (+ `motivo` quando não é aprovado). */
export type Replay = {
  veredito: Veredito;
  base_sha: string;
  rodada: string;
  casos: number;
  erros_base: number;
  erros_nova: number;
  rep: number;
  em: string;
  codigo: string;
  motivo?: string;
};

/** Valida o arquivo `{id, kind, title, content}`; erro de forma é falha alta (nunca replay com lição torta). */
export function lerLicao(v: unknown): Licao {
  const o = (v ?? {}) as Record<string, unknown>;
  for (const k of ["id", "kind", "title", "content"]) {
    if (typeof o[k] !== "string" || !(o[k] as string).trim()) throw new Error(`lição inválida: campo "${k}" vazio ou ausente`);
  }
  return { id: String(o.id).trim(), kind: String(o.kind).trim(), title: String(o.title).trim(), content: String(o.content).trim() };
}

/** O caderno que o banco devolveria é usável? (RPC ausente vira `null` calado no stub: aqui vira falha.) */
export function cadernoUsavel(c: unknown): c is Caderno {
  const o = c as { success?: unknown; licoes?: unknown } | null | undefined;
  return !!o && o.success === true && Array.isArray(o.licoes);
}

/** O caderno simulado com a lição extra no fim (sem duplicar a mesma id), no formato de `rpc_caderno_do_atendente`. */
export function cadernoComLicao(caderno: Caderno, l: Licao): Caderno {
  const licoes = caderno.licoes.filter((x) => x.id !== l.id);
  return { ...caderno, licoes: [...licoes, { id: l.id, tipo: l.kind, titulo: l.title, texto: l.content }] };
}

/** A lição aparece no pedido ao modelo? (a linha `- título: texto` do bloco do caderno, como `agente.ts` monta). */
export function licaoNoPedido(pedido: unknown, l: Licao): boolean {
  const linha = JSON.stringify(`- ${l.title}: ${l.content}`).slice(1, -1);
  return (typeof pedido === "string" ? pedido : JSON.stringify(pedido)).includes(linha);
}

async function sha256(t: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * "Código do relatório": sha256 do conjunto lição + casos + versão do código. Mesmo conjunto = mesmo código (não depende do
 * resultado). `alteracoes` = hash do `git diff HEAD` dos caminhos do bot ("" se a árvore está limpa): código não
 * commitado muda o código, para o replay não valer para outra versão.
 */
export function codigoDoRelatorio(e: { licao: Licao; casos: string[]; baseSha: string; alteracoes: string }): Promise<string> {
  const l = e.licao;
  return sha256(JSON.stringify({ licao: [l.id, l.kind, l.title, l.content], casos: [...new Set(e.casos)].sort(), versao: [e.baseSha, e.alteracoes] }));
}

export type EntradaDoReplay = {
  licao: Licao;
  baseSha: string;
  alteracoes: string;
  /** rodada completa (rep 0) sem a lição e com a lição */
  base: Linha[];
  nova: Linha[];
  /** as 5 repetições (só dos casos que diferem) */
  repBase: Linha[][];
  repNova: Linha[][];
  /** casos da rodada nova em que a lição chegou ao pedido do modelo */
  casosComLicaoNoPedido: number;
  cadernoOk: boolean;
  pendentes: number;
  em: string;
};

export async function decidirReplay(e: EntradaDoReplay): Promise<Replay> {
  const casos = e.nova.map((l) => l.caso);
  const codigo = await codigoDoRelatorio({ licao: e.licao, casos, baseSha: e.baseSha, alteracoes: e.alteracoes });
  const erros_base = e.base.filter((l) => ehRuim(l.resultado)).length;
  const erros_nova = e.nova.filter((l) => ehRuim(l.resultado)).length;
  const r = (veredito: Veredito, motivo?: string): Replay => ({
    veredito, base_sha: e.baseSha, rodada: `replay-${codigo.slice(0, 12)}`, casos: casos.length, erros_base, erros_nova,
    rep: e.repNova.length, em: e.em, codigo, ...(motivo ? { motivo } : {}),
  });
  if (!e.cadernoOk) return r("sem_efeito_no_simulador", "caderno_indisponivel");
  if (e.pendentes > 0) return r("incompleto", "faltam_respostas");
  if (!e.nova.length || !e.base.length) return r("sem_efeito_no_simulador", "nenhum_caso_rodou");
  if (e.casosComLicaoNoPedido === 0) return r("sem_efeito_no_simulador", "licao_nao_chegou_ao_pedido");
  const dif = diferentes(e.nova, e.base);
  if (dif.length && e.repNova.length < 5) return r("incompleto", "faltam_repeticoes");
  return dif.some((c) => veredito(e.repNova, e.repBase, c) === "erro_novo") ? r("erro_novo") : r("aprovado");
}

/** Código de saída do avaliar.ts: 0 aprovado, 1 erro novo, 2 incompleto, 3 sem efeito / não confiável. */
export const codigoDeSaida = (v: Veredito): number => ({ aprovado: 0, erro_novo: 1, incompleto: 2, sem_efeito_no_simulador: 3 })[v];
