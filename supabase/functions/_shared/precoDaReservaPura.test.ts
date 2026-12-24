import { assertEquals } from "jsr:@std/assert";
import { precoParaGravar } from "./precoDaReservaPura.ts";

Deno.test("passagem sem preço: nulo + a_confirmar, nunca 0", () => {
  assertEquals(precoParaGravar(undefined, "passagem", { origem: "x" }), { p_unit_price: null, p_extra_data: { origem: "x", a_confirmar: ["valor"] } });
  assertEquals(precoParaGravar(null, undefined, undefined), { p_unit_price: null, p_extra_data: { a_confirmar: ["valor"] } });
  assertEquals(precoParaGravar(null, "passagem", { a_confirmar: ["valor"] }).p_extra_data, { a_confirmar: ["valor"] });
});
Deno.test("preço dito (inclusive 0 de propósito) e encomenda seguem como eram", () => {
  assertEquals(precoParaGravar(80, "passagem", undefined), { p_unit_price: 80, p_extra_data: {} });
  assertEquals(precoParaGravar(0, "passagem", {}).p_unit_price, 0);
  assertEquals(precoParaGravar(null, "encomenda", {}), { p_unit_price: 0, p_extra_data: {} });
});
