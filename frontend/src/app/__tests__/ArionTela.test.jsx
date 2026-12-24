import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ valor: null }));
vi.mock("../assistente/contexto.jsx", () => ({ useConversaDoAssistente: () => ctx.valor }));
vi.mock("../../hooks/useArionHistorico.js", () => ({
  useArionHistorico: () => ({ grupos: [], conversas: [], carregando: false, erro: null }),
}));

import ArionTela from "../arion/ArionTela.jsx";

const base = () => ({
  mensagens: [],
  pensando: false,
  erro: null,
  enviar: vi.fn().mockResolvedValue(null),
  confirmar: vi.fn(),
  descartar: vi.fn(),
  limpar: vi.fn(),
  sincronizarEstados: vi.fn(),
});
const FUTURO = new Date(Date.now() + 600_000).toISOString();
const cartao = {
  id: "p1",
  proposta_id: "p1",
  tipo: "mudar",
  estado: "aguardando",
  expira_em: FUTURO,
  descricao: "Passageiro: Ana\nCampo: Quantidade\nAtual: 1\nNovo: 3",
};

describe("ArionTela", () => {
  it("conversa vazia: boas-vindas, sincroniza ao abrir e só mostra acessos da permissão", () => {
    ctx.valor = base();
    render(<ArionTela nome="Ana" papel="financeiro" telas={["agenda"]} />);
    expect(screen.getByLabelText("Boas-vindas do Arion")).toBeInTheDocument();
    expect(ctx.valor.sincronizarEstados).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Desempenho" })).toBeNull();
    expect(screen.getByTestId("arion-estado")).toHaveTextContent("Pronto para ajudar");
  });

  it("cartão aguardando: personagem aguardando; Cancelar recusa e Corrigir só preenche a entrada", () => {
    ctx.valor = {
      ...base(),
      mensagens: [{ id: "1", papel: "assistente", texto: "Proponho:", acoes: [cartao] }],
    };
    render(<ArionTela nome="Ana" papel="admin" telas={[]} />);
    expect(screen.getByTestId("arion-estado")).toHaveTextContent("Aguardando sua confirmação");
    fireEvent.click(screen.getByRole("button", { name: "Corrigir" }));
    expect(screen.getByLabelText("Pedido para o Arion")).toHaveValue("Corrija a proposta: ");
    expect(ctx.valor.confirmar).not.toHaveBeenCalled();
    expect(ctx.valor.descartar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(ctx.valor.descartar).toHaveBeenCalledWith(cartao);
  });

  it("erro do servidor aparece claro e o estado vira atenção", () => {
    ctx.valor = { ...base(), erro: new Error("Falhou de verdade") };
    render(<ArionTela papel="admin" telas={[]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Falhou de verdade");
    expect(screen.getByTestId("arion-estado")).toHaveTextContent("Precisa da sua atenção");
  });

  it("Usar o Assistente antigo fecha os controles e chama onAbrirAntigo", () => {
    ctx.valor = base();
    const onAbrirAntigo = vi.fn();
    render(<ArionTela papel="admin" telas={[]} onAbrirAntigo={onAbrirAntigo} />);
    fireEvent.click(screen.getByRole("button", { name: "Controles do Arion" }));
    fireEvent.click(screen.getByRole("button", { name: "Usar o Assistente antigo" }));
    expect(onAbrirAntigo).toHaveBeenCalled();
  });
});
