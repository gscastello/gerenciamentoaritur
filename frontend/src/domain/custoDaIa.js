// src/domain/custoDaIa.js
//
// Custo da IA (issue #566) — regras puras para mostrar o que `rpc_custo_da_ia`
// devolve: o nível do gasto de hoje frente ao limite e o nome de cada origem.
// A soma em si é do banco (database/144-custo-da-ia.sql).

/** Períodos que o cartão oferece, em dias. */
export const PERIODOS_DO_CUSTO = [7, 30];

const NOMES = {
  revisor: "Revisor de reservas",
  agendado: "Leitura do Agendado",
  atendente: "Atendente",
  bairro: "Bairro pela internet",
  comprovante: "Comprovantes Pix",
  aprendizado: "Aprendizado diário",
  assistente: "Assistente da equipe",
};

export const nomeDaOrigem = (origem) => NOMES[origem] ?? origem;

/** Hoje frente ao limite do dia: passou, perto (80% ou mais) ou ok. */
export function nivelDoCusto(hoje, limite) {
  const h = Number(hoje) || 0;
  const l = Number(limite) || 0;
  if (l <= 0) return "ok";
  if (h > l) return "passou";
  if (h * 10 >= l * 8) return "perto"; // inteiros: 2,4 de 3 não escapa pelo arredondamento
  return "ok";
}

/** US$ com duas casas, no jeito brasileiro: "US$ 1,23". */
export function dolar(valor) {
  const n = Number(valor) || 0;
  return `US$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
