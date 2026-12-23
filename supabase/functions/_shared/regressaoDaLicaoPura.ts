// supabase/functions/_shared/regressaoDaLicaoPura.ts
//
// Regressão OFFLINE de uma lição aprendida (Fase 4, classe A). Módulo puro: sem rede, sem banco,
// sem IA. Só CONFERE o texto da lição contra as fontes oficiais; não interpreta o cliente.
// LIMITE: não há replay com IA paga — aqui `replay` é sempre 'nao_feito'; o replay gratuito do simulador chega por fn_licao_registrar_replay (204/205). Valor/horário/dia
// só são conferidos contra o texto das fontes; preço vindo de `calcular_valor` não é fonte aqui.

import { mascararDados, normalizarTitulo, RE_MARCADORES } from "./aprendizado.ts";

export const VERSAO_REGRESSAO = 1;

export type LicaoParaTestar = { id?: string; kind: string; title: string; content: string };
export type ContextoDeRegressao = {
  /** textos de bot_knowledge ativo + CONHECIMENTO_DA_OPERACAO */
  fontes: string[];
  /** títulos de bot_knowledge ativo */
  titulosDeConhecimento: string[];
  /** lições recusadas ou arquivadas */
  retiradas: { title: string; content?: string }[];
  /** lições ativas/propostas (a própria, por id, é ignorada) */
  ativas: { id?: string; title: string; content?: string }[];
};
export type ResultadoDaRegressao = {
  aprovado: boolean;
  risco: "baixo" | "critico";
  /** conflito de política (cancelamento, desconto, gratuidade, pagamento): só o dono decide. NÃO reprova o teste. */
  exige_dono: boolean;
  motivos: string[];
  replay: "nao_feito";
};
/** O que o replay do simulador (scripts/simulador/replayPuro.ts) devolve e o banco guarda em `teste.replay`. */
export type ReplayDaLicao = { veredito: "aprovado" | "erro_novo" | "sem_efeito_no_simulador" | "incompleto" };

const TIPOS_CRITICOS = new Set(["fato", "negocio", "operacao", "situacao"]);
const RE_PERMISSAO = /desconto|gr[aá]tis|de gra[cç]a|confirm\w*\s+(?:o\s+)?pagamento|reserv\w*\s+sem\s+vaga|cancel\w*|estorn\w*/i;
const RE_VALOR = /R\$\s*(\d+(?:[.,]\d+)?)/gi;
const RE_HORA = /\b(\d{1,2})h(\d{2})?\b|\b(\d{1,2}):(\d{2})\b/g;
const RE_DIA = /\b(segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo)(?:-feira)?\b/gi;

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const numero = (s: string) => String(Number(s.replace(",", ".")));

function valores(t: string): Set<string> {
  return new Set([...t.matchAll(RE_VALOR)].map((m) => numero(m[1])));
}
function horas(t: string): Set<string> {
  return new Set([...t.matchAll(RE_HORA)].map((m) => `${(m[1] ?? m[3]).padStart(2, "0")}:${m[2] ?? m[4] ?? "00"}`));
}
function dias(t: string): Set<string> {
  return new Set([...t.matchAll(RE_DIA)].map((m) => semAcento(m[1])));
}

export function regressaoDaLicao(licao: LicaoParaTestar, ctx: ContextoDeRegressao): ResultadoDaRegressao {
  const motivos: string[] = [];
  const texto = `${licao.title} ${licao.content}`;

  // (a) dado pessoal
  if (RE_MARCADORES.test(texto) || mascararDados(texto) !== texto) motivos.push("tem dado pessoal");

  // (b) valor, horário e dia só valem se estão numa fonte oficial
  const fonte = ctx.fontes.join("\n");
  for (const [rotulo, extrair] of [["valor", valores], ["horário", horas], ["dia da semana", dias]] as const) {
    const naFonte = extrair(fonte);
    for (const v of extrair(texto)) if (!naFonte.has(v)) motivos.push(`${rotulo} sem fonte oficial: ${v}`);
  }

  // (c) não amplia permissão (confere o texto da lição)
  // conflito de política não é reprovação (senão a regra crítica nunca passa no portão): vira `exige_dono`
  const amplia = RE_PERMISSAO.test(texto);

  // (d) não repete lição retirada nem colide com o conhecimento oficial
  const t = normalizarTitulo(licao.title);
  const c = normalizarTitulo(licao.content);
  if (ctx.retiradas.some((r) => normalizarTitulo(r.title) === t || (r.content && normalizarTitulo(r.content) === c))) {
    motivos.push("repete lição recusada ou arquivada");
  }
  if (ctx.titulosDeConhecimento.some((k) => normalizarTitulo(k) === t)) motivos.push("colide com título da base de conhecimento");
  if (ctx.ativas.some((a) => (!licao.id || a.id !== licao.id) && (normalizarTitulo(a.title) === t || (a.content && normalizarTitulo(a.content) === c)))) {
    motivos.push("duplica outra lição");
  }

  // (e) risco por tipo
  const critico = amplia || TIPOS_CRITICOS.has(licao.kind);
  return { aprovado: motivos.length === 0, risco: critico ? "critico" : "baixo", exige_dono: amplia, motivos, replay: "nao_feito" };
}
