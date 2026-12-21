import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { fecharTurno, ilegivelNoPedido, type ItemDoPedido, itensAnotados, oQueFalta, type Pedido, proximoPasso, resumoParaOCliente, temSim } from "./pedidoPuro.ts";
import { MENSAGEM_ILEGIVEL } from "./rascunhoPuro.ts";

const item: ItemDoPedido = {
  acao: "criar",
  campos: { trip_date: "2026-12-19", direction: "volta", quantity: 1, route_point_code: "pirapemas" },
  prova: { trip_date: "sábado" },
};
const pedido = (p: Partial<Pedido> = {}): Pedido => ({ status: "aberto", itens: [item], ...p });
const comSim = pedido({ status: "esperando_sim", sim_message_id: 10, ultima_mensagem_id: 10, resumo_enviado: [item] });
const ok = { ok: true } as const;

Deno.test("o que falta, por ação e sentido", () => {
  assertEquals(oQueFalta(item), []);
  assertEquals(oQueFalta({ acao: "criar", campos: {}, prova: {} }), ["trip_date", "direction", "quantity", "route_point_code"]);
  assertEquals(oQueFalta({ ...item, campos: { ...item.campos, direction: "ida", route_point_code: "busca" } }), ["pickup_neighborhood"]);
  assertEquals(oQueFalta({ ...item, campos: { ...item.campos, type: "encomenda", quantity: null } }), []);
  assertEquals(oQueFalta({ acao: "cancelar", campos: { trip_date: "2026-12-19", direction: "ida" }, prova: {} }), ["reservation_id"]);
});

Deno.test("cada status com cada resultado da conferência", () => {
  const conferencias = [ok, { ok: false, saida: "perguntar" }, { ok: false, saida: "equipe" }] as const;
  const esperado: Record<Pedido["status"], string[]> = {
    aberto: ["resumir", "perguntar", "equipe"],
    esperando_cliente: ["resumir", "perguntar", "equipe"],
    esperando_sim: ["gravar", "perguntar", "equipe"],
    gravado: ["equipe", "equipe", "equipe"],
    com_equipe: ["equipe", "equipe", "equipe"],
    desistiu: ["equipe", "equipe", "equipe"],
    expirado: ["equipe", "equipe", "equipe"],
  };
  for (const [status, passos] of Object.entries(esperado)) {
    assertEquals(conferencias.map((c) => proximoPasso({ ...comSim, status: status as Pedido["status"] }, c)), passos, status);
  }
  assertEquals(proximoPasso(pedido({ itens: [] }), ok), "perguntar");
  assertEquals(proximoPasso(pedido({ itens: [{ ...item, campos: {} }] }), ok), "perguntar");
});

Deno.test("só grava com o sim e sem mudança depois do resumo", () => {
  assertEquals(proximoPasso({ ...comSim, sim_message_id: null }, ok), "resumir");
  assertEquals(proximoPasso({ ...comSim, itens: [{ ...item, campos: { ...item.campos, quantity: 2 } }] }, ok), "resumir");
  // o jsonb devolve as chaves em outra ordem e com null
  const relido = { ...item, campos: { route_point_code: "pirapemas", quantity: 1, direction: "volta" as const, trip_date: "2026-12-19", pickup_detail: null } };
  assertEquals(proximoPasso({ ...comSim, resumo_enviado: [relido] }, ok), "gravar");
});

Deno.test("mensagem ilegível depois do resumo derruba o sim", () => {
  const msg = (id: number, quem = "cliente") => [{ id, quem, texto: MENSAGEM_ILEGIVEL }];
  assert(ilegivelNoPedido(msg(11), comSim));
  assertEquals(proximoPasso(comSim, ok, msg(11)), "perguntar");
  // já lida, mas chegou depois do sim
  assertEquals(proximoPasso({ ...comSim, ultima_mensagem_id: 11 }, ok, msg(11)), "perguntar");
  assertEquals(proximoPasso(comSim, ok, msg(9)), "gravar");
  assertEquals(proximoPasso(comSim, ok, msg(11, "equipe")), "gravar");
});

