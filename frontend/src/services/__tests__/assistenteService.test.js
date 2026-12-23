import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../lib/supabaseClient", () => ({
  ServiceError: class extends Error {
    constructor(message, { cause, retryable = false } = {}) {
      super(message);
      this.cause = cause;
      this.retryable = retryable;
    }
  },
  getCurrentUserId: async () => "u1",
  supabase: { functions: { invoke } },
}));

const { assistenteService } = await import("../assistenteService.js");

const falhaDeRede = () => {
  const e = new Error("Failed to send a request to the Edge Function");
  e.name = "FunctionsFetchError";
  return e;
};

beforeEach(() => invoke.mockReset());

describe("assistenteService", () => {
  it("conversar manda corrige_proposta_id só quando há correção", async () => {
    invoke.mockResolvedValue({ data: { success: true, texto: "ok" }, error: null });
    await assistenteService.conversar([{ papel: "usuario", texto: "a" }]);
    await assistenteService.conversar([{ papel: "usuario", texto: "b" }], { corrigeId: "p1" });
    expect(invoke.mock.calls[0][1].body).toEqual({
      modo: "conversar",
      mensagens: [{ papel: "usuario", texto: "a" }],
    });
    expect(invoke.mock.calls[1][1].body.corrige_proposta_id).toBe("p1");
  });

  it("rede caída: conversar e decidir dizem o texto certo, sem retry automático", async () => {
    invoke.mockResolvedValue({ data: null, error: falhaDeRede() });
    await expect(assistenteService.conversar([])).rejects.toMatchObject({
      message: "Sem conexão. Nada foi enviado.",
      rede: true,
      retryable: false,
    });
    await expect(assistenteService.decidir("p1", "confirmar")).rejects.toMatchObject({
      message: "Sem conexão. Se você já confirmou, confira o cartão antes de tentar de novo.",
      rede: true,
    });
  });

  it("erro do servidor guarda o código (SUBSTITUICAO_INVALIDA) e a mensagem", async () => {
    const erro = new Error("não 2xx");
    erro.context = {
      json: async () => ({ message: "Proposta não está aberta.", codigo: "SUBSTITUICAO_INVALIDA" }),
    };
    invoke.mockResolvedValueOnce({ data: null, error: erro });
    await expect(assistenteService.conversar([])).rejects.toMatchObject({
      message: "Proposta não está aberta.",
      codigo: "SUBSTITUICAO_INVALIDA",
    });
    invoke.mockResolvedValueOnce({
      data: { success: false, message: "Já decidida.", codigo: "PROPOSTA_JA_DECIDIDA" },
      error: null,
    });
    await expect(assistenteService.conversar([])).rejects.toMatchObject({
      message: "Já decidida.",
      codigo: "PROPOSTA_JA_DECIDIDA",
    });
  });
});
