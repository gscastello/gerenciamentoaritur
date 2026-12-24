import { describe, expect, it } from "vitest";
import {
  ESTADOS_DO_PERSONAGEM,
  SEM_CONEXAO,
  SEM_CONEXAO_DECIDIR,
  correcaoRecusada,
  erroDeRede,
  estadoDoPersonagem,
  historicoUnificado,
  horaEmFortaleza,
  mensagemDeFalha,
  nivelDeAutonomia,
  resumoCurto,
  saudacaoContextual,
  substituirDuplicadas,
  sugestoesDoMomento,
} from "../arion.js";

const AGORA = Date.parse("2026-12-22T15:00:00Z");
const FUTURO = new Date(AGORA + 600000).toISOString();
const PASSADO = new Date(AGORA - 600000).toISOString();
const card = (estado, extra = {}) => ({
  proposta_id: `p-${estado}`,
  estado,
  expira_em: FUTURO,
  ...extra,
});
const resposta = (acoes = [], extra = {}) => ({
  papel: "assistente",
  texto: "ok",
  acoes,
  ...extra,
});
const pessoa = { papel: "usuario", texto: "oi" };
const est = (p) => estadoDoPersonagem({ agora: AGORA, ...p });

describe("estadoDoPersonagem", () => {
  it("lista os 8 estados do prompt mestre", () => {
    expect(ESTADOS_DO_PERSONAGEM).toHaveLength(8);
  });

  it("ocioso sem nada", () => {
    expect(est({})).toBe("ocioso");
    expect(estadoDoPersonagem({})).toBe("ocioso");
    expect(est({ mensagens: [pessoa, resposta([], { em: AGORA - 5000 })] })).toBe("ocioso");
  });

  it("um caso por estado", () => {
    expect(est({ gravando: true })).toBe("ouvindo");
    expect(est({ pensando: true })).toBe("pensando");
    expect(est({ transcrevendo: true })).toBe("pensando");
    expect(est({ mensagens: [pessoa, resposta([card("executando")])] })).toBe("executando");
    expect(est({ mensagens: [pessoa, resposta([card("aguardando")])] })).toBe("aguardando");
    expect(est({ mensagens: [resposta([card("concluida", { concluidaEm: AGORA - 1000 })])] })).toBe(
      "concluido",
    );
    expect(est({ falando: true })).toBe("respondendo");
    expect(est({ mensagens: [resposta([], { em: AGORA - 1000 })] })).toBe("respondendo");
    expect(est({ erro: "x" })).toBe("atencao");
    expect(est({ mensagens: [pessoa, resposta([card("falhou")])] })).toBe("atencao");
  });

  it("concluido e respondendo só valem por 4 s", () => {
    expect(est({ mensagens: [resposta([card("concluida", { concluidaEm: AGORA - 4000 })])] })).toBe(
      "ocioso",
    );
    expect(est({ mensagens: [resposta([card("concluida")])] })).toBe("ocioso");
    expect(est({ mensagens: [resposta([], { em: AGORA - 3999 })] })).toBe("respondendo");
    expect(est({ mensagens: [resposta([], { em: AGORA - 4000 })] })).toBe("ocioso");
    expect(est({ mensagens: [resposta([], { em: AGORA + 1 })] })).toBe("respondendo");
  });

  it("cartão vencido é atencao; só enquanto a última mensagem é do assistente", () => {
    const vencido = card("aguardando", { expira_em: PASSADO });
    expect(est({ mensagens: [pessoa, resposta([vencido])] })).toBe("atencao");
    expect(est({ mensagens: [resposta([vencido]), pessoa] })).toBe("ocioso");
    expect(est({ mensagens: [resposta([card("expirada")]), pessoa] })).toBe("ocioso");
    expect(est({ mensagens: [pessoa] })).toBe("ocioso");
  });

  it("empates seguem a precedência", () => {
    const abertas = [pessoa, resposta([card("aguardando")])];
    expect(est({ erro: "x", gravando: true, mensagens: abertas })).toBe("atencao");
    expect(est({ gravando: true, pensando: true, mensagens: abertas })).toBe("ouvindo");
    const exec = [resposta([card("executando"), { ...card("aguardando"), proposta_id: "b" }])];
    expect(est({ pensando: true, mensagens: exec })).toBe("executando");
    expect(est({ pensando: true, mensagens: abertas })).toBe("pensando");
    expect(est({ falando: true, mensagens: abertas })).toBe("aguardando");
    const conc = card("concluida", { concluidaEm: AGORA });
    expect(est({ falando: true, mensagens: [resposta([conc], { em: AGORA })] })).toBe("concluido");
    expect(est({ mensagens: [resposta([conc, card("aguardando")])] })).toBe("aguardando");
  });

  it("cartão aguardando de uma resposta antiga continua contando", () => {
    expect(est({ mensagens: [resposta([card("aguardando")]), pessoa] })).toBe("aguardando");
  });
});

