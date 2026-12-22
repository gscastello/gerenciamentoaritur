// src/domain/arion.js
//
// Regras da tela ARION (issue #841, plano da Fase 3): estado do personagem, nível de autonomia, saudação,
// sugestões, texto de falha e histórico unificado. Puro: sem React e sem I/O. A tela só desenha o que sai daqui.
//
// Mensagem do assistente (de hooks/useAssistente): { papel, texto, em?: ms, rotas?: [{motor,natureza}],
// acoes?: [{ estado, expira_em, tipo, descricao, proposta_id, concluidaEm?: ms }] }.

import { estadoDoCartao } from "./assistente.js";

export const ESTADOS_DO_PERSONAGEM = [
  "ocioso",
  "ouvindo",
  "pensando",
  "respondendo",
  "executando",
  "aguardando",
  "concluido",
  "atencao",
];

/** Quanto tempo "respondendo" e "concluido" ficam no personagem antes de voltar a "ocioso". */
const JANELA_DO_DESTAQUE_MS = 4000;

const ultimaDoAssistente = (mensagens) =>
  [...(mensagens ?? [])].reverse().find((m) => m?.papel === "assistente") ?? null;

const cartoes = (mensagens) => (mensagens ?? []).flatMap((m) => m?.acoes ?? []);

const recente = (quando, agora) =>
  Number.isFinite(quando) && agora - quando < JANELA_DO_DESTAQUE_MS;

/**
 * Precedência: atencao > ouvindo > executando > pensando > aguardando > concluido > respondendo > ocioso.
 * "atencao" por cartão só vale enquanto a última mensagem é a do assistente (nova fala da pessoa limpa o aviso).
 */
export function estadoDoPersonagem({
  gravando = false,
  transcrevendo = false,
  pensando = false,
  falando = false,
  erro = null,
  mensagens = [],
  agora = Date.now(),
}) {
  const ultima = mensagens.at(-1);
  const daUltima = ultima?.papel === "assistente" ? (ultima.acoes ?? []) : [];
  const estados = cartoes(mensagens).map((a) => estadoDoCartao(a, agora));
  const falhou = daUltima.some((a) => ["falhou", "expirada"].includes(estadoDoCartao(a, agora)));

  if (erro || falhou) return "atencao";
  if (gravando) return "ouvindo";
  if (estados.includes("executando")) return "executando";
  if (pensando || transcrevendo) return "pensando";
  if (estados.includes("aguardando")) return "aguardando";
  if (cartoes(mensagens).some((a) => a.estado === "concluida" && recente(a.concluidaEm, agora)))
    return "concluido";
  if (falando || (ultima?.papel === "assistente" && recente(ultima.em, agora)))
    return "respondendo";
  return "ocioso";
}

const TEXTO_DA_AUTONOMIA = {
  consulta: "Só consultando",
  preparacao: "Preparando uma proposta",
  confirmacao: "Esperando sua confirmação",
  execucao: "Gravando",
  supervisao: "Analisando o atendimento",
};

/** Nível exibido no chip do cabeçalho; `texto` sempre acompanha (nunca só cor). */
export function nivelDeAutonomia({ pensando = false, mensagens = [], agora = Date.now() }) {
  const nivel = (n) => ({ nivel: n, texto: TEXTO_DA_AUTONOMIA[n] });
  const estados = cartoes(mensagens).map((a) => estadoDoCartao(a, agora));
  if (estados.includes("executando")) return nivel("execucao");
  if (estados.includes("aguardando")) return nivel("confirmacao");
  // enquanto pensa, a última resposta é da rodada anterior: não conta
  const ultima = pensando ? null : ultimaDoAssistente(mensagens);
  const rotas = ultima?.rotas ?? [];
  if (rotas.some((r) => r.natureza === "preparacao") || ultima?.acoes?.length)
    return nivel("preparacao");
  if (rotas.some((r) => r.motor === "arion")) return nivel("supervisao");
  return nivel("consulta");
}

