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
    expect(a.erro).toBe(
      "Sem conexão. Se você já confirmou, confira o cartão antes de tentar de novo.",
    );
  });

  it("erro que não é de rede mantém o aviso de tocar de novo", async () => {
    const h = await comCartoes([{ proposta_id: "p1", descricao: "x", expira_em: futuro }]);
    svc.decidir.mockRejectedValue(new Error("Falha estranha"));
    await act(() => h.result.current.confirmar(h.result.current.mensagens.at(-1).acoes[0]));
    expect(h.result.current.mensagens.at(-1).acoes[0].erro).toBe(
      "Falha estranha Se já gravou, tocar de novo só mostra o resultado.",
    );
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

  it("corrigeId vai ao servidor e a proposta antiga vira substituida; Tentar de novo repete a correção", async () => {
    const velha = { proposta_id: "v", descricao: "x", expira_em: futuro };
    const h = await comCartoes([velha]);
    svc.conversar.mockClear();
    svc.conversar.mockResolvedValue(
      resposta([{ proposta_id: "n", descricao: "y", expira_em: futuro }]),
    );
    await act(() => h.result.current.enviar("troque", { corrigeId: "v" }));
    expect(svc.conversar.mock.calls[0][1]).toEqual({ corrigeId: "v" });
    const cartoes = h.result.current.mensagens.flatMap((m) => m.acoes ?? []);
    expect(cartoes.find((a) => a.proposta_id === "v").estado).toBe("substituida");
    expect(cartoes.find((a) => a.proposta_id === "n").estado).toBe("aguardando");

    svc.conversar.mockRejectedValueOnce(new Error("x"));
    await act(() => h.result.current.enviar("outra", { corrigeId: "n" }));
    svc.conversar.mockResolvedValue(resposta([]));
    await act(() => h.result.current.enviar("", { repetir: true }));
    expect(svc.conversar.mock.calls.at(-1)[1]).toEqual({ corrigeId: "n" });
    await act(() => h.result.current.enviar("sem correção"));
    expect(svc.conversar.mock.calls.at(-1)[1]).toEqual({ corrigeId: null });
  });

  it("resposta sem proposta nova não substitui a corrigida", async () => {
    const h = await comCartoes([{ proposta_id: "v", descricao: "x", expira_em: futuro }]);
    svc.conversar.mockResolvedValue(resposta([]));
    await act(() => h.result.current.enviar("e então?", { corrigeId: "v" }));
    expect(h.result.current.mensagens.flatMap((m) => m.acoes ?? [])[0].estado).toBe("aguardando");
  });

  it("duas aguardando do mesmo alvo: só a nova mantém os botões", async () => {
    const alvo = "Passageiro: Zeca\nReserva: Volta 11/11";
    const h = await comCartoes([
      { proposta_id: "a", tipo: "mudar", descricao: alvo, expira_em: futuro },
    ]);
    svc.conversar.mockResolvedValue(
      resposta([{ proposta_id: "b", tipo: "mudar", descricao: alvo, expira_em: futuro }]),
    );
    await act(() => h.result.current.enviar("de novo"));
    const estados = h.result.current.mensagens.flatMap((m) => m.acoes ?? []).map((a) => a.estado);
    expect(estados).toEqual(["substituida", "aguardando"]);
  });

  it("conversa é por usuário: outro usuário não vê nem manda ao modelo a conversa do anterior", async () => {
    svc.conversar.mockResolvedValue(resposta([]));
    const h = renderHook(({ uid }) => useAssistente({ usuarioId: uid }), {
      initialProps: { uid: "ana" },
    });
    await act(() => h.result.current.enviar("segredo da Ana"));
    expect(window.sessionStorage.getItem("assistente.conversa.v1:ana")).toContain("segredo da Ana");

    h.rerender({ uid: "beto" });
    await waitFor(() => expect(h.result.current.mensagens).toEqual([]));
    expect(window.sessionStorage.getItem("assistente.conversa.v1:beto")).not.toContain("Ana");
    await act(() => h.result.current.enviar("oi do Beto"));
    const enviado = JSON.stringify(svc.conversar.mock.calls.at(-1)[0]);
    expect(enviado).toContain("oi do Beto");
    expect(enviado).not.toContain("Ana");

    h.rerender({ uid: "ana" });
    await waitFor(() => expect(h.result.current.mensagens[0].texto).toBe("segredo da Ana"));
  });

  it("a chave antiga (sem uid) nunca é carregada e é apagada", () => {
    window.sessionStorage.setItem(
      "assistente.conversa.v1",
      JSON.stringify([{ id: "m1", papel: "usuario", texto: "de outro" }]),
    );
    const h = renderHook(() => useAssistente({ usuarioId: "ana" }));
    expect(h.result.current.mensagens).toEqual([]);
    expect(window.sessionStorage.getItem("assistente.conversa.v1")).toBeNull();
  });

  it("sem usuário não grava nada na sessão", async () => {
    svc.conversar.mockResolvedValue(resposta([]));
    const h = renderHook(() => useAssistente());
    await act(() => h.result.current.enviar("oi"));
    expect(window.sessionStorage.length).toBe(0);
  });

  it("resposta que chega depois da troca de usuário não aparece para o novo", async () => {
    let solta;
    svc.conversar.mockReturnValue(
      new Promise((r) => {
        solta = r;
      }),
    );
    const h = renderHook(({ uid }) => useAssistente({ usuarioId: uid }), {
      initialProps: { uid: "ana" },
    });
    let p;
    act(() => {
      p = h.result.current.enviar("pergunta da Ana");
    });
    h.rerender({ uid: "beto" });
    await act(async () => {
      solta(resposta([]));
      await p;
    });
    expect(h.result.current.mensagens).toEqual([]);
  });
});