describe("nivelDeAutonomia", () => {
  const nivel = (p) => nivelDeAutonomia({ agora: AGORA, ...p });
  it("os 5 níveis com texto", () => {
    expect(nivel({})).toEqual({ nivel: "consulta", texto: "Só consultando" });
    expect(nivelDeAutonomia({}).nivel).toBe("consulta");
    expect(
      nivel({
        mensagens: [resposta([], { rotas: [{ motor: "assistente", natureza: "preparacao" }] })],
      }),
    ).toEqual({
      nivel: "preparacao",
      texto: "Preparando uma proposta",
    });
    expect(nivel({ mensagens: [resposta([card("aguardando")])] })).toEqual({
      nivel: "confirmacao",
      texto: "Esperando sua confirmação",
    });
    expect(nivel({ mensagens: [resposta([card("executando")])] })).toEqual({
      nivel: "execucao",
      texto: "Gravando",
    });
    expect(
      nivel({ mensagens: [resposta([], { rotas: [{ motor: "arion", natureza: "consulta" }] })] }),
    ).toEqual({
      nivel: "supervisao",
      texto: "Analisando o atendimento",
    });
  });

  it("execução vence confirmação; ações já decididas indicam preparação", () => {
    expect(nivel({ mensagens: [resposta([card("executando"), card("aguardando")])] }).nivel).toBe(
      "execucao",
    );
    expect(nivel({ mensagens: [resposta([card("concluida")])] }).nivel).toBe("preparacao");
  });

  it("rota só de consulta no assistente fica em consulta; preparação vence supervisão", () => {
    const so = resposta([], { rotas: [{ motor: "assistente", natureza: "consulta" }] });
    expect(nivel({ mensagens: [so] }).nivel).toBe("consulta");
    const mista = resposta([], {
      rotas: [
        { motor: "arion", natureza: "consulta" },
        { motor: "assistente", natureza: "preparacao" },
      ],
    });
    expect(nivel({ mensagens: [mista] }).nivel).toBe("preparacao");
  });

  it("pensando ignora a rodada anterior mas não os cartões abertos", () => {
    const antiga = resposta([], { rotas: [{ motor: "arion", natureza: "consulta" }] });
    expect(nivel({ pensando: true, mensagens: [antiga] }).nivel).toBe("consulta");
    expect(nivel({ pensando: true, mensagens: [resposta([card("aguardando")])] }).nivel).toBe(
      "confirmacao",
    );
    expect(nivel({ pensando: false, mensagens: [antiga] }).nivel).toBe("supervisao");
  });

  it("cartão vencido não conta como confirmação", () => {
    expect(
      nivel({ mensagens: [resposta([card("aguardando", { expira_em: PASSADO })])] }).nivel,
    ).toBe("preparacao");
  });
});

