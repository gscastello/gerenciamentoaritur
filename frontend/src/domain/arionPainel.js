// src/domain/arionPainel.js
//
// Tela "Arion" (Sistema): taxas e textos a partir do que rpc_arion_painel devolve (database/166).
// Sem React, sem I/O. Só mede o que existe: sem estado no banco, o número não aparece.

const soma = (obj, chaves) => chaves.reduce((s, k) => s + (Number(obj?.[k]) || 0), 0);

/** Percentual com 1 casa; `null` quando não há base (nunca 0% de nada). */
export function porcento(parte, total) {
  return total > 0 ? Math.round((1000 * parte) / total) / 10 : null;
}

const ROTULO_DO_MODO = { ia: "IA automática", sombra: "Sombra (só aprende)", manual: "Manual" };
export const rotuloDoModo = (modo) => ROTULO_DO_MODO[modo] ?? "Modo desconhecido";

/** Operações do bot: sucesso e falha entre as que já terminaram (as em andamento não contam). */
export function resumoDeOperacoes(op) {
  const concluidas = soma(op, ["concluida"]);
  const parciais = soma(op, ["parcialmente_concluida"]);
  const falhas = soma(op, ["falhou", "interrompida"]);
  const terminadas = concluidas + parciais + falhas;
  return {
    total: soma(op, ["autorizada", "em_execucao"]) + terminadas,
    emAndamento: soma(op, ["autorizada", "em_execucao"]),
    concluidas,
    parciais,
    falhas,
    sucesso: porcento(concluidas, terminadas),
    taxaDeFalha: porcento(falhas, terminadas),
  };
}

/** Pedidos do cliente: resolvido = gravado; a taxa vale só entre os que já encerraram. */
export function resumoDePedidos(p) {
  const gravados = soma(p, ["gravado"]);
  const comEquipe = soma(p, ["com_equipe"]);
  const rejeitados = soma(p, ["desistiu", "expirado"]);
  const encerrados = gravados + comEquipe + rejeitados;
  return {
    pendentes: soma(p, ["aberto", "esperando_cliente", "esperando_sim"]),
    gravados,
    comEquipe,
    rejeitados,
    resolucao: porcento(gravados, encerrados),
  };
}

/** Mensagens recebidas. "sem_estado" são as que o banco não acompanhou: ficam fora da %. */
export function resumoDeMensagens(m) {
  const concluidas = soma(m, ["concluida"]);
  const medidas = concluidas + soma(m, ["ignorada", "em_processamento"]);
  return {
    concluidas,
    ignoradas: soma(m, ["ignorada"]),
    emProcessamento: soma(m, ["em_processamento"]),
    semEstado: soma(m, ["sem_estado"]),
    processadas: porcento(concluidas, medidas),
  };
}

const segundos = (n) => `${String(n).replace(".", ",")} s`;

/** "mediana 0,1 s · 9 em cada 10 até 0,9 s", ou null sem amostra. */
export function textoDaLatencia(l) {
  if (!l || !l.amostra || l.p50 == null) return null;
  return `mediana ${segundos(l.p50)} · 9 em cada 10 até ${segundos(l.p90)}`;
}

export const textoDoPorcento = (v) => (v == null ? "—" : `${String(v).replace(".", ",")}%`);

/** Cobertura da busca em casa (rpc_bairros_sem_mapeamento, database/172): % sobre o total, `null` sem base. */
export function resumoDeBairros(c) {
  const total = Number(c?.total) || 0;
  const n = (k) => Number(c?.[k]) || 0;
  return {
    total,
    pelaTabela: porcento(n("pela_tabela"), total),
    pelosApelidos: porcento(n("pelo_apelido"), total),
    semBairro: porcento(n("sem_bairro"), total),
    foraDaTabela: porcento(n("fora_da_tabela"), total),
    foraDaTabelaQtd: n("fora_da_tabela"),
  };
}

/** Frase pronta para o dono colar no Assistente (o bot só aprende com a confirmação dele). */
export const frasePraEnsinar = (nome) => `Ensinar lugar ao bot: ${nome} fica no bairro `;
