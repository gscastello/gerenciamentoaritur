import { describe, expect, it } from "vitest";
import {
  FILTROS_DE_CATEGORIA,
  categoriaDaLicao,
  conflitoDaLicao,
  explicacaoDoRisco,
  explicarErroDaLicao,
  filtrarPorCategoria,
  lerRelatorioColado,
  pendenciasParaValer,
  podeAprovar,
  resumoDoReplay,
  resumoDoTeste,
  riscoDaLicao,
  rotuloDaCategoria,
  rotuloDoRisco,
} from "../conhecimento.js";

const L = (over) => ({ kind: "situacao", status: "proposta", risco: "critico", ...over });
const TESTE_OK = { aprovado: true, motivos: [] };
const REPLAY_OK = { veredito: "aprovado", em: "2026-12-20T12:00:00Z", codigo: "a".repeat(64) };

describe("categoria e risco", () => {
  it("categoria espelha fn_conhecimento_categoria; tipo desconhecido é o mais cauteloso", () => {
    expect(categoriaDaLicao("fato")).toBe("fato");
    expect(categoriaDaLicao("negocio")).toBe("fato");
    expect(categoriaDaLicao("operacao")).toBe("regra_operacional");
    expect(categoriaDaLicao("situacao")).toBe("regra_operacional");
    expect(categoriaDaLicao("linguagem_cliente")).toBe("linguagem");
    expect(categoriaDaLicao("dito_pelo_cliente")).toBe("linguagem");
    expect(categoriaDaLicao("estilo_atendente")).toBe("preferencia_atendimento");
    expect(categoriaDaLicao("fluxo_agendamento")).toBe("preferencia_atendimento");
    expect(categoriaDaLicao("xyz")).toBe("regra_operacional");
    expect(rotuloDaCategoria("fato")).toBe("Fato");
    expect(rotuloDaCategoria("estilo_atendente")).toBe("Preferência de atendimento");
  });

  it("filtra por categoria; 'todas' devolve tudo", () => {
    const ls = [{ kind: "fato" }, { kind: "negocio" }, { kind: "estilo_atendente" }];
    expect(filtrarPorCategoria(ls, "todas")).toHaveLength(3);
    expect(filtrarPorCategoria(ls, undefined)).toHaveLength(3);
    expect(filtrarPorCategoria(ls, "fato")).toHaveLength(2);
    expect(filtrarPorCategoria(ls, "linguagem")).toHaveLength(0);
    expect(FILTROS_DE_CATEGORIA.map((f) => f.id)).toEqual([
      "todas",
      "fato",
      "regra_operacional",
      "linguagem",
      "preferencia_atendimento",
    ]);
  });

  it("risco gravado vale; sem risco, fato e regra são críticos e o resto fica sem avaliação", () => {
    expect(riscoDaLicao({ kind: "estilo_atendente", risco: "critico" })).toBe("critico");
    expect(riscoDaLicao({ kind: "fato", risco: "baixo" })).toBe("baixo");
    expect(riscoDaLicao({ kind: "fato" })).toBe("critico");
    expect(riscoDaLicao({ kind: "operacao", risco: null })).toBe("critico");
    expect(riscoDaLicao({ kind: "linguagem_cliente" })).toBeNull();
    expect(riscoDaLicao(null)).toBe("critico"); // sem tipo: o mais cauteloso
  });

  it("risco em palavras, não só cor", () => {
    expect(rotuloDoRisco("critico")).toBe("Risco crítico");
    expect(rotuloDoRisco("baixo")).toBe("Risco baixo");
    expect(rotuloDoRisco(null)).toBe("Risco não avaliado");
    expect(explicacaoDoRisco("critico")).toMatch(/aprovação, teste e replay/);
    expect(explicacaoDoRisco("baixo")).toMatch(/Não mexe/);
    expect(explicacaoDoRisco(undefined)).toBe("");
  });
});