describe("saudação", () => {
  it("faixas de hora", () => {
    expect(saudacaoContextual({ nome: "Ana", hora: 0 })).toBe("Bom dia, Ana.");
    expect(saudacaoContextual({ nome: "Ana", hora: 11 })).toBe("Bom dia, Ana.");
    expect(saudacaoContextual({ nome: "Ana", hora: 12 })).toBe("Boa tarde, Ana.");
    expect(saudacaoContextual({ nome: "Ana", hora: 17 })).toBe("Boa tarde, Ana.");
    expect(saudacaoContextual({ nome: "Ana", hora: 18 })).toBe("Boa noite, Ana.");
    expect(saudacaoContextual({ nome: "Ana", hora: 23 })).toBe("Boa noite, Ana.");
  });

  it("primeiro nome, sem nome e plural", () => {
    expect(saudacaoContextual({ nome: "  Ana Souza ", hora: 15 })).toBe("Boa tarde, Ana.");
    expect(saudacaoContextual({ hora: 15 })).toBe("Boa tarde.");
    expect(saudacaoContextual({ nome: "  ", hora: 9 })).toBe("Bom dia.");
    expect(saudacaoContextual({ nome: "Ana", hora: 15, propostasAbertas: 1 })).toBe(
      "Boa tarde, Ana. 1 proposta espera sua confirmação.",
    );
    expect(saudacaoContextual({ nome: "Ana", hora: 15, propostasAbertas: 2, pendencias: 1 })).toBe(
      "Boa tarde, Ana. 2 propostas esperam sua confirmação. 1 pendência aberta.",
    );
    expect(saudacaoContextual({ nome: "Ana", hora: 15, pendencias: 3 })).toBe(
      "Boa tarde, Ana. 3 pendências abertas.",
    );
  });

  it("a hora padrão é a de Fortaleza", () => {
    // 02:30 UTC = 23:30 em Fortaleza (UTC-3) do dia anterior
    expect(horaEmFortaleza(new Date("2026-12-22T02:30:00Z"))).toBe(23);
    expect(horaEmFortaleza(new Date("2026-12-22T15:00:00Z"))).toBe(12);
    const h = horaEmFortaleza();
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(24);
    expect(saudacaoContextual({ nome: "Ana" })).toMatch(/^(Bom dia|Boa tarde|Boa noite), Ana\.$/);
  });
});

describe("sugestoesDoMomento", () => {
  const texto = (l) => l.map((s) => s.texto).join(" | ");
  it("financeiro só consulta: nada de gravar", () => {
    const l = sugestoesDoMomento({ papel: "financeiro", hora: 10, pendencias: 5 });
    expect(l.length).toBeGreaterThanOrEqual(3);
    expect(l.every((s) => s.completar === false)).toBe(true);
    expect(texto(l)).not.toMatch(/agende|ensine|lance|grave|registre|cancele/i);
  });

  it("admin e atendente: 3 a 4 atalhos, com pendências quando existem", () => {
    for (const papel of ["admin", "atendente"]) {
      const sem = sugestoesDoMomento({ papel, hora: 10, pendencias: 0 });
      const com = sugestoesDoMomento({ papel, hora: 10, pendencias: 2 });
      expect(sem).toHaveLength(4);
      expect(com).toHaveLength(4);
      expect(texto(sem)).not.toContain("pendências");
      expect(texto(com)).toContain("pendências");
      expect(sem.every((s) => s.rotulo && s.texto && typeof s.completar === "boolean")).toBe(true);
    }
    expect(sugestoesDoMomento({ papel: "admin" })).toHaveLength(4);
  });

  it("agenda de hoje de manhã, de amanhã à tarde; atalhos de completar ficam na caixa", () => {
    expect(sugestoesDoMomento({ papel: "admin", hora: 13 })[0].texto).toMatch(/hoje/);
    expect(sugestoesDoMomento({ papel: "admin", hora: 14 })[0].texto).toMatch(/amanhã/);
    const l = sugestoesDoMomento({ papel: "admin", hora: 9 });
    expect(l.find((s) => s.rotulo === "Agendar").completar).toBe(true);
    expect(l.find((s) => s.rotulo === "Ensinar Arion").texto).toBe("Ensine ao Arion: ");
  });
});

