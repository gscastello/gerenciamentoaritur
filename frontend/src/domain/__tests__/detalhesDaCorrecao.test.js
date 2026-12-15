import { describe, expect, it } from "vitest";
import { detalhesDaCorrecao } from "../detalhesDaCorrecao.js";

describe("detalhesDaCorrecao", () => {
  it("não mostra nada quando não há campos novos", () => {
    expect(detalhesDaCorrecao({ area: "app" })).toEqual([]);
  });
  it("mostra rótulo da ferramenta e os campos preenchidos, em ordem", () => {
    expect(
      detalhesDaCorrecao({
        area: "ferramenta",
        modulo: "operacao_alterar",
        teste: "t",
        resultado: "ok",
      }),
    ).toEqual(["Falha de ferramenta", "Módulo: operacao_alterar", "Teste: t", "Resultado: ok"]);
  });
});
