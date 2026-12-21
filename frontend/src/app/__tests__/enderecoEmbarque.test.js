import { describe, expect, it } from "vitest";
import { enderecoEmbarque, linhaReserva } from "../tabShared.jsx";

const trips = { ida: { pontos: [{ id: "busca", nome: "Buscar em casa" }] } };
const base = { direcao: "ida", pontoId: "busca", quantidade: 1, telefone: "9", bairro: "" };

describe("busca em casa sem bairro (issue #613)", () => {
  it("mostra o endereço escrito, uma vez só", () => {
    const r = { ...base, rua: "Rua 7", referencia: "praça" };
    expect(enderecoEmbarque(r, trips)).toBe("Rua 7 · ref.: praça");
    expect(linhaReserva(r, trips)).toBe("1P - RUA 7 · REF.: PRAÇA - 9");
  });

  it("sem nada escrito continua avisando", () => {
    expect(enderecoEmbarque(base, trips)).toBe("bairro não informado");
  });
});
