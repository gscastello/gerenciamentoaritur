// supabase/functions/_shared/autoaperfeicoamentoPura.ts
//
// Arion P3 (issue #833): autoaperfeiçoamento SEGURO. Módulo puro: sem rede, sem banco, sem IA.
// Transforma correções RECORRENTES da equipe em lições `proposta` e decide o destino de cada uma a partir da
// regressão offline (regressaoDaLicaoPura). Nada aqui ativa lição sozinha de risco: ativar de verdade é do dono
// (painel + settings.bot_licoes_trava) e as lições de situação/operação o banco já segura em `proposta`.

import { mascararDados, normalizarTitulo, RE_MARCADORES } from "./aprendizado.ts";
import type { ResultadoDaRegressao } from "./regressaoDaLicaoPura.ts";

export type CorrecaoParaAprender = { id: string; area: string; o_que_errou: string; o_certo: string; status?: string };
export type PropostaDeLicao = { kind: "situacao"; title: string; content: string; evidencias: number };
export type Destino = "recusar" | "aguardar_dono" | "ativar";

/** Áreas cuja correção ensina o atendente; `app` e `transcricao` são defeito de código, não de instrução. */
const AREAS = new Set(["leitura_agendado", "resposta_ao_cliente", "revisor", "assistente", "outro"]);
const MIN_RECORRENCIA = 2;
const MAX_POR_CICLO = 5;
const RE_PRECO = /(r\$|\breais\b)/i; // o banco recusa preço em lição (rpc_ensinar_ao_bot)
const corte = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const limpo = (s: string) => s.replace(/\s+/g, " ").trim();

/** `conhecidos`: títulos de lições ativas, propostas, recusadas e arquivadas (nada volta duas vezes). */
export function propostasDeCorrecoes(correcoes: CorrecaoParaAprender[], conhecidos: string[]): PropostaDeLicao[] {
  const grupos = new Map<string, { area: string; errou: string; certo: string; n: number }>();
  for (const c of correcoes) {
    if (!AREAS.has(c.area) || c.status === "descartada") continue;
    const errou = limpo(c.o_que_errou);
    const certo = limpo(c.o_certo);
    const texto = `${errou} ${certo}`;
    // dado pessoal ou preço: a correção inteira fica de fora (a lição nunca carrega isso)
    if (RE_MARCADORES.test(texto) || mascararDados(texto) !== texto || RE_PRECO.test(texto)) continue;
    const chave = `${c.area}|${normalizarTitulo(certo)}`;
    const g = grupos.get(chave);
    if (g) g.n++;
    else grupos.set(chave, { area: c.area, errou, certo, n: 1 });
  }
  const vistos = new Set(conhecidos.map(normalizarTitulo));
  const saida: PropostaDeLicao[] = [];
  for (const g of [...grupos.values()].sort((a, b) => b.n - a.n)) {
    if (g.n < MIN_RECORRENCIA) continue;
    const title = corte(`Erro recorrente (${g.area.replace(/_/g, " ")}): ${g.certo}`, 120);
    const content = corte(`A equipe corrigiu ${g.n} vezes. O que errou: ${g.errou}. O certo: ${g.certo}.`, 800);
    if (content.length < 10 || vistos.has(normalizarTitulo(title))) continue;
    vistos.add(normalizarTitulo(title));
    saida.push({ kind: "situacao", title, content, evidencias: g.n });
    if (saida.length >= MAX_POR_CICLO) break;
  }
  return saida;
}

/**
 * Destino da proposta. `replay` (opcional) = erros da avaliação gratuita antes e depois da lição; o hook é dos
 * agentes Claude do plano (não há replay com IA paga). Sem replay, ou com risco, quem decide é o dono.
 */
export function decidirDaProposta(r: ResultadoDaRegressao, replay?: { antes: number; depois: number }): Destino {
  if (!r.aprovado) return "recusar";
  if (replay && replay.depois > replay.antes) return "recusar"; // criou erro novo
  if (!replay || r.risco === "critico" || r.exige_aprovacao) return "aguardar_dono";
  return "ativar";
}
