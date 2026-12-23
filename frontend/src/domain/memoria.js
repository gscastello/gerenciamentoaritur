// src/domain/memoria.js
//
// Memória administrativa do Arion (issue #841, passo 4.10): rótulos em palavras, filtros, vigência e o texto do
// pedido que "Corrigir", "Esquecer" e "Lembrar" mandam para a entrada do Arion. A tela NÃO grava na tabela:
// toda escrita passa por proposta confirmada no cartão. Sem React, sem I/O.

export const CATEGORIAS = {
  fato: "Fato",
  localidade: "Lugar",
  endereco: "Endereço",
  apelido: "Apelido",
  regra_operacional: "Regra da operação",
  linguagem: "Jeito de falar",
  preferencia_atendimento: "Preferência de atendimento",
  instrucao_cliente: "Instrução sobre cliente",
  procedimento: "Procedimento",
};

export const ESTADOS = {
  ativa: "Ativa",
  revisao: "Em revisão",
  arquivada: "Arquivada",
  removida: "Removida",
};

const ORIGENS = { conversa: "Conversa", tela: "Tela", sugestao: "Sugestão do Arion" };
const ESCOPOS = { pessoal: "Só minha", global: "Da equipe" };

const DIA_MS = 864e5;
const LIMITE_DO_RESUMO = 60;

export const PEDIDO_LEMBRAR = "Lembre que: ";

export const rotuloDaCategoria = (c) => CATEGORIAS[c] ?? "Outra";
export const rotuloDoEstado = (e) => ESTADOS[e] ?? "Sem estado";
export const rotuloDaOrigem = (o) => ORIGENS[o] ?? "Outra";
export const rotuloDoEscopo = (e) => ESCOPOS[e] ?? "Só minha";

/** Memória removida nunca mostra texto (o servidor apaga; aqui é a segunda trava). */
export const textoDaMemoria = (m) => (m?.estado === "removida" ? "" : String(m?.conteudo ?? ""));

/** Começo do texto, para o pedido ao Arion identificar de qual memória se fala. */
export function resumoDaMemoria(m) {
  const t = textoDaMemoria(m).replace(/\s+/g, " ").trim();
  return t.length > LIMITE_DO_RESUMO ? `${t.slice(0, LIMITE_DO_RESUMO - 1).trimEnd()}…` : t;
}

/** "Sem validade", "Expira hoje", "Expira em 3 dias" ou "Vencida". */
export function vigencia(expiraEm, agora = Date.now()) {
  if (!expiraEm) return "Sem validade";
  const fim = Date.parse(expiraEm);
  if (Number.isNaN(fim)) return "Sem validade";
  if (fim <= agora) return "Vencida";
  const dias = Math.ceil((fim - agora) / DIA_MS);
  if (dias <= 1) return "Expira hoje";
  return `Expira em ${dias} dias`;
}

export const relevanciaEmPalavras = (r) => {
  const n = Number(r);
  if (!Number.isFinite(n)) return "Relevância média";
  return n >= 4 ? "Relevância alta" : n <= 2 ? "Relevância baixa" : "Relevância média";
};

/** Filtros "todas"/"todos" não restringem. Mais recentes primeiro. */
export function filtrarMemorias(lista, { categoria = "todas", estado = "todos" } = {}) {
  return [...(lista ?? [])]
    .filter((m) => categoria === "todas" || m.categoria === categoria)
    .filter((m) => estado === "todos" || m.estado === estado)
    .sort((a, b) => String(b.atualizado_em ?? "").localeCompare(String(a.atualizado_em ?? "")));
}

/** Quem só consulta (financeiro) não vê ações de escrita. */
export const podeMexerNaMemoria = (papel) => papel === "admin" || papel === "atendente";

/** A memória só aceita pedido de mudança se não foi removida. */
export const aceitaPedido = (m) => m?.estado !== "removida";

export const pedidoDeCorrecao = (m) => `Corrija a memória "${resumoDaMemoria(m)}": `;
export const pedidoDeEsquecer = (m) => `Esqueça a memória "${resumoDaMemoria(m)}"`;
