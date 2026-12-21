// supabase/functions/_shared/custoDaIaPuro.ts
//
// Linha de ia_custos (pura, sem I/O): custo + tokens + metadados opcionais (issue #739).

import { custoUsd, type Uso } from "./assistentePuro.ts";

/** US$ 10 por mil pesquisas na internet (preço da ferramenta web_search). */
export const POR_PESQUISA = 0.01;

export type UsoComPesquisa = Uso & { server_tool_use?: { web_search_requests?: number } };
export type ExtraDoCusto = { conversationId?: number | null; operacaoId?: string | null; latenciaMs?: number | null; ferramentas?: string[] | null };

/** Colunas que existem desde a migração 144 (as únicas gravadas se as novas ainda não existirem). */
export function linhaBasica(origem: string, modelo: string, uso: UsoComPesquisa | null | undefined) {
  if (!uso) return null;
  const custo_usd = custoUsd(modelo, uso) + (uso.server_tool_use?.web_search_requests ?? 0) * POR_PESQUISA;
  return custo_usd > 0 ? { origem, modelo, custo_usd } : null;
}

/** Linha completa (migração 170): tokens do `uso` e, se vier, o `extra`. */
export function linhaCompleta(origem: string, modelo: string, uso: UsoComPesquisa | null | undefined, extra?: ExtraDoCusto) {
  const base = linhaBasica(origem, modelo, uso);
  if (!base || !uso) return null;
  return {
    ...base,
    tokens_entrada: uso.input_tokens ?? null,
    tokens_saida: uso.output_tokens ?? null,
    tokens_cache_leitura: uso.cache_read_input_tokens ?? null,
    tokens_cache_escrita: uso.cache_creation_input_tokens ?? null,
    pesquisas: uso.server_tool_use?.web_search_requests ?? null,
    chatwoot_conversation_id: extra?.conversationId ?? null,
    operacao_id: extra?.operacaoId ?? null,
    latencia_ms: extra?.latenciaMs == null ? null : Math.round(extra.latenciaMs),
    ferramentas: extra?.ferramentas ?? null,
  };
}