describe("teste offline e replay", () => {
  it("teste: não feito, aprovado, exige o dono e reprovado com motivos", () => {
    expect(resumoDoTeste(L({})).estado).toBe("nao_testado");
    expect(resumoDoTeste(L({})).ok).toBeNull();
    expect(resumoDoTeste(L({ teste: "x" })).estado).toBe("nao_testado");
    expect(resumoDoTeste(L({ teste: TESTE_OK }))).toMatchObject({
      estado: "aprovado",
      ok: true,
      texto: "Teste: aprovada",
    });
    expect(resumoDoTeste(L({ teste: { ...TESTE_OK, exige_dono: true } }))).toMatchObject({
      estado: "exige_dono",
      ok: true,
      texto: "Teste: exige o dono",
    });
    const r = resumoDoTeste(L({ teste: { aprovado: false, motivos: ["duplica", "", null] } }));
    expect(r).toMatchObject({ estado: "reprovado", ok: false, texto: "Teste: reprovada" });
    expect(r.motivos).toEqual(["duplica"]);
    expect(resumoDoTeste(L({ teste: { aprovado: false, motivos: "x" } })).motivos).toEqual([]);
  });

  it("replay: não feito (texto ou ausente), aprovado com data e código, e os três que não liberam", () => {
    expect(resumoDoReplay(L({ teste: { replay: "nao_feito" } }))).toMatchObject({
      estado: "nao_feito",
      ok: null,
      texto: "Replay não feito",
      codigo: null,
    });
    expect(resumoDoReplay(L({})).estado).toBe("nao_feito");
    expect(resumoDoReplay(L({ teste: { replay: { veredito: "xyz" } } })).estado).toBe("nao_feito");
    const ok = resumoDoReplay(L({ teste: { replay: REPLAY_OK } }));
    expect(ok.estado).toBe("aprovado");
    expect(ok.ok).toBe(true);
    expect(ok.texto).toMatch(/^Replay aprovado em \d{2}\/\d{2}\/\d{4}$/);
    expect(ok.codigo).toBe("a".repeat(64));
    expect(
      resumoDoReplay(L({ teste: { replay: { veredito: "aprovado", em: "lixo" } } })).texto,
    ).toBe("Replay aprovado");
    expect(resumoDoReplay(L({ teste: { replay: { veredito: "erro_novo" } } }))).toMatchObject({
      ok: false,
      texto: "Replay reprovado: erro novo",
    });
    expect(
      resumoDoReplay(
        L({ teste: { replay: { veredito: "sem_efeito_no_simulador", motivo: "m" } } }),
      ),
    ).toMatchObject({ ok: false, texto: "Replay sem efeito no simulador", motivo: "m" });
    expect(
      resumoDoReplay(L({ teste: { replay: { veredito: "incompleto", codigo: 3 } } })),
    ).toMatchObject({
      ok: false,
      texto: "Replay incompleto",
      codigo: null,
      motivo: "",
    });
  });
});

describe("conflito", () => {
  it("mostra texto atual e sugerido; sem sugestão não há conflito", () => {
    expect(conflitoDaLicao(L({ content: "a", proposed_content: "b" }))).toEqual({
      atual: "a",
      sugerido: "b",
    });
    expect(conflitoDaLicao(L({ content: "a", proposed_content: null }))).toBeNull();
    expect(conflitoDaLicao(null)).toBeNull();
  });
});

