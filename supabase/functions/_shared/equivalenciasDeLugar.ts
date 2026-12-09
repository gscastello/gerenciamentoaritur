// Equivalências de lugar (issue #638, dono 09/12): termo que o cliente escreve -> ponto do banco. PURO.
// A fonte é a tabela `equivalencias_de_lugar` (database/149, editável pela equipe); este mapa é o mesmo dado,
// usado quando a tabela ainda não existe ou não responde. Bairro que é ponto Retorno mas também é atendido
// em casa (Tirirical, São Cristóvão) é `ambiguo`: dito só o bairro, pergunta; nunca decide.

import type { Equivalencia } from "./lugarConhecidoPura.ts";

export type LinhaEquivalencia = { termo: string; ponto: string; ambiguo: boolean; ativo?: boolean };

export const EQUIVALENCIAS_EMBUTIDAS: LinhaEquivalencia[] = [
  { termo: "Tirirical", ponto: "retorno", ambiguo: true },
  { termo: "São Cristóvão", ponto: "retorno", ambiguo: true },
  { termo: "terminal das vans", ponto: "retorno", ambiguo: false },
  { termo: "ponto das vans", ponto: "retorno", ambiguo: false },
  { termo: "em frente ao aeroporto", ponto: "retorno", ambiguo: false },
  { termo: "retorno do Tirirical", ponto: "retorno", ambiguo: false },
  { termo: "retorno do São Cristóvão", ponto: "retorno", ambiguo: false },
  { termo: "Retorno", ponto: "retorno", ambiguo: false },
];

/** Linhas da tabela (ou o mapa embutido) no formato que `conferirLugar` entende; inativas ficam de fora. */
export function paraEquivalencias(linhas: LinhaEquivalencia[] | null | undefined): Equivalencia[] {
  const fonte = linhas && linhas.length ? linhas : EQUIVALENCIAS_EMBUTIDAS;
  return fonte
    .filter((l) => l.ativo !== false && l.termo?.trim() && l.ponto?.trim())
    .map((l) => ({ nomes: [l.termo], tipo: "ponto" as const, ponto: l.ponto, buscaEmCasa: l.ambiguo, ambiguo: l.ambiguo }));
}
