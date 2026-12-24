import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import Entrada from "../arion/Entrada.jsx";

describe("Entrada", () => {
  it("escreve, envia por Enter e limpa o campo", () => {
    const onEnviar = vi.fn();
    render(<Entrada pensando={false} onEnviar={onEnviar} />);
    const campo = screen.getByRole("textbox", { name: "Pedido para o Arion" });
    fireEvent.change(campo, { target: { value: "Quantas vagas na Volta?" } });
    fireEvent.keyDown(campo, { key: "Enter" });
    expect(onEnviar).toHaveBeenCalledWith("Quantas vagas na Volta?");
    expect(campo).toHaveValue("");
  });

  it("não envia texto vazio nem enquanto processa; mostra o indicador", () => {
    const onEnviar = vi.fn();
    const { rerender } = render(<Entrada pensando={false} onEnviar={onEnviar} />);
    fireEvent.submit(screen.getByRole("textbox").closest("form"));
    expect(onEnviar).not.toHaveBeenCalled();
    rerender(<Entrada pensando onEnviar={onEnviar} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "oi" } });
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
  });

  it("valorInicial preenche o campo (Corrigir)", () => {
    render(
      <Entrada
        pensando={false}
        onEnviar={vi.fn()}
        valorInicial={{ texto: "Corrija a proposta: ", n: 1 }}
      />,
    );
    expect(screen.getByRole("textbox")).toHaveValue("Corrija a proposta: ");
  });

  it("botões têm btn-press", () => {
    render(<Entrada pensando={false} onEnviar={vi.fn()} />);
    for (const b of screen.getAllByRole("button")) expect(b.className).toContain("btn-press");
  });
});