describe("o que falta para valer e se pode aprovar", () => {
  it("risco baixo não exige teste nem replay", () => {
    expect(pendenciasParaValer(L({ risco: "baixo", kind: "estilo_atendente" }))).toEqual([]);
  });

  it("crítica sem teste e sem replay lista os dois", () => {
    expect(pendenciasParaValer(L({}))).toEqual(["falta rodar o teste offline", "falta o replay"]);
  });

  it("cada resultado ruim vira uma frase própria", () => {
    const com = (teste) => pendenciasParaValer(L({ teste }));
    expect(com({ aprovado: false, replay: REPLAY_OK })).toEqual(["o teste offline reprovou"]);
    expect(com({ ...TESTE_OK, replay: { veredito: "erro_novo" } })).toEqual([
      "o replay achou erro novo",
    ]);
    expect(com({ ...TESTE_OK, replay: { veredito: "sem_efeito_no_simulador" } })).toEqual([
      "o replay não mediu efeito",
    ]);
    expect(com({ ...TESTE_OK, replay: { veredito: "incompleto" } })).toEqual([
      "o replay não terminou",
    ]);
    expect(com({ ...TESTE_OK, replay: REPLAY_OK })).toEqual([]);
  });

  it("teste que exige o dono não trava: o dono é quem aprova", () => {
    expect(
      pendenciasParaValer(L({ teste: { ...TESTE_OK, exige_dono: true, replay: REPLAY_OK } })),
    ).toEqual([]);
  });

  it("aprovar: só admin, só proposta, crítica só com tudo conferido", () => {
    const pronta = L({ teste: { ...TESTE_OK, replay: REPLAY_OK } });
    expect(podeAprovar(pronta, { admin: false })).toEqual({
      pode: false,
      motivo: "Só o dono aprova.",
    });
    expect(podeAprovar(pronta, { admin: true })).toEqual({ pode: true, motivo: "" });
    expect(podeAprovar({ ...pronta, status: "ativa" }, { admin: true })).toEqual({
      pode: false,
      motivo: "",
    });
    expect(podeAprovar(L({}), { admin: true })).toEqual({
      pode: false,
      motivo: "Ainda não dá para aprovar: falta rodar o teste offline; falta o replay.",
    });
    expect(podeAprovar(L({ risco: "baixo", kind: "estilo_atendente" }), { admin: true }).pode).toBe(
      true,
    );
  });
});

describe("erros do banco em português", () => {
  it("traduz pelo código no texto ou no campo code", () => {
    expect(explicarErroDaLicao(new Error("LICAO_SEM_REPLAY: x"))).toBe(
      "Falta o replay no simulador desta lição.",
    );
    expect(explicarErroDaLicao({ message: "falha", code: "LICAO_CRITICA_SEM_TESTE" })).toMatch(
      /aprovação, teste e replay/,
    );
    expect(explicarErroDaLicao({ message: "INSTRUCAO_CRITICA_SO_ADMIN" })).toMatch(/só o dono/);
    expect(explicarErroDaLicao({ message: "LICAO_SEM_TESTE" })).toMatch(/Testar todas/);
    expect(explicarErroDaLicao({ message: "LICAO_REPLAY_DESATUALIZADO" })).toMatch(/outro texto/);
    expect(explicarErroDaLicao({ message: "LICAO_REPLAY_REPROVADO" })).toMatch(/não aprovou/);
    expect(explicarErroDaLicao({ message: "LICAO_JA_ATIVA" })).toMatch(/já está em uso/);
    expect(explicarErroDaLicao({ message: "LICAO_NAO_APROVAVEL" })).toMatch(/Só proposta/);
    expect(explicarErroDaLicao({ message: "LICAO_NAO_RECUSAVEL" })).toMatch(/não está em análise/);
    expect(explicarErroDaLicao({ message: "LICAO_JA_ARQUIVADA" })).toMatch(/desativada/);
    expect(explicarErroDaLicao({ message: "LICAO_NAO_ENCONTRADA" })).toMatch(/atualize/);
  });

  it("erro que não é de lição fica com quem chamou", () => {
    expect(explicarErroDaLicao(new Error("Failed to fetch"))).toBeNull();
    expect(explicarErroDaLicao(null)).toBeNull();
  });
});

describe("relatório do replay colado", () => {
  it("aceita o objeto do arquivo e devolve o mesmo conteúdo", () => {
    const r = { veredito: "aprovado", casos: 3 };
    expect(lerRelatorioColado(`  ${JSON.stringify(r)}\n`)).toEqual({ ok: true, relatorio: r });
  });
  it("vazio, JSON quebrado, lista, texto e null viram mensagem clara", () => {
    expect(lerRelatorioColado("")).toEqual({
      ok: false,
      mensagem: "Cole o conteúdo do relatório (licao-<id>.json).",
    });
    expect(lerRelatorioColado(undefined).ok).toBe(false);
    expect(lerRelatorioColado("   ").ok).toBe(false);
    expect(lerRelatorioColado("{veredito: aprovado").mensagem).toMatch(/não é um JSON válido/);
    for (const x of ["[1]", '"a"', "null", "5"])
      expect(lerRelatorioColado(x).mensagem).toMatch(/precisa ser um objeto/);
  });
});
