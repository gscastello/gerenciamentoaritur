import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert";
import { argsDeCriacao, cabecalhoDaProposta, camposDaProposta, argsDeMudanca, codigoParaTexto, type CriacaoSemPreco, type Mudancas, resumoEstruturado, valorSolicitado } from "./propostaPura.ts";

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

// --- resumo estruturado do cartão (#841 §5.5) ---
const NOMES = { periz: "Periz" };
const linhasDe = (t: string) => t.split("\n");
const semFormato = (t: string) => linhasDe(t).every((l) => /^[^:]{2,24}: \S/.test(l));
const ID = "0b8b204c-1111-4222-8333-444455556666";
const ORIG = { nome: "Ana", data: "2026-11-10", direcao: "volta", pontoId: "periz", bairro: "Centro", localExato: "Rua A", desembarque: null, quantidade: 1, pago: false, valorUnit: 50 };

Deno.test("resumo: criar tem Passageiro, Viagem, Quantidade e Valor da tabela, sem telefone", () => {
  const t = resumoEstruturado({ id: "1", tipo: "criar", data: "2026-11-12", sentido: "ida", tipo_reserva: "passagem", nome: "Ana", telefone: "98999991234", ponto: "periz", quantidade: 2, bairro: null, embarque: "Rua B", desembarque: null, pagamento: "pix", valor_dito: null, valor_unitario: 40, aviso: null }, NOMES);
  assertEquals(linhasDe(t).slice(0, 3), ["Passageiro: Ana", "Viagem: Ida 12/11", "Tipo: Passagem"]);
  assertStringIncludes(t, "Campo: Quantidade\nNovo: 2");
  assertStringIncludes(t, "Novo: R$ 40,00 cada (total R$ 80,00)");
  assertFalse(/9899999|1234/.test(t));
  assert(semFormato(t));
});

Deno.test("resumo: mudar traz Reserva e Atual/Novo por campo; telefone nunca aparece", () => {
  const t = resumoEstruturado({ id: "2", tipo: "mudar", reserva_id: ID, resumo_atual: "Volta 10/11 · Ana", nova_data: "2026-11-13", novo_sentido: "ida", novo_ponto: null, embarque: "Rua C", bairro: null, desembarque: null, quantidade: 3, nome: null, telefone: "98988887777", valor_dito: null, pagamento: "pix", pago: true, valor_unitario: 60 }, NOMES, ORIG);
  assertEquals(linhasDe(t).slice(0, 3), ["Passageiro: Ana", "Reserva: 0b8b204c", "Viagem: Volta 10/11"]);
  assertStringIncludes(t, "Campo: Data\nAtual: 10/11\nNovo: 13/11");
  assertStringIncludes(t, "Campo: Sentido\nAtual: Volta\nNovo: Ida");
  assertStringIncludes(t, "Campo: Embarque\nAtual: Rua A\nNovo: Rua C");
  assertStringIncludes(t, "Campo: Quantidade\nAtual: 1\nNovo: 3");
  assertStringIncludes(t, "Campo: Pagamento feito\nAtual: não pago\nNovo: pago");
  assertStringIncludes(t, "Campo: Valor da tabela\nAtual: R$ 50,00\nNovo: R$ 60,00");
  assertStringIncludes(t, "Campo: Telefone\nNovo: atualizado");
  assertFalse(/9898888|7777/.test(t));
  assert(semFormato(t));
});

Deno.test("resumo: seta no valor não vira Atual/Novo da primeira linha", () => {
  const t = resumoEstruturado({ id: "x", tipo: "costume", cliente_id: ID, cliente_nome: "Zé → Silva", sentido: "ida", ponto: null, bairro: null, embarque: null, desembarque: "Beco" }, NOMES);
  assertFalse(linhasDe(t)[0].includes("→"));
  assertStringIncludes(t, "Campo: Embarque de costume\nNovo: varia");
});

Deno.test("resumo: cancelar, rascunho, pendência, instruir e ensinar", () => {
  assertEquals(resumoEstruturado({ id: "3", tipo: "cancelar", reserva_id: ID, resumo_atual: "Volta 10/11 · Ana · Periz" }, NOMES, ORIG), "Passageiro: Ana\nReserva: 0b8b204c\nViagem: Volta 10/11");
  assertEquals(resumoEstruturado({ id: "4", tipo: "lancar_rascunho", rascunho_id: ID, resumo_atual: "Volta 12/11 · Ana · Periz" }), "Passageiro: Ana\nRascunho: 0b8b204c\nViagem: Volta 12/11");
  assertStringIncludes(resumoEstruturado({ id: "5", tipo: "resolver_pendencia", pendencia_id: ID, resumo_atual: "Agendado não lançou (Ana)" }), "Pendência: Agendado não lançou (Ana)");
  assertStringIncludes(resumoEstruturado({ id: "6", tipo: "instruir_cliente", cliente_id: ID, cliente_nome: "Ana", texto: "Sempre na Rua A" }), "Passageiro: Ana\nCampo: Instrução\nNovo: Sempre na Rua A");
  const e = resumoEstruturado({ id: "7", tipo: "ensinar", licao_tipo: "operacao", titulo: "Horário", conteudo: "Sai às 6h" });
  assertStringIncludes(e, "Campo: Ensino\nNovo: Horário - Sai às 6h");
  assertStringIncludes(resumoEstruturado({ id: "8", tipo: "ensinar_lugar", cidade: "sao_luis", nome: "Condomínio X", bairro: "Turu" }), "Novo: bairro Turu (São Luís)");
});

import { descreverAcao } from "./assistentePuro.ts";
Deno.test("#841: retomar_operacao tem cartão sem cabeçalho próprio e descrição", () => {
  const a = { tipo: "retomar_operacao" as const, id: "x", origem_id: "o", tipo_original: "cancelar", resumo: "Retomada: da proposta o\nReserva: abc", args: {}, reserva_id: "r", alvo_id: null, preco_oficial: null, valor_solicitado: null };
  assertEquals(cabecalhoDaProposta(a), []);
  assertEquals(camposDaProposta(a), []);
  assertEquals(descreverAcao(a), "Refazer proposta que não terminou (cancelar): Reserva: abc");
});
