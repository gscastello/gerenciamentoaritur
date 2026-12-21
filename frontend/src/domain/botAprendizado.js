// Aprendizado do bot (issue #218): regras puras da tela Sistema → Bot →
// Aprendizado. O bot observa as conversas (em qualquer modo) e propõe "lições";
// aqui ficam o agrupamento por situação, os rótulos e os textos de resumo.

export const TIPOS_DE_LICAO = {
  linguagem_cliente: {
    rotulo: "Jeito dos clientes falarem",
    ajuda: "Ajuda o bot a entender gírias, abreviações e pedidos.",
  },
  estilo_atendente: {
    rotulo: "Estilo do atendente",
    ajuda: "Afina o tom e a forma das respostas do bot.",
  },
  fluxo_agendamento: {
    rotulo: "Como o atendente agenda",
    ajuda: "O que o atendente pergunta para fechar uma passagem e em que ordem.",
  },
  situacao: {
    rotulo: "O que responder em cada situação",
    ajuda: "Como o atendente reage a pedidos e problemas comuns. Com número, só vale aprovada.",
  },
  operacao: {
    rotulo: "Como a viagem funciona",
    ajuda:
      "Paradas, plataforma e horários de chegada ditos pelo atendente. Com valor em dinheiro, só vale aprovada.",
  },
  fato: {
    rotulo: "Informação do atendente",
    ajuda: "Regra, valor ou horário dito ao cliente. Só vale depois de aprovada.",
  },
  negocio: {
    rotulo: "Como a empresa funciona",
    ajuda: "Funcionamento da empresa, em visão geral. Só vale depois de aprovada.",
  },
  dito_pelo_cliente: {
    rotulo: "O que os clientes contam",
    ajuda:
      "Lugares, referências, necessidades e dúvidas que os clientes trazem. Ajuda o bot a entender e confirmar; nunca vira preço, horário ou regra. Só vale depois de aprovada.",
  },
};

/** Tipos que mudam o que o bot afirma: só valem depois de aprovados. */
export const TIPOS_QUE_EXIGEM_APROVACAO = ["fato", "negocio", "dito_pelo_cliente"];

/** Divide as lições pelo que o dono precisa fazer com elas. */
export function separarLicoes(licoes = []) {
  const paraRevisar = [];
  const emUso = [];
  const descartadas = [];
  for (const l of licoes) {
    if (l.status === "proposta" || (l.status === "ativa" && (l.needs_review || l.proposed_content)))
      paraRevisar.push(l);
    else if (l.status === "ativa") emUso.push(l);
    else descartadas.push(l);
  }
  const maisVistaPrimeiro = (a, b) =>
    (b.evidence_count ?? 1) - (a.evidence_count ?? 1) ||
    String(b.last_seen_at ?? "").localeCompare(String(a.last_seen_at ?? ""));
  return {
    paraRevisar: paraRevisar.sort(maisVistaPrimeiro),
    emUso: emUso.sort(maisVistaPrimeiro),
    descartadas: descartadas.sort(maisVistaPrimeiro),
  };
}

/** O que acontece quando o dono mexe numa lição. */
export function mudancaDaRevisao(
  licao,
  acao,
  { agora = new Date().toISOString(), ator = null } = {},
) {
  const revisada = { reviewed_at: agora, reviewed_by: ator, needs_review: false };
  switch (acao) {
    case "aprovar": // proposta -> passa a valer
    case "confirmar": // já valia; o dono conferiu
      return { ...revisada, status: "ativa" };
    case "aceitar_sugestao": // o bot viu algo diferente nas conversas e o dono concordou
      return {
        ...revisada,
        status: "ativa",
        content: licao.proposed_content,
        proposed_content: null,
        proposed_at: null,
      };
    case "manter": // o dono confirma o texto atual e descarta a sugestão
      return { ...revisada, status: "ativa", proposed_content: null, proposed_at: null };
    case "recusar":
      return { ...revisada, status: "recusada" };
    case "arquivar":
      return { ...revisada, status: "arquivada" };
    case "desatualizar": // saiu de uso por estar velha; não é recusa
      return { ...revisada, status: "desatualizada" };
    case "restaurar": // volta para a fila de revisão, nunca direto para valer
      return { status: "proposta", needs_review: true, reviewed_at: null, reviewed_by: null };
    default:
      throw new Error(`Ação desconhecida: ${acao} (${licao?.id ?? "?"})`);
  }
}

/** "há 3 h", "há 2 dias", "ainda não" — para a linha de números. */
export function haQuantoTempo(iso, agora = new Date()) {
  if (!iso) return "ainda não";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t) || t < new Date("2001-01-01").getTime()) return "ainda não";
  const min = Math.max(0, Math.round((agora.getTime() - t) / 60000));
  if (min < 1) return "agora há pouco";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

/** Resultado do "Aprender agora" em uma frase. */
export function mensagemDoAprendizado(r) {
  if (!r || r.observacoes === 0) {
    return "Nada novo para aprender: nenhuma conversa observada desde a última vez.";
  }
  const partes = [];
  if (r.novas) partes.push(`${r.novas} lição(ões) nova(s)`);
  if (r.reforcos) partes.push(`${r.reforcos} reforçada(s)`);
  if (r.atualizadas) partes.push(`${r.atualizadas} atualizada(s)`);
  if (r.sugestoes) partes.push(`${r.sugestoes} sugestão(ões) de atualização para você`);
  if (r.clientes) partes.push(`${r.clientes} cliente(s) anotado(s)`);
  if (r.precos) partes.push(`${r.precos} preço(s) para você aprovar`);
  const lido = `Li ${r.observacoes} mensagem(ns).`;
  return partes.length ? `${lido} ${partes.join(", ")}.` : `${lido} Nada de novo para registrar.`;
}

