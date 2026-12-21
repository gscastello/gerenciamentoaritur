import { assertEquals, assertNotEquals } from "jsr:@std/assert";
import { chaveDaReservaDoAgente, chaveDoAgendado, mesmoPedido, replayConfere, retornoJaTemReserva } from "./chaveDaReserva.ts";

Deno.test("chave: Ida e Volta na mesma mensagem têm chaves diferentes; o mesmo pedido repete a chave", () => {
  const ida = chaveDaReservaDoAgente(10, "agente", "2026-12-20", "ida");
  const volta = chaveDaReservaDoAgente(10, "agente", "2026-12-20", "volta");
  assertNotEquals(ida, volta);
  assertEquals(ida, chaveDaReservaDoAgente(10, "agente", "2026-12-20", "ida"));
  assertNotEquals(ida, chaveDaReservaDoAgente(10, "agente", "2026-12-21", "ida"));
  assertNotEquals(ida, chaveDaReservaDoAgente(10, "espera", "2026-12-20", "ida"));
});

Deno.test("replay: reserva de outra viagem não confere; da mesma viagem confere", () => {
  const ida = { trip: { trip_date: "2026-12-20", direction: "ida" } };
  assertEquals(replayConfere(ida, "2026-12-20", "volta"), false);
  assertEquals(replayConfere(ida, "2026-12-21", "ida"), false);
  assertEquals(replayConfere(ida, "2026-12-20", "ida"), true);
  assertEquals(replayConfere(null, "2026-12-20", "ida"), false);
});

Deno.test("JA_TEM_RESERVA: terceiro não recebe id, quantidade, status, ponto nem nome", () => {
  const existente = { id: "res-secreta", quantity: 3, status: "confirmada", route_point: { name: "Ponto X" } };
  const t = retornoJaTemReserva(true, existente, "x");
  assertEquals(Object.keys(t).sort(), ["codigo", "erro", "ok"]);
  const texto = JSON.stringify(t);
  for (const v of ["res-secreta", "confirmada", "Ponto X", "reserva_existente", "quantidade"]) assertEquals(texto.includes(v), false, v);
  assertEquals(t.codigo, "JA_TEM_RESERVA");
});

Deno.test("JA_TEM_RESERVA: o próprio cliente continua vendo a reserva dele", () => {
  const r = retornoJaTemReserva(false, { id: "r1", quantity: 2, status: "pendente", route_point: { name: "P" } }, "msg") as Record<string, unknown>;
  assertEquals(r.erro, "msg");
  assertEquals(r.reserva_existente, { reserva_id: "r1", quantidade: 2, status: "pendente", ponto: "P" });
});

Deno.test("chave: passageiros diferentes na mesma mensagem e viagem não viram reenvio", () => {
  const a = chaveDaReservaDoAgente(10, "agente", "2026-12-20", "volta", "98911111111");
  const b = chaveDaReservaDoAgente(10, "agente", "2026-12-20", "volta", "98922222222");
  if (a === b || a === chaveDaReservaDoAgente(10, "agente", "2026-12-20", "volta")) throw new Error("chaves iguais");
});

Deno.test("Agendado: data e tipo entram na chave; a antiga segue no formato gravado", () => {
  const c = (data: string, tipo: string, fone: string | null = null) => chaveDoAgendado(10, data, "ida", tipo, fone, "98900000001");
  const a = c("2030-01-10", "passagem");
  assertNotEquals(a.nova, c("2030-01-11", "passagem").nova);
  assertNotEquals(a.nova, c("2030-01-10", "encomenda").nova);
  assertEquals(a.antiga, "cw-10-agendado-ida");
  assertEquals(c("2030-01-10", "passagem", "98900000002").antiga, "cw-10-agendado-ida-98900000002");
  assertEquals(c("2030-01-10", "passagem", "5598900000001"), a);
});

Deno.test("Agendado: a reserva da chave antiga só vale para a mesma viagem e o mesmo tipo", () => {
  const r = { type: "passagem", trip: { trip_date: "2030-01-10", direction: "ida" } };
  assertEquals(mesmoPedido(r, "2030-01-10", "ida", "passagem"), true);
  assertEquals(mesmoPedido(r, "2030-01-11", "ida", "passagem"), false);
  assertEquals(mesmoPedido(r, "2030-01-10", "ida", "encomenda"), false);
  assertEquals(mesmoPedido(null, "2030-01-10", "ida", "passagem"), false);
});
