import { describe, expect, it } from "vitest";
import { deixadaNaNossaCasa, naBuscaEmCasa } from "../buscaEmCasa.js";

const enc = { tipo: "encomenda", direcao: "ida", pontoId: "busca", localExato: "Rua 7" };

describe("encomenda na busca em casa (issue #613)", () => {
  it("passagem segue o ponto", () => {
    expect(naBuscaEmCasa({ pontoId: "busca" })).toBe(true);
    expect(naBuscaEmCasa({ pontoId: "rodoviaria" })).toBe(false);
  });

  it("entra com coleta em endereço, mesmo sem ponto", () => {
    expect(naBuscaEmCasa(enc)).toBe(true);
    for (const campo of ["localExato", "rua", "bairro"])
      expect(naBuscaEmCasa({ tipo: "encomenda", pontoId: null, [campo]: "x" })).toBe(true);
  });

  it("fica fora: ponto fixo, Volta, sem ponto nem endereço, deixada na nossa casa", () => {
    expect(naBuscaEmCasa({ ...enc, pontoId: "rodoviaria" })).toBe(false);
    expect(naBuscaEmCasa({ ...enc, direcao: "volta" })).toBe(false);
    expect(naBuscaEmCasa({ tipo: "encomenda" })).toBe(false);
    expect(naBuscaEmCasa({ ...enc, localExato: "na nossa casa" })).toBe(false);
    expect(deixadaNaNossaCasa({ localExato: "ele vai deixar" })).toBe(true);
    expect(deixadaNaNossaCasa({ localExato: "vão levar" })).toBe(true);
    expect(deixadaNaNossaCasa(undefined)).toBe(false);
  });
});