/** Estado explícito da lição (ciclo do Arion 2.0). Só o status "ativa" chega ao prompt do atendente. */
export function estadoDaLicao(l) {
  switch (l?.status) {
    case "ativa":
      return "ativo";
    case "recusada":
      return "rejeitado";
    case "arquivada":
      return "desativado";
    case "desatualizada":
      return "desatualizada";
    case "proposta":
      if (l.reviewed_by) return "aprovado";
      if (l.teste?.aprovado) return "testado";
      if (!l.origem || l.origem === "aprendizado_ia")
        return (l.evidence_count ?? 1) >= 2 ? "hipotese" : "observacao";
      return "proposto";
    default:
      return "desconhecido";
  }
}

const ROTULOS_DE_ESTADO = {
  observacao: "Observação",
  hipotese: "Hipótese",
  proposto: "Proposta",
  testado: "Testada",
  aprovado: "Aprovada",
  ativo: "Em uso",
  desatualizada: "Desatualizada",
  desativado: "Desativada",
  rejeitado: "Recusada",
  desconhecido: "Sem estado",
};

/** Rótulo claro, em português, do estado da lição. */
export function rotuloDoEstado(l) {
  const e = estadoDaLicao(l);
  return ROTULOS_DE_ESTADO[e] ?? ROTULOS_DE_ESTADO.desconhecido;
}

const ROTULOS_DE_ORIGEM = {
  aprendizado_ia: "Aprendida pela IA",
  equipe: "Ensinada pela equipe",
  dono: "Ensinada pelo dono",
};

export function rotuloDaOrigem(origem) {
  return ROTULOS_DE_ORIGEM[origem ?? "aprendizado_ia"] ?? ROTULOS_DE_ORIGEM.aprendizado_ia;
}

/** Resultado do teste offline gravado na lição: {ok, texto, motivos}. */
export function resumoDoTeste(l) {
  if (!l?.teste || typeof l.teste !== "object") {
    return { ok: null, texto: "Ainda não testada", motivos: [] };
  }
  const motivos = Array.isArray(l.teste.motivos) ? l.teste.motivos.filter(Boolean) : [];
  return l.teste.aprovado
    ? { ok: true, texto: "Teste: aprovada", motivos }
    : { ok: false, texto: "Teste: reprovada", motivos };
}

export function rotuloDoRisco(risco) {
  return risco === "critico"
    ? "Risco crítico"
    : risco === "baixo"
      ? "Risco baixo"
      : "Risco não avaliado";
}

export const FILTROS_DE_LICAO = [
  { id: "todas", rotulo: "Todas" },
  { id: "nunca_revisadas", rotulo: "Ativas nunca revisadas" },
  { id: "ativo", rotulo: "Em uso" },
  { id: "proposto", rotulo: "Propostas" },
  { id: "desatualizada", rotulo: "Desatualizadas" },
  { id: "desativado", rotulo: "Desativadas" },
  { id: "rejeitado", rotulo: "Recusadas" },
];

/** Ativa que ninguém conferiu ainda. */
const nuncaRevisada = (l) => l.status === "ativa" && !!l.needs_review;

/** O filtro 'proposto' junta todas as propostas ainda não aprovadas (observação, hipótese, testada, proposta). */
function licaoCombinaComFiltro(l, filtro) {
  if (!filtro || filtro === "todas") return true;
  if (filtro === "nunca_revisadas") return nuncaRevisada(l);
  const e = estadoDaLicao(l);
  if (filtro === "proposto") return ["observacao", "hipotese", "proposto", "testado"].includes(e);
  return e === filtro;
}

export const filtrarLicoes = (licoes, filtro) =>
  licoes.filter((l) => licaoCombinaComFiltro(l, filtro));

export function contagensPorFiltro(licoes = []) {
  return Object.fromEntries(
    FILTROS_DE_LICAO.map((f) => [f.id, filtrarLicoes(licoes, f.id).length]),
  );
}

const ROTULOS_DE_STATUS = {
  ativa: ROTULOS_DE_ESTADO.ativo,
  proposta: ROTULOS_DE_ESTADO.proposto,
  recusada: ROTULOS_DE_ESTADO.rejeitado,
  arquivada: ROTULOS_DE_ESTADO.desativado,
  desatualizada: ROTULOS_DE_ESTADO.desatualizada,
};

const MOTIVOS_DE_TRANSICAO = {
  reversao: "Reversão feita pelo dono",
};

/** Uma linha do histórico: "Em uso → Desatualizada · motivo". */
export function descricaoDaTransicao(t) {
  // o histórico guarda só o status do banco: sem hipótese/observação, que dependem de evidência
  const nome = (s) => ROTULOS_DE_STATUS[s] ?? ROTULOS_DE_ESTADO.desconhecido;
  const de = t.de ? nome(t.de) : "Criada";
  const motivo = t.motivo ? (MOTIVOS_DE_TRANSICAO[t.motivo] ?? t.motivo) : "";
  const mudouTexto = t.dados && t.dados.content_antes !== t.dados.content_depois;
  const extra = motivo || (mudouTexto && t.de ? "Texto alterado" : "");
  return { de, para: nome(t.para), motivo: extra };
}

/** Só dá para reverter transição que tem estado e texto anteriores (a criação não tem). */
export const podeReverter = (t) => !!t?.de && typeof t?.dados?.content_antes === "string";

/** Resultado do "Testar todas" em uma frase. */
export function mensagemDoTesteGeral(r) {
  if (!r || !r.testadas) return "Nenhuma lição em teste (só ativas e propostas são testadas).";
  return `${r.testadas} lição(ões) testada(s): ${r.aprovadas} aprovada(s), ${r.reprovadas} reprovada(s), ${r.criticas} de risco crítico.`;
}
