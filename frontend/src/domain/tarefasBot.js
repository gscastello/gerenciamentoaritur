// src/domain/tarefasBot.js
//
// Tela "Tarefas do Arion" (Sistema → Bot): regras puras sobre as linhas de bot_tarefas
// (database/162). Rótulos em português claro, filtros, contagens, atraso e resumo do erro.
// Sem React, sem I/O.

import { haQuantoTempo } from "./botAprendizado.js";

const ROTULO_DO_TIPO = {
  reconciliar_operacao: "Operação parada",
  mensagem_parada: "Mensagem sem resposta",
  rotina_sem_rodar: "Rotina com falha",
  lembrete_rodada: "Rodada com falha",
  sentinela_rodada: "Rodada com falha",
  revisor_rodada: "Rodada com falha",
};

const ROTULO_DO_ESTADO = {
  pendente: "Na fila",
  em_execucao: "Em execução",
  concluida: "Concluída",
  falhou: "Falhou, vai tentar de novo",
  aguardando_humano: "Precisa de uma pessoa",
  cancelada: "Cancelada",
};

export const FILTROS = [
  { id: "humano", rotulo: "Precisam de uma pessoa" },
  { id: "atrasadas", rotulo: "Atrasadas" },
  { id: "tentativa", rotulo: "Em tentativa" },
  { id: "concluidas", rotulo: "Concluídas" },
  { id: "todas", rotulo: "Todas" },
];

export const rotuloDoTipo = (tipo) => ROTULO_DO_TIPO[tipo] ?? "Tarefa do bot";
export const rotuloDoEstado = (estado) => ROTULO_DO_ESTADO[estado] ?? "Estado desconhecido";

const ENCERRADAS = ["concluida", "cancelada"];
const tempo = (iso) => {
  const t = iso ? new Date(iso).getTime() : Number.NaN;
  return Number.isFinite(t) ? t : null;
};

/** Prazo vencido e a tarefa ainda não foi concluída nem cancelada. */
export function estaAtrasada(t, agora = new Date()) {
  const prazo = tempo(t?.prazo);
  return prazo !== null && prazo < agora.getTime() && !ENCERRADAS.includes(t.estado);
}

const PREDICADOS = {
  humano: (t) => t.estado === "aguardando_humano",
  atrasadas: (t, agora) => estaAtrasada(t, agora),
  tentativa: (t) => t.estado === "falhou" && Boolean(t.proxima_em),
  concluidas: (t) => t.estado === "concluida",
  todas: () => true,
};

/** Mais urgente primeiro: precisa de gente, depois prioridade (1 é a maior), prazo e criação. */
export function ordenarTarefas(tarefas) {
  const peso = (t) => (t.estado === "aguardando_humano" ? 0 : 1);
  return [...tarefas].sort(
    (a, b) =>
      peso(a) - peso(b) ||
      (a.prioridade ?? 2) - (b.prioridade ?? 2) ||
      (tempo(a.prazo) ?? Number.POSITIVE_INFINITY) - (tempo(b.prazo) ?? Number.POSITIVE_INFINITY) ||
      (tempo(a.criado_em) ?? 0) - (tempo(b.criado_em) ?? 0),
  );
}

export function filtrarTarefas(tarefas, filtro, agora = new Date()) {
  const pred = PREDICADOS[filtro] ?? PREDICADOS.todas;
  return ordenarTarefas((tarefas ?? []).filter((t) => pred(t, agora)));
}

export function contarTarefas(tarefas, agora = new Date()) {
  const lista = tarefas ?? [];
  return Object.fromEntries(
    Object.entries(PREDICADOS).map(([id, pred]) => [
      id,
      lista.filter((t) => pred(t, agora)).length,
    ]),
  );
}

/** "venceu há 2 h" / "vence em 3 h"; vazio sem prazo. */
export function textoDoPrazo(t, agora = new Date()) {
  const prazo = tempo(t?.prazo);
  if (prazo === null) return "";
  if (prazo <= agora.getTime()) {
    return `venceu ${haQuantoTempo(t.prazo, agora)}`.replace(
      "venceu agora há pouco",
      "venceu agora",
    );
  }
  return `vence ${emQuanto(prazo - agora.getTime())}`;
}

/** "em 5 min" / "em 2 h" / "em 3 dias" a partir de uma distância em ms. */
function emQuanto(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `em ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `em ${h} h`;
  return `em ${Math.round(h / 24)} dias`;
}

/** Próxima tentativa só faz sentido para quem falhou e ainda vai tentar. */
export function textoDaProximaTentativa(t, agora = new Date()) {
  const prox = tempo(t?.proxima_em);
  if (t?.estado !== "falhou" || prox === null) return "";
  return prox <= agora.getTime()
    ? "próxima tentativa: já pode"
    : `próxima tentativa ${emQuanto(prox - agora.getTime())}`;
}

export const textoDasTentativas = (t) => `${t?.tentativas ?? 0}/${t?.max_tentativas ?? 0}`;

const LIMITE_DO_RESUMO = 140;
const corta = (s) => (s.length > LIMITE_DO_RESUMO ? `${s.slice(0, LIMITE_DO_RESUMO - 1)}…` : s);

/**
 * Uma frase curta do que deu errado (ou do resultado), sem despejar jsonb. O erro vem em texto;
 * do resultado só entra um campo de texto conhecido (mensagem/resumo), nunca o objeto inteiro.
 */
export function resumoDaTarefa(t) {
  const erro = typeof t?.erro === "string" ? t.erro.replace(/\s+/g, " ").trim() : "";
  if (erro) return corta(erro);
  const r = t?.resultado;
  if (r && typeof r === "object") {
    for (const campo of ["mensagem", "message", "resumo"]) {
      if (typeof r[campo] === "string" && r[campo].trim()) return corta(r[campo].trim());
    }
  }
  return "";
}

export const rotuloDaPrioridade = (p) => (p === 1 ? "Alta" : p === 3 ? "Baixa" : "Média");
