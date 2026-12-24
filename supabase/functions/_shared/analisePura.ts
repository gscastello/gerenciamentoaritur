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

// ---------------------------------------------------------------------------------------------------------------------------
// Sugestões proativas (plano 5.3). Só PREPARAM: cada uma traz uma frase que a pessoa pode mandar ao Arion para ele montar uma
// PROPOSTA (que ela confirma). Nada aqui executa, e nenhum texto de passageiro entra na frase (só contagens), então uma pergunta
// com instrução escondida não vira comando. Sem amostra mínima, nenhuma sugestão.
export type EntradaDeSugestoes = {
  correcoesDeLeitura?: number; // bot_correcoes, área leitura_agendado, na janela
  incompletas?: { atual: number; anterior: number; amostra: number }; // reservas incompletas: janela atual x anterior
  errosDeOperacao?: { codigo: string; vezes: number }[]; // mesmo erro repetido em operações
  licoesParaRever?: number; // desatualizadas ou ativas sem revisão há 90 dias
  perguntasRepetidas?: number; // perguntas sem resposta que se repetiram 3 vezes ou mais
};
export type Sugestao = { tipo: string; titulo: string; motivo: string; frase: string; executa: false };

export const MINIMOS_DE_SUGESTAO = { correcoes: 3, incompletasAmostra: 10, incompletasFator: 1.5, erro: 3, perguntas: 1 } as const;
const LIMITE_DE_SUGESTOES = 5;

export function sugestoesDaAnalise(e: EntradaDeSugestoes): Sugestao[] {
  const s: Sugestao[] = [];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (n(e.correcoesDeLeitura) >= MINIMOS_DE_SUGESTAO.correcoes) {
    s.push({
      tipo: "ensinar_lugar", titulo: "Ensinar lugares ao Arion", executa: false,
      motivo: `${n(e.correcoesDeLeitura)} correções de leitura de endereço no período.`,
      frase: "Mostre os endereços mais corrigidos e prepare uma proposta para ensinar o lugar certo.",
    });
  }
  const inc = e.incompletas;
  if (inc && n(inc.amostra) >= MINIMOS_DE_SUGESTAO.incompletasAmostra && n(inc.anterior) > 0
      && n(inc.atual) > n(inc.anterior) * MINIMOS_DE_SUGESTAO.incompletasFator) {
    s.push({
      tipo: "reservas_incompletas", titulo: "Reservas incompletas subindo", executa: false,
      motivo: `${n(inc.atual)} agora contra ${n(inc.anterior)} no período anterior (amostra ${n(inc.amostra)}).`,
      frase: "Mostre as reservas incompletas e prepare uma proposta para completar o que falta.",
    });
  }
  for (const er of (e.errosDeOperacao ?? []).filter((x) => n(x.vezes) >= MINIMOS_DE_SUGESTAO.erro).slice(0, 2)) {
    s.push({
      tipo: "erro_repetido", titulo: "Operação falhando sempre pelo mesmo erro", executa: false,
      motivo: `${n(er.vezes)} falhas com o mesmo erro.`,
      frase: "Analise as operações com falha e prepare uma proposta de correção para o erro que mais se repete.",
    });
  }
  if (n(e.licoesParaRever) >= 1) {
    s.push({
      tipo: "revisar_licoes", titulo: "Revisar lições", executa: false,
      motivo: `${n(e.licoesParaRever)} lições desatualizadas ou sem revisão há mais de 90 dias.`,
      frase: "Mostre as lições para revisar e prepare uma proposta para cada uma.",
    });
  }
  if (n(e.perguntasRepetidas) >= MINIMOS_DE_SUGESTAO.perguntas) {
    s.push({
      tipo: "perguntas_repetidas", titulo: "Perguntas que o Arion não soube responder", executa: false,
      motivo: `${n(e.perguntasRepetidas)} perguntas sem resposta se repetiram 3 vezes ou mais.`,
      frase: "Mostre as perguntas sem resposta que mais se repetem e prepare uma proposta de memória para respondê-las.",
    });
  }
  return s.slice(0, LIMITE_DE_SUGESTOES);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Entrada das sugestões a partir dos temas `erros_repetidos` e `sem_resposta` (painel, plano 5.5). Só o que as duas análises já
// trazem; o que elas não trazem (incompletas do período anterior, lições para rever) fica de fora e não vira sugestão.
// biome-ignore lint/suspicious/noExplicitAny: saída das RPCs, validada campo a campo
export function entradaDeSugestoes(erros: any, semResposta: any): EntradaDeSugestoes {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  // biome-ignore lint/suspicious/noExplicitAny: item da RPC
  const itens: any[] = Array.isArray(erros?.itens) ? erros.itens : [];
  return {
    correcoesDeLeitura: itens
      .filter((i) => i?.origem === "correcao" && String(i?.detalhe ?? "").startsWith("leitura_agendado"))
      .reduce((s, i) => s + n(i.n), 0),
    errosDeOperacao: itens
      .filter((i) => i?.origem === "operacao" && n(i.n) >= MINIMOS_DE_SUGESTAO.erro)
      .map((i) => ({ codigo: String(i.detalhe ?? ""), vezes: n(i.n) })),
    perguntasRepetidas: n(semResposta?.contagens?.perguntas_repetidas_3_ou_mais?.valor),
  };
}