describe("mensagemDeFalha", () => {
  it("sem rede", () => {
    const msg = "Sem conexão. Nada foi enviado.";
    expect(SEM_CONEXAO).toBe(msg);
    expect(mensagemDeFalha({ retryable: true, message: "x" })).toBe(msg);
    expect(mensagemDeFalha(new Error("Failed to fetch"))).toBe(msg);
    expect(mensagemDeFalha(new Error("NetworkError when attempting"))).toBe(msg);
    expect(mensagemDeFalha(new Error("timeout"))).toBe(msg);
    expect(mensagemDeFalha(new Error("Failed to send a request to the Edge Function"))).toBe(msg);
    const fetchErro = new Error("x");
    fetchErro.name = "FunctionsFetchError";
    expect(mensagemDeFalha(fetchErro)).toBe(msg);
  });

  it("erroDeRede reconhece só falta de rede", () => {
    expect(erroDeRede({ rede: true })).toBe(true);
    expect(erroDeRede({ name: "FunctionsFetchError", message: "" })).toBe(true);
    expect(erroDeRede(new Error("Load failed"))).toBe(true);
    expect(erroDeRede(new Error("Sem conexão. Nada foi enviado."))).toBe(true);
    expect(erroDeRede(new Error("Negado"))).toBe(false);
    expect(erroDeRede(null)).toBe(false);
    expect(SEM_CONEXAO_DECIDIR).toBe(
      "Sem conexão. Se você já confirmou, confira o cartão antes de tentar de novo.",
    );
  });

  it("correção recusada pelo servidor diz que nada foi alterado", () => {
    for (const codigo of ["SUBSTITUICAO_INVALIDA", "PROPOSTA_JA_DECIDIDA"]) {
      expect(correcaoRecusada({ codigo })).toBe(true);
      expect(mensagemDeFalha({ codigo, message: "x", retryable: true })).toBe(
        "Essa proposta já foi decidida; nada foi alterado.",
      );
    }
    expect(correcaoRecusada({ codigo: "OUTRO" })).toBe(false);
    expect(correcaoRecusada(null)).toBe(false);
  });

  it("403", () => {
    const msg = "Não tenho permissão para executar essa operação.";
    expect(mensagemDeFalha({ status: 403, message: "x" })).toBe(msg);
    expect(mensagemDeFalha({ cause: { context: { status: 403 } }, message: "x" })).toBe(msg);
  });

  it("servidor e vazio", () => {
    expect(mensagemDeFalha(new Error("O preço mudou."))).toBe("O preço mudou.");
    expect(mensagemDeFalha(null)).toBe("Não consegui concluir. Nada foi alterado.");
    expect(mensagemDeFalha({ message: "   " })).toBe("Não consegui concluir. Nada foi alterado.");
  });
});

