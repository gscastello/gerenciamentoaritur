// supabase/functions/_shared/analisePura.ts
//
// Texto honesto das análises e métricas do Arion (Fase 5, #841; plano 5.3/5.4). PURO. Cada número vem como
// {valor, amostra, fonte|motivo}: sem amostra o valor é null e o texto é "sem dados" (nunca "0"); o que não é medido
// diz o motivo. A conversa recebe o texto pronto, então o modelo não inventa zero onde não há dado.
export type Medida = { valor: number | null; amostra: number; fonte?: string; motivo?: string };

export function textoDaMedida(m: Medida | null | undefined, unidade = ""): string {
  if (!m) return "sem dados";
  if (m.valor === null || m.valor === undefined) return m.motivo ? `não medido (${m.motivo})` : "sem dados";
  if (!Number.isFinite(m.valor) || !(m.amostra > 0)) return "sem dados";
  return `${m.valor}${unidade ? ` ${unidade}` : ""} (amostra ${m.amostra})`;
}

const ehMedida = (v: unknown): v is Medida => !!v && typeof v === "object" && "amostra" in (v as object) && "valor" in (v as object);

/** Troca cada medida (em qualquer profundidade) por seu texto; o resto fica como veio. */
export function comTextoDasMedidas(x: unknown): unknown {
  if (ehMedida(x)) return textoDaMedida(x);
  if (Array.isArray(x)) return x.map(comTextoDasMedidas);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, comTextoDasMedidas(v)]));
  return x;
}

export const TEMAS_DE_ANALISE = [
  "desempenho", "transferencias", "sem_resposta", "erros_repetidos", "reservas_pendentes", "alteracoes",
  "cancelamentos", "operacoes_falhas", "sem_confirmacao", "inconsistencias", "operacoes_pendentes",
] as const;
export type TemaDeAnalise = (typeof TEMAS_DE_ANALISE)[number];
