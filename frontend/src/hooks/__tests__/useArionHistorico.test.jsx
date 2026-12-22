import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const historico = vi.hoisted(() => vi.fn());
vi.mock("../../services/assistenteService", () => ({ assistenteService: { historico } }));
const emit = vi.hoisted(() => vi.fn());
vi.mock("../../observability/events", () => ({
  EVENTS: { ARION_TELA_ABERTA: "arion.tela_aberta" },
  emit,
}));

import { useArionHistorico } from "../useArionHistorico.js";

describe("useArionHistorico", () => {
  it("emite tela aberta e devolve os grupos do servidor", async () => {
    historico.mockResolvedValue([{ correlation_id: "c1", propostas: [] }]);
    const { result } = renderHook(() => useArionHistorico(10));
    expect(emit).toHaveBeenCalledWith("arion.tela_aberta");
    await waitFor(() => expect(result.current.grupos).toHaveLength(1));
    expect(historico).toHaveBeenCalledWith(10);
  });
});