describe("historicoUnificado", () => {
  const prop = (id, tipo, estado, extra = {}) => ({
    proposta_id: id,
    tipo,
    estado,
    resumo: `resumo ${id}`,
    criada_em: "2026-12-20T10:00:00Z",
    decidida_em: null,
    operacao: null,
    ...extra,
  });
  const h = (grupos, mensagens = []) => historicoUnificado({ mensagens, grupos, agora: AGORA });

  it("vazio", () => {
    expect(historicoUnificado({})).toEqual({
      pendentes: [],
      operacoes: [],
      aprendizados: [],
      erros: [],
      conversa: [],
    });
    expect(
      h([{ correlation_id: "c", propostas: [] }, { correlation_id: "d" }, null]),
    ).toMatchObject({
      pendentes: [],
      operacoes: [],
    });
  });

  it("aguardando já vencida (expira_em) vai para erros como expirada; a que vale segue pendente", () => {
    const r = h([
      {
        propostas: [
          prop("v", "mudar", "aguardando", { expira_em: PASSADO }),
          prop("w", "mudar", "aguardando", { expira_em: FUTURO }),
          prop("x", "mudar", "aguardando", { expira_em: new Date(AGORA).toISOString() }),
        ],
      },
    ]);
    expect(r.pendentes.map((i) => i.id)).toEqual(["w"]);
    expect(r.erros.map((i) => i.id).sort()).toEqual(["v", "x"]);
    expect(r.erros.find((i) => i.id === "v").estado).toBe("expirada");
  });

  it("cada seção, com operação nula e aviso de interrompida", () => {
    const r = h([
      {
        propostas: [
          prop("a", "criar", "aguardando"),
          prop("b", "mudar", "concluida", {
            decidida_em: "2026-12-21T10:00:00Z",
            operacao: { estado: "concluida" },
          }),
          prop("c", "ensinar", "concluida"),
          prop("d", "ensinar_lugar", "concluida"),
          prop("e", "criar", "falhou", { motivo: "Sem vaga." }),
          prop("f", "criar", "expirada"),
          prop("g", "mudar", "concluida", { operacao: { estado: "interrompida" } }),
          prop("h", "cancelar", "recusada"),
          prop("i", "mudar", "concluida", { operacao: null }),
        ],
      },
    ]);
    expect(r.pendentes.map((i) => i.id)).toEqual(["a"]);
    expect(r.operacoes.map((i) => i.id)).toEqual(["b", "i"]);
    expect(r.aprendizados.map((i) => i.id).sort()).toEqual(["c", "d"]);
    expect(r.erros.map((i) => i.id).sort()).toEqual(["e", "f", "g"]);
    expect(r.erros.find((i) => i.id === "g").aviso).toBe(
      "A operação foi interrompida e precisa de revisão.",
    );
    expect(r.erros.find((i) => i.id === "e").aviso).toBe("Sem vaga.");
    expect(r.erros.find((i) => i.id === "f").aviso).toBeUndefined();
    expect(r.operacoes[0]).toEqual({
      id: "b",
      tipo: "mudar",
      estado: "concluida",
      resumo: "resumo b",
      quando: "2026-12-21T10:00:00Z",
    });
    expect(
      h([{ propostas: [prop("x", "mudar", "concluida", { operacao: { estado: "falhou" } })] }])
        .erros,
    ).toHaveLength(1);
  });

  it("mais recentes primeiro; data inválida vai para o fim", () => {
    const r = h([
      {
        propostas: [
          prop("velha", "criar", "concluida", { criada_em: "2026-12-01T00:00:00Z" }),
          prop("sem", "criar", "concluida", { criada_em: null }),
          prop("nova", "criar", "concluida", { criada_em: "2026-12-10T00:00:00Z" }),
          prop("lixo", "criar", "concluida", { criada_em: "ontem" }),
        ],
      },
    ]);
    expect(r.operacoes.map((i) => i.id).slice(0, 2)).toEqual(["nova", "velha"]);
  });

  it("a conversa da sessão entra; o servidor vence o estado da tela e não duplica", () => {
    const msgs = [
      pessoa,
      { papel: "assistente", texto: "", acoes: [] },
      resposta([
        {
          proposta_id: "a",
          id: "a",
          tipo: "criar",
          estado: "aguardando",
          expira_em: FUTURO,
          descricao: "Nova reserva",
          criada_em: "2026-12-22T10:00:00Z",
        },
        {
          proposta_id: "z",
          id: "z",
          tipo: "mudar",
          estado: "aguardando",
          expira_em: PASSADO,
          descricao: "Mudar",
        },
        {
          id: "so-id",
          tipo: "criar",
          estado: "aguardando",
          expira_em: FUTURO,
          descricao: "Por id",
        },
        { tipo: "criar", estado: "aguardando", expira_em: FUTURO, descricao: "Sem id" },
      ]),
    ];
    const r = h(
      [{ propostas: [prop("a", "criar", "concluida", { decidida_em: "2026-12-22T11:00:00Z" })] }],
      msgs,
    );
    expect(r.pendentes.map((i) => i.id)).toEqual(["so-id"]);
    expect(r.operacoes.map((i) => i.id)).toEqual(["a"]);
    expect(r.operacoes[0].resumo).toBe("resumo a");
    expect(r.erros.map((i) => i.id)).toEqual(["z"]);
    expect(r.conversa).toEqual([
      { papel: "usuario", texto: "oi" },
      { papel: "assistente", texto: "ok" },
    ]);
    const so = h([], msgs);
    expect(so.pendentes.map((i) => i.id).sort()).toEqual(["a", "so-id"]);
    expect(so.pendentes.find((i) => i.id === "a")).toMatchObject({
      resumo: "Nova reserva",
      quando: "2026-12-22T10:00:00Z",
    });
  });
});

