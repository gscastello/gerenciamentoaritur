import { describe, expect, it } from "vitest";
import {
  contarTarefas,
  estaAtrasada,
  filtrarTarefas,
  ordenarTarefas,
  resumoDaTarefa,
  rotuloDaPrioridade,
  rotuloDoEstado,
  rotuloDoTipo,
  textoDaProximaTentativa,
  textoDasTentativas,
  textoDoPrazo,
} from "../tarefasBot.js";

const AGORA = new Date("2026-12-15T12:00:00Z");
const h = (horas) => new Date(AGORA.getTime() + horas * 3600000).toISOString();
const T = (over) => ({
  id: Math.random().toString(36).slice(2),
  tipo: "reconciliar_operacao",
  estado: "pendente",
  prioridade: 2,
  tentativas: 0,
  max_tentativas: 3,
  prazo: null,
  proxima_em: null,
  criado_em: h(-5),
  ...over,
});

describe("rótulos", () => {
  it("tipos viram português claro e rodadas se juntam", () => {
    expect(rotuloDoTipo("reconciliar_operacao")).toBe("Operação parada");
    expect(rotuloDoTipo("mensagem_parada")).toBe("Mensagem sem resposta");
    expect(rotuloDoTipo("rotina_sem_rodar")).toBe("Rotina com falha");
    for (const t of ["lembrete_rodada", "sentinela_rodada", "revisor_rodada"]) {
      expect(rotuloDoTipo(t)).toBe("Rodada com falha");
    }
    expect(rotuloDoTipo("novo")).toBe("Tarefa do bot");
  });
  it("estados", () => {
    expect(rotuloDoEstado("aguardando_humano")).toBe("Precisa de uma pessoa");
    expect(rotuloDoEstado("xyz")).toBe("Estado desconhecido");
  });
});

describe("atraso, filtros e contagens", () => {
  const lista = [
    T({ id: "h", estado: "aguardando_humano", prazo: h(-2) }),
    T({ id: "f", estado: "falhou", proxima_em: h(0.5), prazo: h(3) }),
    T({ id: "c", estado: "concluida", prazo: h(-10) }),
    T({ id: "x", estado: "cancelada", prazo: h(-10) }),
    T({ id: "p", estado: "pendente" }),
  ];
  it("atrasada: prazo vencido e não encerrada", () => {
    expect(estaAtrasada(lista[0], AGORA)).toBe(true);
    expect(estaAtrasada(lista[2], AGORA)).toBe(false);
    expect(estaAtrasada(lista[3], AGORA)).toBe(false);
    expect(estaAtrasada(lista[4], AGORA)).toBe(false);
    expect(estaAtrasada(T({ prazo: "lixo" }), AGORA)).toBe(false);
  });
  it("filtra", () => {
    const ids = (f) => filtrarTarefas(lista, f, AGORA).map((t) => t.id);
    expect(ids("humano")).toEqual(["h"]);
    expect(ids("atrasadas")).toEqual(["h"]);
    expect(ids("tentativa")).toEqual(["f"]);
    expect(ids("concluidas")).toEqual(["c"]);
    expect(ids("todas")).toHaveLength(5);
    expect(ids("inexistente")).toHaveLength(5);
  });
  it("conta", () => {
    expect(contarTarefas(lista, AGORA)).toEqual({
      humano: 1,
      atrasadas: 1,
      tentativa: 1,
      concluidas: 1,
      todas: 5,
    });
    expect(contarTarefas(null, AGORA).todas).toBe(0);
  });
});

describe("ordenação", () => {
  it("precisa de pessoa primeiro, depois prioridade, depois prazo", () => {
    const r = ordenarTarefas([
      T({ id: "baixa", prioridade: 3 }),
      T({ id: "alta-tarde", prioridade: 1, prazo: h(5) }),
      T({ id: "alta-cedo", prioridade: 1, prazo: h(1) }),
      T({ id: "humano", estado: "aguardando_humano", prioridade: 3 }),
    ]);
    expect(r.map((t) => t.id)).toEqual(["humano", "alta-cedo", "alta-tarde", "baixa"]);
  });
});

describe("textos", () => {
  it("prazo", () => {
    expect(textoDoPrazo(T({ prazo: h(-2) }), AGORA)).toBe("venceu há 2 h");
    expect(textoDoPrazo(T({ prazo: h(3) }), AGORA)).toBe("vence em 3 h");
    expect(textoDoPrazo(T({ prazo: h(0.25) }), AGORA)).toBe("vence em 15 min");
    expect(textoDoPrazo(T({ prazo: h(72) }), AGORA)).toBe("vence em 3 dias");
    expect(textoDoPrazo(T(), AGORA)).toBe("");
  });
  it("próxima tentativa só para quem falhou", () => {
    expect(textoDaProximaTentativa(T({ estado: "falhou", proxima_em: h(0.5) }), AGORA)).toBe(
      "próxima tentativa em 30 min",
    );
    expect(textoDaProximaTentativa(T({ estado: "falhou", proxima_em: h(-1) }), AGORA)).toBe(
      "próxima tentativa: já pode",
    );
    expect(textoDaProximaTentativa(T({ estado: "pendente", proxima_em: h(1) }), AGORA)).toBe("");
  });
  it("tentativas", () => {
    expect(textoDasTentativas(T({ tentativas: 2 }))).toBe("2/3");
  });
  it("resumo: erro curto, sem jsonb cru", () => {
    expect(resumoDaTarefa(T({ erro: "  falhou \n ao ler  " }))).toBe("falhou ao ler");
    expect(resumoDaTarefa(T({ erro: "x".repeat(300) }))).toHaveLength(140);
    expect(resumoDaTarefa(T({ resultado: { mensagem: "ok, nada a fazer", ids: [1, 2] } }))).toBe(
      "ok, nada a fazer",
    );
    expect(resumoDaTarefa(T({ resultado: { ids: [1, 2] } }))).toBe("");
    expect(resumoDaTarefa(T())).toBe("");
  });
});

describe("prioridade", () => {
  it("1 alta, 3 baixa, o resto média", () => {
    expect(rotuloDaPrioridade(1)).toBe("Alta");
    expect(rotuloDaPrioridade(3)).toBe("Baixa");
    expect(rotuloDaPrioridade(2)).toBe("Média");
  });
});
