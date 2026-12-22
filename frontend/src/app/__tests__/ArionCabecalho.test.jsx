import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AcessosRapidos from "../arion/AcessosRapidos.jsx";
import BoasVindas from "../arion/BoasVindas.jsx";
import Cabecalho, { TEXTO_DO_ESTADO } from "../arion/Cabecalho.jsx";
import Controles from "../arion/Controles.jsx";

describe("Cabecalho", () => {
  it("anuncia o estado em palavras numa região aria-live", () => {
    render(
      <Cabecalho
        estado="aguardando"
        autonomia={{ nivel: "confirmacao", texto: "Esperando sua confirmação" }}
      />,
    );
    const estado = screen.getByTestId("arion-estado");
    expect(estado).toHaveAttribute("aria-live", "polite");
    expect(estado).toHaveTextContent(TEXTO_DO_ESTADO.aguardando);
  });

  it("chip de autonomia tem texto, não só cor", () => {
    render(<Cabecalho autonomia={{ nivel: "execucao", texto: "Gravando" }} />);
    expect(screen.getByTestId("arion-autonomia")).toHaveTextContent("Gravando");
  });

  it("Histórico e Controles chamam os callbacks", () => {
    const onHistorico = vi.fn();
    const onControles = vi.fn();
    render(<Cabecalho onHistorico={onHistorico} onControles={onControles} />);
    fireEvent.click(screen.getByRole("button", { name: "Histórico do Arion" }));
    fireEvent.click(screen.getByRole("button", { name: "Controles do Arion" }));
    expect(onHistorico).toHaveBeenCalledOnce();
    expect(onControles).toHaveBeenCalledOnce();
  });
});

describe("AcessosRapidos", () => {
  const nomes = () => screen.getAllByRole("button").map((b) => b.textContent);

  it("admin vê todos", () => {
    render(<AcessosRapidos telas={["agenda", "pendencias", "sistema"]} />);
    expect(nomes()).toEqual([
      "Reservas",
      "Ensinar Arion",
      "Análises",
      "Pendências",
      "Desempenho",
      "Histórico de operações",
    ]);
  });

  it("financeiro não vê Pendências nem Desempenho", () => {
    render(<AcessosRapidos telas={[{ id: "financeiro" }]} />);
    expect(nomes()).toEqual(["Ensinar Arion", "Análises", "Histórico de operações"]);
  });

  it("cada acesso leva ao destino certo", () => {
    const onIr = vi.fn();
    const onPreencher = vi.fn();
    const onHistorico = vi.fn();
    render(
      <AcessosRapidos
        telas={["agenda", "atendimento"]}
        onIr={onIr}
        onPreencher={onPreencher}
        onHistorico={onHistorico}
      />,
    );
    fireEvent.click(screen.getByText("Reservas"));
    fireEvent.click(screen.getByText("Pendências"));
    fireEvent.click(screen.getByText("Ensinar Arion"));
    fireEvent.click(screen.getByText("Histórico de operações"));
    expect(onIr.mock.calls).toEqual([["agenda"], ["atendimento"]]);
    expect(onPreencher).toHaveBeenCalledWith("Ensine ao Arion: ");
    expect(onHistorico).toHaveBeenCalledOnce();
  });
});

describe("BoasVindas", () => {
  it("saúda, sugere e separa enviar de completar", () => {
    const onSugestao = vi.fn();
    const onPreencher = vi.fn();
    render(
      <BoasVindas
        nome="Ana Souza"
        papel="admin"
        hora={15}
        propostasAbertas={1}
        onSugestao={onSugestao}
        onPreencher={onPreencher}
      />,
    );
    expect(screen.getByText(/Boa tarde, Ana\./)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Agenda de amanhã"));
    fireEvent.click(screen.getByText("Ensinar Arion"));
    expect(onSugestao).toHaveBeenCalledWith("Como está a agenda de amanhã?");
    expect(onPreencher).toHaveBeenCalledWith("Ensine ao Arion: ");
  });

  it("financeiro não recebe sugestão de gravar", () => {
    render(<BoasVindas papel="financeiro" hora={9} />);
    expect(screen.queryByText("Agendar")).toBeNull();
    expect(screen.queryByText("Ensinar Arion")).toBeNull();
  });
});

describe("Controles", () => {
  it("Usar o Assistente antigo chama onAbrirAntigo e o nível atual vem marcado", () => {
    const onAbrirAntigo = vi.fn();
    render(
      <Controles
        aberta
        onFechar={() => {}}
        estado="pensando"
        autonomia={{ nivel: "preparacao", texto: "Preparando uma proposta" }}
        onAbrirAntigo={onAbrirAntigo}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Usar o Assistente antigo" }));
    expect(onAbrirAntigo).toHaveBeenCalledOnce();
    expect(screen.getByText("(agora)")).toBeInTheDocument();
    expect(screen.getByText(/Pensando\./)).toBeInTheDocument();
  });
});