describe("substituirDuplicadas", () => {
  const desc = (nome, reserva = "Volta 11/11") => `Passageiro: ${nome}\nReserva: ${reserva}`;
  const msg = (...acoes) => resposta(acoes);
  const c = (id, nome, extra = {}) => ({
    proposta_id: id,
    estado: "aguardando",
    tipo: "mudar",
    descricao: desc(nome),
    ...extra,
  });

  it("duas aguardando do mesmo alvo: só a mais nova segue aberta", () => {
    const r = substituirDuplicadas([msg(c("a", "Zeca")), pessoa, msg(c("b", "Zeca"))]);
    expect(r[0].acoes[0].estado).toBe("substituida");
    expect(r[2].acoes[0].estado).toBe("aguardando");
  });

  it("alvos diferentes (passageiro, reserva ou tipo) não se mexem", () => {
    const lista = [
      msg(c("a", "Zeca"), c("b", "Maria"), c("c", "Zeca", { tipo: "cancelar" })),
      msg({ ...c("d", "Zeca"), descricao: desc("Zeca", "Ida 12/11") }),
    ];
    expect(substituirDuplicadas(lista)).toEqual(lista);
  });

  it("sem passageiro ou reserva na descrição não há como afirmar o alvo", () => {
    const sem = (id) => ({ proposta_id: id, estado: "aguardando", tipo: "mudar", descricao: "x" });
    const semReserva = (id) => ({ ...sem(id), descricao: "Passageiro: Zeca" });
    expect(
      substituirDuplicadas([
        msg(sem("a"), sem("b"), semReserva("c"), semReserva("d")),
      ])[0].acoes.map((a) => a.estado),
    ).toEqual(["aguardando", "aguardando", "aguardando", "aguardando"]);
  });

  it("só mexe em quem está aguardando", () => {
    const r = substituirDuplicadas([
      msg(c("a", "Zeca", { estado: "concluida" })),
      msg(c("b", "Zeca")),
    ]);
    expect(r[0].acoes[0].estado).toBe("concluida");
    expect(r[1].acoes[0].estado).toBe("aguardando");
  });
});

describe("resumoCurto", () => {
  it("usa o passageiro; sem ele, a primeira linha; corta no limite", () => {
    expect(resumoCurto("Passageiro: Zequinha\nReserva: x")).toBe("Zequinha");
    expect(resumoCurto("Mudar embarque\nmais")).toBe("Mudar embarque");
    expect(resumoCurto(`Passageiro: ${"A".repeat(40)}`)).toBe(`${"A".repeat(31)}…`);
    expect(resumoCurto(`Passageiro: ${"A".repeat(32)}`)).toBe("A".repeat(32));
    expect(resumoCurto(null)).toBe("");
  });
});
