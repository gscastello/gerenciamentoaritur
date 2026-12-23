// Conhecimento do Arion (lições): categoria, risco, teste, replay, conflito e o que falta para valer.
// Espelha o vocabulário do banco (database/204: fn_conhecimento_categoria / fn_conhecimento_risco, rpc_licao_decidir).
// O banco é quem decide: aqui só se explica em português o que ele vai exigir. Sem React, sem I/O.

const CATEGORIAS = {
  fato: "Fato",
  regra_operacional: "Regra operacional",
  linguagem: "Linguagem do cliente",
  preferencia_atendimento: "Preferência de atendimento",
};

/** Mesma tabela de fn_conhecimento_categoria (tipo desconhecido = o mais cauteloso). */
export function categoriaDaLicao(kind) {
  if (kind === "fato" || kind === "negocio") return "fato";
  if (kind === "linguagem_cliente" || kind === "dito_pelo_cliente") return "linguagem";
  if (kind === "estilo_atendente" || kind === "fluxo_agendamento") return "preferencia_atendimento";
  return "regra_operacional";
}

export const rotuloDaCategoria = (kind) => CATEGORIAS[categoriaDaLicao(kind)];

export const FILTROS_DE_CATEGORIA = [
  { id: "todas", rotulo: "Todas as categorias" },
  ...Object.entries(CATEGORIAS).map(([id, rotulo]) => ({ id, rotulo })),
];

export function filtrarPorCategoria(licoes, categoria) {
  if (!categoria || categoria === "todas") return licoes;
  return licoes.filter((l) => categoriaDaLicao(l.kind) === categoria);
}

/** Risco gravado; lição antiga sem risco: fato e regra operacional já são críticos pela categoria. */
export function riscoDaLicao(l) {
  if (l?.risco === "critico" || l?.risco === "baixo") return l.risco;
  return ["fato", "regra_operacional"].includes(categoriaDaLicao(l?.kind)) ? "critico" : null;
}

const RISCOS = {
  critico: {
    rotulo: "Risco crítico",
    explica: "Mexe em preço, horário, vaga ou regra: só vale com sua aprovação, teste e replay.",
  },
  baixo: { rotulo: "Risco baixo", explica: "Não mexe em preço, horário, vaga nem regra." },
};

export function rotuloDoRisco(risco) {
  return RISCOS[risco]?.rotulo ?? "Risco não avaliado";
}

export const explicacaoDoRisco = (risco) => RISCOS[risco]?.explica ?? "";

/** Teste offline gravado na lição: aprovado, exige o dono (política) ou reprovado. */
export function resumoDoTeste(l) {
  const t = l?.teste;
  if (!t || typeof t !== "object") {
    return { estado: "nao_testado", ok: null, texto: "Ainda não testada", motivos: [] };
  }
  const motivos = Array.isArray(t.motivos) ? t.motivos.filter(Boolean) : [];
  if (!t.aprovado) return { estado: "reprovado", ok: false, texto: "Teste: reprovada", motivos };
  if (t.exige_dono) {
    return { estado: "exige_dono", ok: true, texto: "Teste: exige o dono", motivos };
  }
  return { estado: "aprovado", ok: true, texto: "Teste: aprovada", motivos };
}

const VEREDITOS = {
  aprovado: { ok: true, texto: "Replay aprovado" },
  erro_novo: { ok: false, texto: "Replay reprovado: erro novo" },
  sem_efeito_no_simulador: { ok: false, texto: "Replay sem efeito no simulador" },
  incompleto: { ok: false, texto: "Replay incompleto" },
};

/** Replay no simulador (teste.replay): objeto do relatório, ou "nao_feito". */
export function resumoDoReplay(l) {
  const r = l?.teste?.replay;
  const v = r && typeof r === "object" ? VEREDITOS[r.veredito] : null;
  if (!v) return { estado: "nao_feito", ok: null, texto: "Replay não feito", codigo: null };
  const dia = r.em ? new Date(r.em) : null;
  const quando =
    r.veredito === "aprovado" && dia && !Number.isNaN(dia.getTime())
      ? ` em ${dia.toLocaleDateString("pt-BR")}`
      : "";
  return {
    estado: r.veredito,
    ok: v.ok,
    texto: v.texto + quando,
    codigo: typeof r.codigo === "string" ? r.codigo : null,
    motivo: typeof r.motivo === "string" ? r.motivo : "",
  };
}

