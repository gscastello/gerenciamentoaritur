// supabase/functions/_shared/custoPuro.ts
//
// Modelos e custo em dólares de uma chamada à API. Módulo neutro (issue #841): movido de assistentePuro.ts sem mudar nada.

/** Modelos (preço US$ por milhão de tokens). Haiku para o simples, Sonnet para o difícil. */
export const MODELOS = {
  rapido: "claude-haiku-5-5",
  capaz: "claude-sonnet-5-5",
} as const;

type Preco = { entrada: number; saida: number; cacheLeitura: number; cacheEscrita: number };
const PRECOS: Record<string, Preco> = {
  "claude-haiku-5-5": { entrada: 0.1, saida: 0.5, cacheLeitura: 0.01, cacheEscrita: 0.125 },
  "claude-sonnet-5-5": { entrada: 2, saida: 10, cacheLeitura: 0.1, cacheEscrita: 2.5 },
  // o anterior: mesmo preço, mas a leitura do cache custa o dobro (issue #504 — o atendente usava este)
  "claude-sonnet-5": { entrada: 2, saida: 10, cacheLeitura: 0.2, cacheEscrita: 2.5 },
};

export type Uso = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  /** quanto da gravação foi no cache de 1 h (custa 2x a entrada; o de 5 min, 1,25x) — issue #488 */
  cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number };
};

/** Custo em dólares de uma chamada, pelo uso que a API devolveu. */
export function custoUsd(modelo: string, uso: Uso | null | undefined): number {
  const p = PRECOS[modelo] ?? PRECOS[MODELOS.capaz];
  if (!uso) return 0;
  const umaHora = Math.min(uso.cache_creation?.ephemeral_1h_input_tokens ?? 0, uso.cache_creation_input_tokens ?? 0);
  const usd =
    ((uso.input_tokens ?? 0) * p.entrada +
      (uso.output_tokens ?? 0) * p.saida +
      (uso.cache_read_input_tokens ?? 0) * p.cacheLeitura +
      ((uso.cache_creation_input_tokens ?? 0) - umaHora) * p.cacheEscrita +
      umaHora * p.entrada * 2) /
    1_000_000;
  return Math.round(usd * 100000) / 100000;
}
