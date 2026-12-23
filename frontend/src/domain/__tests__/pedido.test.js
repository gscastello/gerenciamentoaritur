import { describe, expect, it } from "vitest";
import { correcaoDoPedido, formDoPedido, mudancasDoPedido, pedidoDeAnalise } from "../pedido.js";

const reserva = {
  id: "r1",
  customer_id: "c1",
  data: "2026-12-22",
  direcao: "ida",
  pontoId: "busca",
  bairro: "Cohab",
  quantidade: 2,
  valorUnit: 60,
  nome: "Zequinha Teste",
  telefone: "98988887777",
  status: "confirmada",
};
const inicial = formDoPedido(reserva, "Rua 1");

describe("tela de Pedido", () => {
  it("só manda o que mudou, no formato da rpc_edit_reservation", () => {
    const r = mudancasDoPedido(reserva, { ...inicial, quantidade: "1", valor: "70" }, inicial);
    expect(r.payload).toEqual({
      move: null,
      details: { unit_price: 70 },
      quantity: 1,
      contact: null,
    });
    expect(r.linhas.map((l) => l.campo)).toEqual(["Quantidade", "Preço por passagem"]);
  });

  it("dia, endereço e contato", () => {
    const r = mudancasDoPedido(
      reserva,
      { ...inicial, data: "2026-12-23", endereco: "Rua 2", nome: "Maria Teste" },
      inicial,
    );
    expect(r.payload.move).toEqual({
      trip_date: "2026-12-23",
      direction: "ida",
      route_point_code: "busca",
    });
    expect(r.payload.details).toEqual({
      pickup_detail: "Rua 2",
      street: null,
      reference_point: null,
    });
    expect(r.payload.contact).toEqual({ customer_id: "c1", name: "Maria Teste" });
  });

  it("recusa dado inválido e formulário sem mudança", () => {
    expect(mudancasDoPedido(reserva, inicial, inicial).erro).toBe("Nada mudou.");
    for (const ruim of [{ quantidade: "0" }, { telefone: "12" }, { valor: "abc" }]) {
      expect(mudancasDoPedido(reserva, { ...inicial, ...ruim }, inicial).erro).toBeTruthy();
    }
  });

  it("correção para a fila do Claude", () => {
    const c = correcaoDoPedido({
      linhas: [{ campo: "Quantidade", de: "2", para: "1" }],
      contexto: { telefone: "98988887777" },
      reservaId: "r1",
      peloBot: true,
    });
    expect(c).toMatchObject({
      area: "leitura_agendado",
      o_certo: "Quantidade: 1",
      reserva_id: "r1",
    });
    expect(c.o_que_errou).toContain("Quantidade era 2");
  });

  it("o pedido de análise cabe no limite e guarda as falas mais novas", () => {
    const conversa = Array.from({ length: 60 }, (_, i) => ({
      quem: "cliente",
      texto: `fala ${i} ${"x".repeat(200)}`,
    }));
    const t = pedidoDeAnalise({ telefone: "98988887777", conversa }, reserva);
    expect(t.length).toBeLessThanOrEqual(3900);
    expect(t).toContain("fala 59 ");
    expect(t).not.toContain("fala 0 ");
  });
});