Deno.test("resumo: preço vazio é a combinar, encomenda sem valor", () => {
  const ctx = { hoje: "2026-12-14", pontos: { pirapemas: "Pirapemas" } };
  const r = resumoParaOCliente(pedido(), [70], ctx);
  assert(r.includes("*Volta* de sábado (19/12)") && r.includes("Embarque: Pirapemas") && r.includes("Valor: R$ 70,00"));
  for (const vazio of [null, 0, undefined]) assert(resumoParaOCliente(pedido(), [vazio], ctx).includes("Valor: a combinar"));
  const enc = resumoParaOCliente(pedido({ itens: [{ ...item, campos: { ...item.campos, type: "encomenda" } }] }), [50], ctx);
  assert(!enc.includes("Valor") && !enc.includes("R$"));
  const canc = resumoParaOCliente(pedido({ itens: [{ ...item, acao: "cancelar" }] }), [70], ctx);
  assert(canc.includes("*Cancelar:* *Volta*") && !canc.includes("R$"));
});

Deno.test("fim do turno: equipe, gravado, o que resta, desistiu e pergunta pendente", () => {
  const ida = item; // volta 19/12
  const outra: ItemDoPedido = { ...item, campos: { ...item.campos, trip_date: "2026-12-20" } };
  const feito = { acao: "criar" as const, reservation_id: "r1", trip_date: "2026-12-19", direction: "volta" };
  assertEquals(fecharTurno([ida], {}), { status: "esperando_cliente", itens: [ida] });
  assertEquals(fecharTurno([ida], { feitos: [feito] }), { status: "gravado", itens: [ida] });
  assertEquals(fecharTurno([ida, outra], { feitos: [feito] }), { status: "esperando_cliente", itens: [outra] });
  assertEquals(fecharTurno([ida], { equipe: "erro", feitos: [feito] }).status, "com_equipe");
  assertEquals(fecharTurno([ida], { desistiu: true }).status, "desistiu");
  assertEquals(fecharTurno([], { feitos: [feito] }).status, "gravado");
  // cancelamento casa pela reserva
  const canc: ItemDoPedido = { acao: "cancelar", reservation_id: "r9", campos: {}, prova: {} };
  assertEquals(fecharTurno([canc], { feitos: [{ acao: "cancelar", reservation_id: "r9" }] }).status, "gravado");
});

Deno.test("o que o modelo anota é conferido", () => {
  assertEquals(itensAnotados("x"), []);
  assertEquals(itensAnotados([{ acao: "apagar" }]), []);
  assertEquals(
    itensAnotados([{ acao: "criar", trip_date: "amanhã", direction: "volta", quantity: 0, route_point_code: "pirapemas", outro: 1 }]),
    [{ acao: "criar", reservation_id: null, campos: { direction: "volta", route_point_code: "pirapemas" }, prova: {} }],
  );
});

Deno.test("#674 só há sim com resumo enviado antes, igual, e mensagem nova legível", () => {
  const i: ItemDoPedido = { acao: "criar", campos: { trip_date: "2026-12-15", direction: "ida", quantity: 1, pickup_detail: "Rua X, 10" }, prova: {} };
  const salvo = { resumo_enviado: [i], ultima_mensagem_id: 5 };
  const msg = (id: number, texto: string) => [{ id, quem: "cliente", texto }];
  assert(temSim(salvo, { ...i, campos: { ...i.campos, pickup_detail: "rua x 10" } }, 6, msg(6, "sim")));
  assert(!temSim(null, i, 6, msg(6, "sim")));
  assert(!temSim(salvo, i, 5, msg(5, "sim")));
  assert(!temSim(salvo, { ...i, campos: { ...i.campos, quantity: 2 } }, 6, msg(6, "sim")));
});
