import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { argsDeCriacao, argsDeMudanca, codigoParaTexto, type CriacaoSemPreco, type Mudancas, valorSolicitado } from "./propostaPura.ts";

const base: CriacaoSemPreco = {
  tipo: "criar", data: "2026-12-30", sentido: "ida", tipo_reserva: "passagem", nome: "Fulano", telefone: "98999990000",
  ponto: "periz", quantidade: 2, bairro: null, embarque: "Rua A", desembarque: null, pagamento: "pix", valor_dito: 50,
};
const atual = { id: "r1", data: "2026-12-30", direcao: "ida" as const, pontoId: "periz", tipo: "passagem" };
const mud = (p: Partial<Mudancas>): Mudancas => ({
  nova_data: null, novo_sentido: null, novo_ponto: null, embarque: null, bairro: null, desembarque: null, quantidade: null,
  nome: null, telefone: null, valor_dito: null, pagamento: null, pago: null, ...p,
});

Deno.test("criação: valor_dito nunca vence a tabela", () => {
  const a = argsDeCriacao(base, 30, "k", null);
  assertEquals(a.p_unit_price, 30);
  assertEquals(valorSolicitado(base.valor_dito, 30), 50);
  assertEquals(valorSolicitado(30, 30), null);
});
Deno.test("criação: sem preço na tabela = null + a_confirmar, nunca 0", () => {
  const a = argsDeCriacao(base, null, "k", null);
  assertEquals(a.p_unit_price, null);
  assertEquals((a.p_extra_data as { a_confirmar: string[] }).a_confirmar, ["valor"]);
  assertEquals(argsDeCriacao(base, 0, "k", null).p_unit_price, null);
});
Deno.test("criação: encomenda nunca tem valor; chave e área seguem", () => {
  const e = argsDeCriacao({ ...base, tipo_reserva: "encomenda", ponto: null, desembarque: "Centro" }, 30, "chave", "area1");
  assertEquals(e.p_unit_price, null);
  assert(!("a_confirmar" in (e.p_extra_data as object)));
  assertEquals(e.p_whatsapp_source_message_id, "chave");
  assertEquals(e.p_dropoff_area, "area1");
});
Deno.test("criação: endereço a confirmar marca a_confirmar", () => {
  const a = argsDeCriacao({ ...base, embarque: "a confirmar" }, 30, "k", null);
  assertEquals((a.p_extra_data as { a_confirmar: string[] }).a_confirmar, ["endereco"]);
});
Deno.test("mudança só com dia gera só move", () => {
  const r = argsDeMudanca(mud({ nova_data: "2026-12-31" }), atual, null);
  assertEquals(r.edit, null);
  assertEquals(r.move?.p_new_trip_date, "2026-12-31");
  assertEquals(r.move?.p_new_route_point_code, "periz");
});
Deno.test("mudança: valor_dito não vira unit_price e fica como solicitado", () => {
  const r = argsDeMudanca(mud({ valor_dito: 10, embarque: "Rua B" }), atual, 30);
  assertEquals((r.edit?.p_details as Record<string, unknown>).unit_price, 30);
  assertEquals(r.valorSolicitado, 10);
  const sem = argsDeMudanca(mud({ valor_dito: 10, embarque: "Rua B" }), atual, null);
  assert(!("unit_price" in (sem.edit?.p_details as Record<string, unknown>)));
});
Deno.test("mudança só de valor: sem edição, valor solicitado guardado", () => {
  const r = argsDeMudanca(mud({ valor_dito: 10 }), atual, null);
  assertEquals([r.move, r.edit, r.valorSolicitado], [null, null, 10]);
});
Deno.test("mudança de encomenda não recebe valor", () => {
  const r = argsDeMudanca(mud({ valor_dito: 10, embarque: "x" }), { ...atual, tipo: "encomenda" }, 30);
  assert(!("unit_price" in (r.edit?.p_details as Record<string, unknown>)));
  assertEquals(r.valorSolicitado, null);
});
Deno.test("codigoParaTexto", () => {
  assertStringIncludes(codigoParaTexto("EXPIRADA"), "expirou");
  assertStringIncludes(codigoParaTexto("desconhecido"), "Nenhum dado");
});
