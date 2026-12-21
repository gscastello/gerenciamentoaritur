import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { chaveDaOperacao, conferirResultado, ESTADOS, estadoDoPedido, podeTransicionar } from "./operacaoPura.ts";

Deno.test("transições válidas e inválidas", () => {
  assert(podeTransicionar("autorizada", "em_execucao"));
  assert(podeTransicionar("autorizada", "interrompida"));
  assert(!podeTransicionar("autorizada", "concluida"));
  for (const p of ["concluida", "parcialmente_concluida", "falhou", "interrompida"] as const) assert(podeTransicionar("em_execucao", p));
  assert(podeTransicionar("interrompida", "concluida"));
  assert(podeTransicionar("interrompida", "falhou"));
  assert(!podeTransicionar("interrompida", "em_execucao"));
  for (const f of ["concluida", "parcialmente_concluida", "falhou"] as const) for (const p of ESTADOS) assert(!podeTransicionar(f, p));
});

Deno.test("estado do pedido", () => {
  assertEquals(estadoDoPedido("aberto"), "RECEBIDA");
  assertEquals(estadoDoPedido("aberto", true), "INTERPRETADA");
  assertEquals(estadoDoPedido("esperando_cliente"), "AGUARDANDO_INFORMAÇÃO");
  assertEquals(estadoDoPedido("esperando_sim"), "AGUARDANDO_CONFIRMAÇÃO");
  assertEquals(estadoDoPedido("gravado"), "CONCLUÍDA");
  assertEquals(estadoDoPedido("com_equipe"), "TRANSFERIDA_PARA_HUMANO");
  assertEquals(estadoDoPedido("desistiu"), "INTERROMPIDA");
  assertEquals(estadoDoPedido("expirado"), "INTERROMPIDA");
});

Deno.test("chave da operação", () => {
  assertEquals(chaveDaOperacao(10, "criar", "2026-12-19|volta"), "cw-10-agente-2026-12-19-volta");
  assertEquals(chaveDaOperacao(10, "espera", "2026-12-19|ida"), "cw-10-espera-2026-12-19-ida");
  assertEquals(chaveDaOperacao(10, "cancelar", "abc"), "cw-10-cancelar-abc");
  assert(chaveDaOperacao(10, "alterar", "abc") !== chaveDaOperacao(11, "alterar", "abc"));
});

const esperado = { trip_date: "2026-12-19", direction: "volta", quantity: 2, ponto: "pirapemas", status: "confirmada" as const, passageiro: "p1" };
const lida = { trip_date: "2026-12-19", direction: "volta", quantity: 2, ponto: "pirapemas", status: "confirmada", passageiro: "p1" };

Deno.test("conferirResultado", () => {
  assertEquals(conferirResultado(esperado, lida), { ok: true, divergencias: [] });
  assertEquals(conferirResultado(esperado, { ...lida, trip_date: "2026-12-20" }).divergencias.length, 1);
  assert(conferirResultado(esperado, { ...lida, quantity: 3 }).divergencias[0].startsWith("quantidade"));
  assert(conferirResultado(esperado, { ...lida, status: "pendente" }).divergencias[0].startsWith("status"));
  const cancel = conferirResultado({ status: "cancelada" }, { ...lida, status: "confirmada" });
  assert(!cancel.ok);
  assert(conferirResultado({ status: "cancelada" }, { status: "cancelada" }).ok);
  assert(!conferirResultado(esperado, null).ok);
  assertEquals(conferirResultado(esperado, { ...lida, direction: "ida", passageiro: "p2" }).divergencias.length, 2);
});
