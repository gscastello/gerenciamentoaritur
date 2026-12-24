/**
 * Dossiê de evidências do pedido (issue #841, porta-de-cruzamento.md §2): montagem PURA no servidor.
 * Só fatos com id, sem "resposta sugerida". Ordem de prioridade e limites da §2.3; passou do teto, corta de baixo para
 * cima e `cortado` conta o que saiu. AINDA NÃO LIGADO: entra nas instruções só depois da rodada de avaliação (§5).
 */

export type ContagemPorCidade = Record<string, number>;

export type EntradaDoDossie = {
  campo_principal: string;
  falasCliente?: { msg: string; texto: string }[];
  falasEquipe?: { msg: string; texto: string }[];
  cadastro?: { volta?: string | null; desde?: string | null } | null;
  historico?: { volta?: ContagemPorCidade; ida_destino?: ContagemPorCidade } | null;
  lugares?: { nome: string; tipo: string; reservas: ContagemPorCidade; mapa?: string[] }[];
  licoes?: { texto: string }[];
  /** cidades mais comuns daquele bairro no app; só entra quando todo o resto está vazio */
  geral?: { lugar: string; reservas: ContagemPorCidade } | null;
};

export type ItemDoDossie = { id: string; fonte: string } & Record<string, unknown>;
export type Dossie = { dossie: "v1"; campo_principal: string; itens: ItemDoDossie[]; cortado: number };

export const TETO_DE_CARACTERES = 6000; // ~1.500 tokens

const corta = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const temAlgo = (o?: ContagemPorCidade) => !!o && Object.values(o).some((v) => v > 0);

export function montarDossie(e: EntradaDoDossie, teto = TETO_DE_CARACTERES): Dossie {
  const itens: ItemDoDossie[] = [];
  (e.falasCliente ?? []).slice(0, 5).forEach((f, i) =>
    itens.push({ id: `F${i + 1}`, fonte: "fala_cliente", msg: f.msg, trecho: corta(f.texto, 120) })
  );
  (e.falasEquipe ?? []).slice(0, 3).forEach((f, i) =>
    itens.push({ id: `E${i + 1}`, fonte: "fala_equipe", msg: f.msg, trecho: corta(f.texto, 120) })
  );
  if (e.cadastro?.volta) itens.push({ id: "K1", fonte: "cadastro_costume", volta: e.cadastro.volta, desde: e.cadastro.desde ?? null });
  if (temAlgo(e.historico?.volta) || temAlgo(e.historico?.ida_destino)) {
    itens.push({ id: "H1", fonte: "historico_cliente", volta: e.historico?.volta ?? {}, ida_destino: e.historico?.ida_destino ?? {} });
  }
  [...(e.lugares ?? [])]
    .sort((a, b) => Number(b.tipo === "rua") - Number(a.tipo === "rua"))
    .slice(0, 5)
    .forEach((l, i) => itens.push({ id: `L${i + 1}`, fonte: "lugar", nome: l.nome, tipo: l.tipo, reservas: l.reservas, mapa: l.mapa ?? [] }));
  (e.licoes ?? []).slice(0, 3).forEach((l, i) => itens.push({ id: `B${i + 1}`, fonte: "licao", texto: corta(l.texto, 200) }));
  if (itens.length === 0 && e.geral && temAlgo(e.geral.reservas)) {
    itens.push({ id: "G1", fonte: "historico_geral", lugar: e.geral.lugar, reservas: e.geral.reservas });
  }

  const d: Dossie = { dossie: "v1", campo_principal: e.campo_principal, itens, cortado: 0 };
  while (d.itens.length > 0 && JSON.stringify(d).length > teto) {
    d.itens.pop();
    d.cortado++;
  }
  return d;
}
