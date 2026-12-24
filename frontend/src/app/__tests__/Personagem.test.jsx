import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Personagem, { ROTULOS_DO_ESTADO } from "../arion/Personagem.jsx";

const ESTADOS = [
  "ocioso",
  "ouvindo",
  "pensando",
  "respondendo",
  "executando",
  "aguardando",
  "concluido",
  "atencao",
];

describe("Personagem", () => {
  it("tem os 8 estados do plano", () => {
    expect(Object.keys(ROTULOS_DO_ESTADO)).toEqual(ESTADOS);
  });

  it.each(ESTADOS)("renderiza %s com data-estado e aria-label", (estado) => {
    const { container } = render(<Personagem estado={estado} />);
    const svg = container.querySelector("svg");
    expect(svg.getAttribute("data-estado")).toBe(estado);
    expect(svg.getAttribute("role")).toBe("img");
    expect(svg.getAttribute("aria-label")).toBe(ROTULOS_DO_ESTADO[estado]);
  });

  it("estado desconhecido cai em ocioso", () => {
    const { container } = render(<Personagem estado="xyz" />);
    expect(container.querySelector("svg").getAttribute("data-estado")).toBe("ocioso");
  });

  it("tamanho compacto é menor que o grande", () => {
    const g = render(<Personagem />).container.querySelector("svg");
    const c = render(<Personagem tamanho="compacto" />).container.querySelector("svg");
    expect(Number(c.getAttribute("width"))).toBeLessThan(Number(g.getAttribute("width")));
  });

  it("nivel vira --arion-nivel limitado de 0 a 1", () => {
    const nivel = (n) =>
      render(<Personagem estado="ouvindo" nivel={n} />)
        .container.querySelector("svg")
        .style.getPropertyValue("--arion-nivel");
    expect(nivel(0.4)).toBe("0.4");
    expect(nivel(7)).toBe("1");
    expect(nivel(-3)).toBe("0");
    expect(nivel(Number.NaN)).toBe("0");
  });

  it("não usa imagem nem href externo e só define variáveis --arion-*", () => {
    const { container } = render(<Personagem estado="pensando" />);
    const svg = container.querySelector("svg");
    expect(svg.querySelector("image")).toBeNull();
    for (const el of svg.querySelectorAll("*")) {
      expect(el.getAttribute("href")).toBeNull();
      expect(el.getAttribute("xlink:href")).toBeNull();
    }
    for (const nome of Array.from(svg.style)) expect(nome).toMatch(/^--arion-/);
  });

  it("duas instâncias não repetem id de gradiente", () => {
    const { container } = render(
      <>
        <Personagem />
        <Personagem tamanho="compacto" />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("[id]")).map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