/** O dono cola o arquivo licao-<id>.json do simulador: texto -> objeto, ou o que está errado em português. A forma completa o servidor confere. */
export function lerRelatorioColado(texto) {
  const t = String(texto ?? "").trim();
  if (!t) return { ok: false, mensagem: "Cole o conteúdo do relatório (licao-<id>.json)." };
  let r;
  try {
    r = JSON.parse(t);
  } catch {
    return {
      ok: false,
      mensagem: "Isso não é um JSON válido. Cole o arquivo inteiro, de { até }.",
    };
  }
  if (r === null || typeof r !== "object" || Array.isArray(r))
    return {
      ok: false,
      mensagem: "O relatório precisa ser um objeto { ... }, como no arquivo do simulador.",
    };
  return { ok: true, relatorio: r };
}

/** Conflito: o bot (ou a equipe) sugeriu outro texto para uma lição já revisada. Nunca sobrescreve. */
export function conflitoDaLicao(l) {
  if (!l?.proposed_content) return null;
  return { atual: l.content, sugerido: l.proposed_content };
}

/** O que falta para a lição valer, em linguagem simples. Só crítica exige teste e replay. */
export function pendenciasParaValer(l) {
  if (riscoDaLicao(l) !== "critico") return [];
  const faltas = [];
  const teste = resumoDoTeste(l);
  if (teste.estado === "nao_testado") faltas.push("falta rodar o teste offline");
  else if (teste.estado === "reprovado") faltas.push("o teste offline reprovou");
  const replay = resumoDoReplay(l);
  if (replay.estado === "nao_feito") faltas.push("falta o replay");
  else if (replay.estado === "erro_novo") faltas.push("o replay achou erro novo");
  else if (replay.estado === "sem_efeito_no_simulador") faltas.push("o replay não mediu efeito");
  else if (replay.estado === "incompleto") faltas.push("o replay não terminou");
  return faltas;
}

/** Pode aprovar agora? Só admin, só proposta, e crítica só com tudo conferido. */
export function podeAprovar(l, { admin }) {
  if (!admin) return { pode: false, motivo: "Só o dono aprova." };
  if (l?.status !== "proposta") return { pode: false, motivo: "" };
  const faltas = pendenciasParaValer(l);
  if (faltas.length === 0) return { pode: true, motivo: "" };
  const texto = faltas.join("; ");
  return { pode: false, motivo: `Ainda não dá para aprovar: ${texto}.` };
}

const ERROS = [
  [
    "LICAO_CRITICA_SEM_TESTE",
    "Lição de risco crítico só vale com aprovação, teste e replay do mesmo texto.",
  ],
  ["LICAO_SEM_TESTE", 'Falta o teste offline aprovado. Rode "Testar todas" e tente de novo.'],
  ["LICAO_SEM_REPLAY", "Falta o replay no simulador desta lição."],
  ["LICAO_REPLAY_DESATUALIZADO", "O replay é de outro texto: refaça o replay desta versão."],
  ["LICAO_REPLAY_REPROVADO", "O replay não aprovou esta lição."],
  ["INSTRUCAO_CRITICA_SO_ADMIN", "Instrução de risco crítico sobre cliente só o dono dá."],
  ["LICAO_JA_ATIVA", "A lição já está em uso."],
  ["LICAO_NAO_APROVAVEL", "Só proposta ou lição desatualizada pode ser aprovada."],
  ["LICAO_NAO_RECUSAVEL", "Essa lição não está em análise."],
  ["LICAO_JA_ARQUIVADA", "A lição já está desativada."],
  ["LICAO_NAO_ENCONTRADA", "Lição não encontrada: atualize a tela."],
];

/** Mensagem em português para erro do banco sobre lição; null se não for um deles. */
export function explicarErroDaLicao(e) {
  const fonte = `${e?.code ?? ""} ${e?.message ?? ""}`;
  const achado = ERROS.find(([codigo]) => fonte.includes(codigo));
  return achado ? achado[1] : null;
}