/** Hora cheia (0-23) em São Luís, a mesma conta da saudação do Painel. */
export function horaEmFortaleza(data = new Date()) {
  return Number(
    new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Fortaleza",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(data),
  );
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/** "Boa tarde, Ana. 1 proposta espera sua confirmação. 2 pendências abertas." */
export function saudacaoContextual({
  nome,
  hora = horaEmFortaleza(),
  propostasAbertas = 0,
  pendencias = 0,
}) {
  const oi = hora < 12 ? "Bom dia" : hora < 18 ? "Boa tarde" : "Boa noite";
  const primeiro = String(nome ?? "")
    .trim()
    .split(/\s+/)[0];
  const partes = [primeiro ? `${oi}, ${primeiro}.` : `${oi}.`];
  if (propostasAbertas > 0)
    partes.push(
      `${plural(propostasAbertas, "proposta espera", "propostas esperam")} sua confirmação.`,
    );
  if (pendencias > 0)
    partes.push(`${plural(pendencias, "pendência aberta", "pendências abertas")}.`);
  return partes.join(" ");
}

/** 3 a 4 atalhos para a entrada. `completar`: o texto fica na caixa para a pessoa terminar; senão envia. */
export function sugestoesDoMomento({ papel, hora = horaEmFortaleza(), pendencias = 0 }) {
  if (papel === "financeiro")
    return [
      { rotulo: "Caixa do mês", texto: "Como está o caixa do mês?", completar: false },
      { rotulo: "Vencimentos", texto: "O que vence nesta semana?", completar: false },
      { rotulo: "Resumo do extrato", texto: "Resuma o extrato de hoje.", completar: false },
    ];
  const lista = [
    hora < 14
      ? { rotulo: "Agenda de hoje", texto: "Como está a agenda de hoje?", completar: false }
      : { rotulo: "Agenda de amanhã", texto: "Como está a agenda de amanhã?", completar: false },
    { rotulo: "Agendar", texto: "Agende lendo a conversa de ", completar: true },
    { rotulo: "Ensinar Arion", texto: "Ensine ao Arion: ", completar: true },
  ];
  if (pendencias > 0)
    lista.splice(1, 0, {
      rotulo: "Pendências",
      texto: "Quais pendências estão abertas?",
      completar: false,
    });
  else lista.push({ rotulo: "Análises", texto: "Como foi o atendimento hoje?", completar: false });
  return lista;
}

/** Texto de erro da conversa ou da decisão (§10): nunca inventa sucesso. */
export function mensagemDeFalha(err) {
  const msg = String(err?.message ?? "").trim();
  const status = err?.status ?? err?.cause?.context?.status;
  if (status === 403) return "Não tenho permissão para executar essa operação.";
  if (err?.retryable || /failed to fetch|network|timeout|rede|conex/i.test(msg))
    return "Sem conexão. Nada foi enviado; tente de novo.";
  return msg || "Não consegui concluir. Nada foi alterado.";
}

const TIPOS_DE_ENSINO = new Set(["ensinar", "ensinar_lugar"]);
const TEXTO_INTERROMPIDA = "A operação foi interrompida e precisa de revisão.";

const emMs = (iso) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
};

/**
 * Junta o que o banco guardou (grupos de rpc_assistente_historico) com a conversa da sessão, em seções.
 * O estado do servidor vence o da tela; o mesmo `proposta_id` aparece uma vez só. Cada item:
 * { id, tipo, estado, resumo, quando, aviso? }.
 */
export function historicoUnificado({ mensagens = [], grupos = [], agora = Date.now() }) {
  const porId = new Map();
  for (const a of cartoes(mensagens)) {
    const id = a.proposta_id ?? a.id;
    if (id == null) continue;
    porId.set(id, {
      id,
      tipo: a.tipo,
      estado: estadoDoCartao(a, agora),
      resumo: a.descricao ?? "",
      quando: a.criada_em ?? null,
    });
  }
  for (const g of grupos ?? [])
    for (const p of g?.propostas ?? []) {
      const interrompida = p.operacao?.estado === "interrompida" || p.operacao?.estado === "falhou";
      porId.set(p.proposta_id, {
        id: p.proposta_id,
        tipo: p.tipo,
        estado: p.estado,
        resumo: p.resumo ?? "",
        quando: p.decidida_em ?? p.criada_em ?? null,
        ...(interrompida ? { aviso: TEXTO_INTERROMPIDA } : {}),
        ...(p.estado === "falhou" && p.motivo ? { aviso: p.motivo } : {}),
      });
    }

  const secoes = { pendentes: [], operacoes: [], aprendizados: [], erros: [] };
  for (const item of porId.values()) {
    if (item.aviso === TEXTO_INTERROMPIDA || ["falhou", "expirada"].includes(item.estado))
      secoes.erros.push(item);
    else if (item.estado === "aguardando" || item.estado === "executando")
      secoes.pendentes.push(item);
    else if (item.estado === "concluida")
      (TIPOS_DE_ENSINO.has(item.tipo) ? secoes.aprendizados : secoes.operacoes).push(item);
  }
  for (const lista of Object.values(secoes)) lista.sort((a, b) => emMs(b.quando) - emMs(a.quando));

  return {
    ...secoes,
    conversa: mensagens
      .filter((m) => String(m?.texto ?? "").trim())
      .map((m) => ({ papel: m.papel, texto: m.texto })),
  };
}
