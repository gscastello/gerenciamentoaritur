// src/domain/arionDesempenho.js
//
// Painel de desempenho do Arion (Sistema > Arion, Fase 5, plano 5.5). Sem React, sem I/O. Recebe o que o modo `painel` da Edge
// Function `assistente` devolve: medidas cruas {valor, amostra, motivo?}. Regra dura: sem amostra o texto é "sem dados"; o que o
// banco não guarda diz o motivo ("não medido: ..."); NUNCA sai 0 inventado. Arion (WhatsApp) e Assistente (equipe) ficam
// separados, também no custo.

import { dolar } from "./custoDaIa.js";

const numero = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pt = (n) => n.toLocaleString("pt-BR");

/** Só o administrador vê o desempenho (a Edge Function recusa os outros de novo). */
export const podeVerDesempenho = (papel) => papel === "admin";

/** Medida -> { texto, semDado }. Valor nulo ou sem amostra nunca vira 0. */
export function textoDaMedida(m, { unidade = "", formatar = pt } = {}) {
  const valor = numero(m?.valor);
  const amostra = numero(m?.amostra);
  if (valor === null) {
    return { texto: m?.motivo ? `não medido: ${m.motivo}` : "sem dados", semDado: true };
  }
  if (!(amostra > 0)) return { texto: "sem dados", semDado: true };
  const base = `${formatar(valor)}${unidade}`;
  return { texto: amostra === valor ? base : `${base} (amostra ${pt(amostra)})`, semDado: false };
}

const pct = { unidade: "%" };
const seg = { unidade: " s" };
const usd = { formatar: dolar };
const caminho = (o, c) => c.reduce((x, k) => x?.[k], o);

// [chave, rótulo, caminho dentro do motor, opções do texto]
const LINHAS = [
  ["mensagens", "Mensagens recebidas", ["mensagens_recebidas"], {}],
  ["iniciadas", "Operações iniciadas", ["operacoes", "iniciadas"], {}],
  ["concluidas", "Operações concluídas", ["operacoes", "concluidas"], {}],
  ["falhas", "Operações com falha", ["operacoes", "falhas"], {}],
  ["sucesso", "Taxa de sucesso", ["taxa_de_sucesso_pct"], pct],
  ["transferencias", "Transferências para humano", ["transferencias_para_humano"], {}],
  ["tempo", "Tempo de processamento (mediana)", ["tempo_de_processamento_s", "p50"], seg],
  ["custo", "Custo com IA", ["custo_usd"], usd],
  ["custoOperacao", "Custo por operação", ["custo_por_operacao_usd"], usd],
  ["recuperacao", "Recuperação de falhas", ["recuperacao_de_falhas_pct"], pct],
];

/** Linhas de um motor. O `tempo` do Assistente chega como "não medido" (objeto único, sem p50): cai no motivo. */
export function linhasDoMotor(motor) {
  return LINHAS.map(([chave, rotulo, c, opcoes]) => {
    // medida não medida vem como objeto único no lugar do par p50/p90: o motivo está na raiz
    const medida = caminho(motor, c) ?? caminho(motor, c.slice(0, 1));
    return { chave, rotulo, ...textoDaMedida(medida, opcoes) };
  });
}

/** Fonte `{dados}` ou `{erro}` -> dados ou null (o cartão diz "não foi possível ler"). */
const dadosDe = (f) => (f && typeof f === "object" && "dados" in f ? f.dados : null);

/** Desempenho de cada motor, sempre separados. `null` quando a fonte não veio. */
export function desempenhoDoPainel(fonte) {
  const d = dadosDe(fonte);
  if (!d) return null;
  return {
    dias: numero(d.dias) ?? 7,
    arion: linhasDoMotor(d.arion ?? {}),
    assistente: linhasDoMotor(d.assistente ?? {}),
  };
}

export const PASSO = {
  conferir_reserva_e_reconciliar: "Conferir a reserva e reconciliar a operação",
  conferir_reserva_e_refazer_ou_avisar: "Conferir a reserva e refazer ou avisar o passageiro",
  equipe_decide: "A equipe decide",
  tentar_de_novo_ou_escalar: "Tentar de novo ou passar para a equipe",
  rever_proposta_e_pedir_de_novo: "Rever a proposta e pedir de novo",
};
const TIPO = { operacao: "Operação", tarefa: "Tarefa", proposta: "Proposta" };
const ESTADO = {
  em_execucao: "em execução travada",
  interrompida: "interrompida",
  aguardando_humano: "precisa de uma pessoa",
  falhou: "falhou",
};
const MOTOR = { arion: "Arion", assistente: "Assistente" };

/** Pedido ao Arion para PREPARAR a recuperação. Só texto: quem executa é a pessoa, confirmando o cartão. */
export function pedidoDeRecuperacao(item) {
  const alvo = `${(TIPO[item.tipo] ?? "Item").toLowerCase()} ${item.id}`;
  return `Mostre o que aconteceu com a ${alvo} (${MOTOR[item.motor] ?? item.motor}) e prepare uma proposta de recuperação para eu confirmar. Não execute nada sozinho.`;
}

/** Contagens e itens pendentes. `metricas` traz as propostas aguardando; `pendentes`, o resto. */
export function pendentesDoPainel(metricas, pendentes) {
  const m = dadosDe(metricas);
  const p = dadosDe(pendentes);
  if (!p) return null;
  const c = p.contagens ?? {};
  const medida = (rotulo, valor, opcoes) => ({ rotulo, ...textoDaMedida(valor, opcoes) });
  const contagens = [
    medida("Propostas aguardando decisão", m?.assistente?.propostas?.aguardando),
    medida(
      "Arion: em execução parada há mais de 10 min",
      c.arion?.em_execucao_parada_mais_de_10_min,
    ),
    medida(
      "Assistente: em execução parada há mais de 10 min",
      c.assistente?.em_execucao_parada_mais_de_10_min,
    ),
    medida("Operações interrompidas (Arion)", c.arion?.interrompidas_na_janela),
    medida("Operações interrompidas (Assistente)", c.assistente?.interrompidas_na_janela),
    medida("Propostas que falharam em 24 h", c.assistente?.propostas_que_falharam_em_24h),
    medida("Tarefas esperando uma pessoa", c.tarefas_aguardando_humano),
    medida("Tarefas que falharam", c.tarefas_que_falharam),
  ];
  const itens = (Array.isArray(p.itens) ? p.itens : []).map((i) => {
    const item = { id: String(i.id ?? ""), tipo: i.tipo, motor: i.motor };
    return {
      ...item,
      chave: `${i.tipo}-${i.id}`,
      titulo: `${TIPO[i.tipo] ?? "Item"} ${ESTADO[i.estado] ?? i.estado ?? ""}`.trim(),
      motorRotulo: MOTOR[i.motor] ?? i.motor ?? "",
      desde: i.desde ?? null,
      passo: PASSO[i.proximo_passo] ?? "Pedir ao Arion para conferir",
      pedido: pedidoDeRecuperacao(item),
    };
  });
  return { contagens, itens };
}

/** Só sugestões que PREPARAM (executa false) e têm frase. */
export function sugestoesDoPainel(sugestoes) {
  return (Array.isArray(sugestoes) ? sugestoes : [])
    .filter((s) => s && s.executa === false && typeof s.frase === "string" && s.frase)
    .map((s) => ({
      chave: `${s.tipo}-${s.titulo}`,
      titulo: s.titulo,
      motivo: s.motivo,
      frase: s.frase,
    }));
}
