import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const svc = vi.hoisted(() => ({
  conversar: vi.fn(),
  decidir: vi.fn(),
  estadosDasPropostas: vi.fn(),
}));
vi.mock("../../services/assistenteService", () => ({ assistenteService: svc }));
const emit = vi.hoisted(() => vi.fn());
vi.mock("../../observability/events", () => ({
  EVENTS: { ASSISTENTE_DECISAO: "assistente.decisao" },
  emit,
}));

import { useAssistente } from "../useAssistente.js";

const futuro = new Date(Date.now() + 3600_000).toISOString();
const resposta = (acoes) => ({
  texto: "ok",
  acoes,
  substituidas: [],
  correcoes: [],
  correlationId: "c1",
  rotas: [{ motor: "assistente", natureza: "preparacao" }],
});

async function comCartoes(acoes) {
  svc.conversar.mockResolvedValue(resposta(acoes));
  const h = renderHook(() => useAssistente());
  await act(() => h.result.current.enviar("oi"));
  return h;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("useAssistente (tela ARION, passo 2.1)", () => {
  it("guarda em, correlationId e rotas na mensagem do assistente", async () => {
    const h = await comCartoes([]);
    const m = h.result.current.mensagens.at(-1);
    expect(m.correlationId).toBe("c1");
    expect(m.rotas).toEqual([{ motor: "assistente", natureza: "preparacao" }]);
    expect(Number.isFinite(m.em)).toBe(true);
  });

  it("decisão concluída grava concluidaEm e emite evento sem texto", async () => {
    const h = await comCartoes([{ proposta_id: "p1", descricao: "x", expira_em: futuro }]);
    svc.decidir.mockResolvedValue({
      ok: true,
      codigo: "OK",
      estado: "concluida",
      mensagem: "feito",
      replay: true,
    });
    await act(() => h.result.current.confirmar(h.result.current.mensagens.at(-1).acoes[0]));
    const a = h.result.current.mensagens.at(-1).acoes[0];
    expect(a.estado).toBe("concluida");
    expect(Number.isFinite(a.concluidaEm)).toBe(true);
    expect(emit).toHaveBeenCalledWith("assistente.decisao", {
      codigo: "OK",
      replay: true,
      estado: "concluida",
    });
  });

  it("decisão sem resposta volta a aguardando", async () => {
    const h = await comCartoes([{ proposta_id: "p1", descricao: "x", expira_em: futuro }]);
    svc.decidir.mockRejectedValue(new Error("Failed to fetch"));
    await act(() => h.result.current.confirmar(h.result.current.mensagens.at(-1).acoes[0]));
    const a = h.result.current.mensagens.at(-1).acoes[0];
    expect(a.estado).toBe("aguardando");
    expect(a.erro).toMatch(/tocar de novo/);
  });

  it("sincronizarEstados só pede ids abertos e aplica o estado do servidor", async () => {
    const h = await comCartoes([
      { proposta_id: "p1", descricao: "a", expira_em: futuro },
      { proposta_id: "p2", descricao: "b", expira_em: futuro, estado: "recusada" },
    ]);
    svc.estadosDasPropostas.mockResolvedValue([
      { id: "p1", estado: "concluida", expira_em: futuro, motivo: null },
    ]);
    await act(() => h.result.current.sincronizarEstados());
    expect(svc.estadosDasPropostas).toHaveBeenCalledWith(["p1"]);
    const [a, b] = h.result.current.mensagens.at(-1).acoes;
    expect(a.estado).toBe("concluida");
    expect(Number.isFinite(a.concluidaEm)).toBe(true);
    expect(b.estado).toBe("recusada");
  });

  it("sem cartão aberto não consulta; falha de leitura não muda o cartão", async () => {
    const h = await comCartoes([]);
    await act(() => h.result.current.sincronizarEstados());
    expect(svc.estadosDasPropostas).not.toHaveBeenCalled();

    const h2 = await comCartoes([{ proposta_id: "p1", descricao: "a", expira_em: futuro }]);
    const antes = h2.result.current.mensagens;
    svc.estadosDasPropostas.mockRejectedValue(new Error("rede"));
    await act(() => h2.result.current.sincronizarEstados());
    await waitFor(() => expect(svc.estadosDasPropostas).toHaveBeenCalled());
    expect(h2.result.current.mensagens).toBe(antes);
  });
});
