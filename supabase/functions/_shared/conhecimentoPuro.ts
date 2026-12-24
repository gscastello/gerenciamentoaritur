// supabase/functions/_shared/conhecimentoPuro.ts
//
// Categorias e RISCO do conhecimento que o Arion aprende (Fase 4, #841; prompt mestre §6.2, §6.3).
// Módulo puro: sem rede, sem banco, sem IA. É o ESPELHO de fn_conhecimento_categoria / fn_conhecimento_risco
// (database/204): o teste de deriva lê o SQL e exige o mesmo vocabulário.
//
// AGENTS §8: a IA escolhe a categoria e o texto; o código CONFERE o risco. A lista abaixo só SOBE o risco
// (barra para revisão), nunca libera nada. Nenhuma lição concede permissão: texto que fala de permissão,
// acesso ou papel é crítico e só vale com aprovação do dono, teste e replay.

export type Categoria =
  | "fato"
  | "localidade"
  | "endereco"
  | "apelido"
  | "regra_operacional"
  | "linguagem"
  | "preferencia_atendimento"
  | "instrucao_cliente"
  | "procedimento";

export type Risco = "baixo" | "critico";

/** Tipos de bot_learnings.kind (database/80). */
const CATEGORIA_DO_TIPO: Record<string, Categoria> = {
  fato: "fato",
  negocio: "fato",
  operacao: "regra_operacional",
  situacao: "regra_operacional",
  linguagem_cliente: "linguagem",
  dito_pelo_cliente: "linguagem",
  estilo_atendente: "preferencia_atendimento",
  fluxo_agendamento: "preferencia_atendimento",
};

/** Categorias críticas por natureza (o texto não precisa dizer nada). */
export const CATEGORIAS_CRITICAS: readonly Categoria[] = ["fato", "regra_operacional"];

/**
 * Começos de palavra (sem acento, minúsculas) que sobem o risco para crítico: preço, cobrança, capacidade,
 * horário, disponibilidade, cancelamento, permissão e regra financeira. MESMA lista de fn_conhecimento_risco.
 */
export const TERMOS_CRITICOS: readonly string[] = [
  "preco", "tarifa", "valor", "custo", "custa", "cobr", "pagament", "pagar", "pago", "pix", "taxa",
  "desconto", "gratis", "gratuit", "de graca", "estorn", "reembols", "financ", "caixa", "fechament",
  "extrato", "comprovante", "reais",
  "capacidade", "vaga", "lotac", "lotad", "assento", "poltrona", "overbooking", "disponib", "indisponib",
  "horario", "hora", "segunda", "terca", "quarta", "quinta", "sexta", "sabado", "domingo",
  "cancel",
  "permiss", "permit", "autoriz", "liber", "acesso", "papel", "perfil", "admin", "senha", "token",
];
/** Hora escrita como número: 5h, 17h30, 17:30. */
export const RE_HORA_NUMERICA = "(^|[^0-9])([01]?[0-9]|2[0-3])(h([0-5][0-9])?|:[0-5][0-9])($|[^a-z0-9])";
/** Dinheiro escrito como número: r$ 50, 50,00. */
export const RE_DINHEIRO_NUMERICO = "r\\$|(^|[^0-9])[0-9]+,[0-9]{2}($|[^0-9])";

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const RE_TERMOS = new RegExp(`(^|[^a-z0-9])(${TERMOS_CRITICOS.join("|")})`);
const RE_HORA = new RegExp(RE_HORA_NUMERICA);
const RE_DINHEIRO = new RegExp(RE_DINHEIRO_NUMERICO);

/** Categoria de uma lição, derivada do tipo (não existe coluna de categoria). Tipo desconhecido = regra operacional (o mais cauteloso). */
export function categoriaDaLicao(kind: string): Categoria {
  return CATEGORIA_DO_TIPO[kind] ?? "regra_operacional";
}

/** Tipos de lição (bot_learnings.kind) de uma categoria; vazio quando a categoria não vive em lição (lugar, endereço, apelido...). */
export function tiposDaCategoria(categoria: string): string[] {
  return Object.entries(CATEGORIA_DO_TIPO).filter(([, c]) => c === categoria).map(([k]) => k);
}

/** Crítico se a categoria é crítica ou o texto fala de preço, cobrança, capacidade, horário, cancelamento, permissão ou dinheiro/hora/dia. */
export function riscoDoConhecimento(categoria: Categoria, texto: string): Risco {
  if (CATEGORIAS_CRITICAS.includes(categoria)) return "critico";
  const t = semAcento(texto ?? "");
  return RE_TERMOS.test(t) || RE_HORA.test(t) || RE_DINHEIRO.test(t) ? "critico" : "baixo";
}

/** Atalho: risco de uma lição pelo tipo e texto (título + conteúdo). */
export function riscoDaLicao(kind: string, titulo: string, conteudo: string): Risco {
  return riscoDoConhecimento(categoriaDaLicao(kind), `${titulo} ${conteudo}`);
}
