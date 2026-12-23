import { beforeEach, describe, expect, it } from "vitest";
import { apagarConversas, gravarConversa, lerConversa } from "../conversaDoAssistente.js";

beforeEach(() => window.sessionStorage.clear());

describe("conversaDoAssistente", () => {
  it("guarda por usuário e só devolve a do próprio", () => {
    gravarConversa("ana", [{ id: "1", texto: "a" }]);
    expect(lerConversa("ana")).toEqual([{ id: "1", texto: "a" }]);
    expect(lerConversa("beto")).toEqual([]);
  });

  it("sem usuário não grava nem lê; dado quebrado vira lista vazia", () => {
    gravarConversa(null, [{ id: "1" }]);
    expect(window.sessionStorage.length).toBe(0);
    expect(lerConversa(null)).toEqual([]);
    window.sessionStorage.setItem("assistente.conversa.v1:ana", "{ruim");
    expect(lerConversa("ana")).toEqual([]);
    window.sessionStorage.setItem("assistente.conversa.v1:ana", '{"a":1}');
    expect(lerConversa("ana")).toEqual([]);
  });

  it("guarda só as 60 últimas e apaga a chave antiga ao ler", () => {
    window.sessionStorage.setItem("assistente.conversa.v1", "[1]");
    gravarConversa(
      "ana",
      Array.from({ length: 70 }, (_, i) => ({ id: String(i) })),
    );
    expect(lerConversa("ana")).toHaveLength(60);
    expect(window.sessionStorage.getItem("assistente.conversa.v1")).toBeNull();
  });

  it("apagarConversas limpa todos os usuários e deixa o resto", () => {
    gravarConversa("ana", [{ id: "1" }]);
    gravarConversa("beto", [{ id: "2" }]);
    window.sessionStorage.setItem("outra", "x");
    apagarConversas();
    expect(window.sessionStorage.getItem("outra")).toBe("x");
    expect(window.sessionStorage.length).toBe(1);
  });
});
