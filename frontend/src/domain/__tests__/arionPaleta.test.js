import { describe, expect, it } from "vitest";
import { PALETA, PARES, contraste, variaveisCss } from "../arionPaleta.js";

describe("arionPaleta", () => {
  it("contraste conhecido: preto x branco = 21, igual = 1", () => {
    expect(contraste("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contraste("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
    expect(contraste("#123456", "#123456")).toBeCloseTo(1, 5);
  });

  it.each(PARES.map((p) => [p.id, p]))("par %s cumpre o mínimo", (_id, p) => {
    expect(PALETA[p.frente]).toBeDefined();
    expect(PALETA[p.fundo]).toBeDefined();
    expect(contraste(PALETA[p.frente], PALETA[p.fundo])).toBeGreaterThanOrEqual(p.minimo);
  });

  it("mínimos são só 4,5 (texto) ou 3 (ícone/borda/foco)", () => {
    for (const p of PARES) expect([3, 4.5]).toContain(p.minimo);
  });

  it("variaveisCss gera só --arion-* com todos os tokens", () => {
    const v = variaveisCss();
    expect(Object.keys(v)).toHaveLength(Object.keys(PALETA).length);
    for (const k of Object.keys(v)) expect(k).toMatch(/^--arion-[a-z-]+$/);
    expect(v["--arion-superficie-alta"]).toBe(PALETA.superficieAlta);
    expect(v["--arion-texto-sobre-ambar"]).toBe(PALETA.textoSobreAmbar);
  });
});
