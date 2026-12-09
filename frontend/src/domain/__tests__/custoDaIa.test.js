import { describe, expect, it } from "vitest";
import { dolar, nivelDoCusto, nomeDaOrigem } from "../custoDaIa.js";

describe("custo da IA (#566)", () => {
  it("compara o gasto de hoje com o limite do dia", () => {
    expect(nivelDoCusto(1, 3)).toBe("ok");
    expect(nivelDoCusto(2.4, 3)).toBe("perto");
    expect(nivelDoCusto(3, 3)).toBe("perto");
    expect(nivelDoCusto(3.01, 3)).toBe("passou");
    expect(nivelDoCusto(5, 0)).toBe("ok");
    expect(nivelDoCusto(null, undefined)).toBe("ok");
  });

  it("dá nome às origens e escreve o dólar no jeito brasileiro", () => {
    expect(nomeDaOrigem("revisor")).toBe("Revisor de reservas");
    expect(nomeDaOrigem("outra")).toBe("outra");
    expect(dolar(1.5)).toBe("US$ 1,50");
    expect(dolar("x")).toBe("US$ 0,00");
  });
});
