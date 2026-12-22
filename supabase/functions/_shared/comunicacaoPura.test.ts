import { assertEquals } from "jsr:@std/assert";
import { confereComResultado } from "./comunicacaoPura.ts";

const criada = { acao: "criar" as const, trip_date: "2026-12-25", direction: "ida", valor: 80 };

Deno.test("texto afirma criação sem gravação", () => {
  assertEquals(confereComResultado("Pronto, sua reserva está confirmada!", []).divergencias, ["afirma_criada_sem_gravacao"]);
});
Deno.test("texto coerente não diverge", () => {
  const r = confereComResultado("Reserva confirmada para 25/12, na ida, R$ 80,00.", [criada]);
  assertEquals(r, { ok: true, divergencias: [] });
});
Deno.test("data e valor diferentes do gravado", () => {
  const r = confereComResultado("Reserva confirmada para 26/12, R$ 90,00.", [criada]);
  assertEquals(r.divergencias, ["data_diferente_do_gravado", "valor_diferente_do_gravado"]);
});
Deno.test("sentido diferente do gravado", () => {
  assertEquals(confereComResultado("Reserva confirmada na volta.", [criada]).divergencias, ["sentido_diferente_do_gravado"]);
});
Deno.test("cancelamento: com e sem gravação", () => {
  assertEquals(confereComResultado("Cancelei sua passagem.", [{ acao: "cancelar", trip_date: "2026-12-25", direction: "ida" }]).ok, true);
  assertEquals(confereComResultado("Cancelei sua passagem.", [criada]).divergencias, ["afirma_cancelada_sem_gravacao"]);
});
Deno.test("alteração parcial: criou uma e alterou outra, texto só fala da alterada", () => {
  const g = [criada, { acao: "alterar" as const, trip_date: "2026-12-27", direction: "volta" }];
  assertEquals(confereComResultado("Passagem remarcada para 27/12, na volta.", g).ok, true);
  assertEquals(confereComResultado("Passagem remarcada para 27/12.", [criada]).divergencias, ["afirma_alterada_sem_gravacao", "data_diferente_do_gravado"]);
});
