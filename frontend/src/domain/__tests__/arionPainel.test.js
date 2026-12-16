import { describe, expect, it } from "vitest";
import {
  frasePraEnsinar,
  porcento,
  resumoDeBairros,
  resumoDeMensagens,
  resumoDeOperacoes,
  resumoDePedidos,
  rotuloDoModo,
  textoDaLatencia,
  textoDoPorcento,
} from "../arionPainel.js";

describe("porcento", () => {
  it("arredonda em 1 casa e não inventa 0% sem base", () => {
    expect(porcento(1, 3)).toBe(33.3);
    expect(porcento(2, 3)).toBe(66.7);
    expect(porcento(0, 5)).toBe(0);
    expect(porcento(5, 5)).toBe(100);
    expect(porcento(0, 0)).toBeNull();
  });
});

describe("rotuloDoModo", () => {
  it("traduz os modos e não quebra com um desconhecido", () => {
    expect(rotuloDoModo("ia")).toBe("IA automática");
    expect(rotuloDoModo("sombra")).toBe("Sombra (só aprende)");
    expect(rotuloDoModo("manual")).toBe("Manual");
    expect(rotuloDoModo("x")).toBe("Modo desconhecido");
    expect(rotuloDoModo(undefined)).toBe("Modo desconhecido");
  });
});

describe("resumoDeOperacoes", () => {
  it("sucesso e falha só entre as terminadas", () => {
    const r = resumoDeOperacoes({
      concluida: 6,
      parcialmente_concluida: 1,
      falhou: 2,
      interrompida: 1,
      autorizada: 3,
      em_execucao: 1,
    });
    expect(r).toEqual({
      total: 14,
      emAndamento: 4,
      concluidas: 6,
      parciais: 1,
      falhas: 3,
      sucesso: 60,
      taxaDeFalha: 30,
    });
  });
  it("sem operações: sem taxa", () => {
    const r = resumoDeOperacoes({});
    expect(r.total).toBe(0);
    expect(r.sucesso).toBeNull();
    expect(r.taxaDeFalha).toBeNull();
    expect(resumoDeOperacoes(null).total).toBe(0);
  });
  it("só em andamento: sem taxa mas com total", () => {
    const r = resumoDeOperacoes({ em_execucao: 2 });
    expect(r.total).toBe(2);
    expect(r.sucesso).toBeNull();
  });
});

describe("resumoDePedidos", () => {
  it("separa pendentes, rejeitados e a taxa de resolução entre os encerrados", () => {
    const r = resumoDePedidos({
      aberto: 1,
      esperando_cliente: 2,
      esperando_sim: 3,
      gravado: 6,
      com_equipe: 2,
      desistiu: 1,
      expirado: 1,
    });
    expect(r).toEqual({ pendentes: 6, gravados: 6, comEquipe: 2, rejeitados: 2, resolucao: 60 });
  });
  it("vazio: sem taxa", () => {
    expect(resumoDePedidos({}).resolucao).toBeNull();
    expect(resumoDePedidos(undefined).pendentes).toBe(0);
  });
});

describe("resumoDeMensagens", () => {
  it("a % ignora as sem estado", () => {
    const r = resumoDeMensagens({
      concluida: 74,
      ignorada: 413,
      em_processamento: 2,
      sem_estado: 2917,
    });
    expect(r.processadas).toBe(15.1);
    expect(r.semEstado).toBe(2917);
    expect(r.ignoradas).toBe(413);
    expect(r.emProcessamento).toBe(2);
    expect(r.concluidas).toBe(74);
  });
  it("sem medidas: sem taxa", () => {
    expect(resumoDeMensagens({ sem_estado: 5 }).processadas).toBeNull();
  });
});

describe("textos", () => {
  it("latência em pt-BR e nada sem amostra", () => {
    expect(textoDaLatencia({ p50: 0.1, p90: 0.9, amostra: 74 })).toBe(
      "mediana 0,1 s · 9 em cada 10 até 0,9 s",
    );
    expect(textoDaLatencia({ p50: null, p90: null, amostra: 0 })).toBeNull();
    expect(textoDaLatencia({ p50: 1, p90: 2, amostra: 0 })).toBeNull();
    expect(textoDaLatencia({ p50: null, p90: 2, amostra: 3 })).toBeNull();
    expect(textoDaLatencia(null)).toBeNull();
  });
  it("percentual com vírgula e traço sem dado", () => {
    expect(textoDoPorcento(66.7)).toBe("66,7%");
    expect(textoDoPorcento(0)).toBe("0%");
    expect(textoDoPorcento(null)).toBe("—");
  });
});

describe("resumoDeBairros", () => {
  it("calcula os percentuais sobre o total", () => {
    const r = resumoDeBairros({
      total: 200,
      pela_tabela: 150,
      pelo_apelido: 10,
      sem_bairro: 10,
      fora_da_tabela: 30,
    });
    expect(r).toMatchObject({
      total: 200,
      pelaTabela: 75,
      pelosApelidos: 5,
      semBairro: 5,
      foraDaTabela: 15,
      foraDaTabelaQtd: 30,
    });
  });
  it("sem reservas não vira 0%", () => {
    expect(resumoDeBairros({ total: 0 }).pelaTabela).toBeNull();
    expect(resumoDeBairros(undefined).total).toBe(0);
  });
  it("frase de ensino termina esperando o bairro", () => {
    expect(frasePraEnsinar("Dunas")).toBe("Ensinar lugar ao bot: Dunas fica no bairro ");
  });
});
