import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/useArionHistorico.js", () => ({ useArionHistorico: hook }));

import { HistoricoDoArion } from "../arion/HistoricoDoArion.jsx";

const base = {
  grupos: [],
  conversas: [],
  conversasOk: true,
  carregando: false,
  erro: null,
  recarregar: vi.fn(),
};
const agora = new Date().toISOString();
const d0 = new Date();
const hoje = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, "0")}-${String(d0.getDate()).padStart(2, "0")}`;
const prop = (extra) => ({
  proposta_id: "p",
  tipo: "reservar",
  estado: "concluida",
  resumo: "Resumo sintético",
  decidida_em: agora,
  ...extra,
});
const mostra = (props = {}) => render(<HistoricoDoArion aberta onFechar={() => {}} {...props} />);

describe("HistoricoDoArion", () => {
  beforeEach(() => hook.mockReturnValue(base));

  it("carregando mostra skeleton, não texto solto", () => {
    hook.mockReturnValue({ ...base, carregando: true });
    mostra();
    expect(screen.getByRole("status", { name: /carregando/i })).toBeTruthy();
  });

  it("vazio é dito", () => {
    mostra();
    expect(screen.getByText("Nada por aqui ainda")).toBeTruthy();
  });

  it("erro oferece tentar de novo", () => {
    const recarregar = vi.fn();
    hook.mockReturnValue({ ...base, erro: new Error("x"), recarregar });
    mostra();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(recarregar).toHaveBeenCalled();
  });

  it("mostra seções com resumo, estado em palavras e quando", () => {
    hook.mockReturnValue({
      ...base,
      grupos: [
        {
          propostas: [
            prop({ proposta_id: "a", estado: "aguardando", resumo: "Esperando uma" }),
            prop({ proposta_id: "b" }),
            prop({ proposta_id: "c", tipo: "ensinar", resumo: "Lição sintética" }),
            prop({ proposta_id: "d", estado: "falhou", motivo: "Sem vaga", resumo: "Falhou uma" }),
            prop({
              proposta_id: "e",
              operacao: { estado: "interrompida" },
              resumo: "Interrompida uma",
            }),
          ],
        },
      ],
    });
    mostra();
    for (const nome of [
      "Esperando confirmação",
      "Operações",
      "Aprendizados",
      "Erros e interrupções",
    ])
      expect(screen.getByRole("heading", { name: nome })).toBeTruthy();
    expect(screen.getByText("Lição sintética")).toBeTruthy();
    expect(screen.getByText("Sem vaga")).toBeTruthy();
    expect(screen.getByText("A operação foi interrompida e precisa de revisão.")).toBeTruthy();
    expect(screen.getAllByText(/Concluída · agora há pouco/).length).toBeGreaterThan(0);
  });

  it("conversas anteriores: por dia, clique expande", () => {
    hook.mockReturnValue({
      ...base,
      conversas: [
        {
          dia: hoje,
          conversas: [
            {
              correlation_id: "c1",
              origem: "voz",
              inicio: agora,
              mensagens: [
                { papel: "usuario", texto: "Pergunta sintética", criado_em: agora },
                { papel: "arion", texto: "Resposta sintética", criado_em: agora },
              ],
            },
          ],
        },
      ],
    });
    mostra();
    expect(screen.getByRole("heading", { name: "Conversas anteriores" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Hoje" })).toBeTruthy();
    expect(screen.queryByText("Resposta sintética")).toBeNull();
    const botao = screen.getByRole("button", { name: /Pergunta sintética/ });
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(botao);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Resposta sintética")).toBeTruthy();
  });

  it("conversas_ok=false avisa e nunca finge vazio", () => {
    hook.mockReturnValue({ ...base, conversasOk: false });
    mostra();
    expect(screen.getByText(/conversas anteriores não puderam ser lidas/i)).toBeTruthy();
  });

  it("esta conversa lista as falas da sessão", () => {
    mostra({
      mensagens: [
        { papel: "usuario", texto: "Oi sintético" },
        { papel: "assistente", texto: "Olá sintético" },
      ],
    });
    expect(screen.getByRole("heading", { name: "Esta conversa" })).toBeTruthy();
    expect(screen.getByText("Olá sintético")).toBeTruthy();
  });
});
