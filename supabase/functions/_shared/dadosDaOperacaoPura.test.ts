import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { validarCriacao } from "./assistentePuro.ts";
import { avaliarRetomadaDeOperacao, dadosDaCriacao, entradaDeCriacao, resumoDaRetomadaDeOperacao } from "./dadosDaOperacaoPura.ts";

const args = {
  p_trip_date: "2099-06-10", p_direction: "ida", p_customer_name: "Teste Sintetico", p_customer_phone: "98900005201", p_type: "passagem",
  p_route_point_code: "busca", p_quantity: 2, p_unit_price: 50, p_payment_method: "pix", p_pickup_neighborhood: "Bairro Teste",
  p_pickup_detail: "Rua Teste 1", p_street: null, p_dropoff_location: null, p_extra_data: { origem: "agente" },
};
const ctx = { hoje: "2099-01-01", pontos: { ida: ["busca", "periz"], volta: ["pirapemas"] } };

Deno.test("dados guardam o pedido completo, sem nulos nem campos fora da lista", () => {
  const d = dadosDaCriacao(args);
  assertEquals(d.nome, "Teste Sintetico");
  assertEquals(d.telefone, "98900005201");
  assertEquals(d.valor_unitario_oficial, 50);
  assert(!("rua" in d) && !("p_extra_data" in d));
});

Deno.test("dados voltam como entrada válida de validarCriacao, sem valor dito", () => {
  const e = entradaDeCriacao(dadosDaCriacao(args));
  assert(!("valor_dito" in e));
  const v = validarCriacao(e, ctx);
  assert(v.ok);
  if (v.ok) {
    assertEquals(v.acao.telefone, "98900005201");
    assertEquals(v.acao.quantidade, 2);
    assertEquals(v.acao.valor_dito, null);
  }
});

Deno.test("retomada de data que já passou é recusada pelo validarCriacao", () => {
  const v = validarCriacao(entradaDeCriacao(dadosDaCriacao(args)), { ...ctx, hoje: "2100-01-01" });
  assert(!v.ok);
});

const ok = { ok: true as const, operacao_id: "o", chave: "k", estado: "falhou", reservation_id: null, dados: { nome: "x" } };
Deno.test("avaliar: caminho feliz, aviso da metade, e cada recusa", () => {
  const base = { reservaAtiva: false, jaRetomada: false };
  assertEquals(avaliarRetomadaDeOperacao({ ...base, leitura: ok }).ok, true);
  const meia = avaliarRetomadaDeOperacao({ ...base, leitura: { ...ok, estado: "parcialmente_concluida" } });
  assert(meia.ok && meia.aviso);
  const sem = avaliarRetomadaDeOperacao({ ...base, leitura: { ...ok, dados: null } });
  assert(!sem.ok && /pendência para a equipe/.test(sem.erro));
  assert(!avaliarRetomadaDeOperacao({ ...base, reservaAtiva: true, leitura: ok }).ok);
  assert(!avaliarRetomadaDeOperacao({ ...base, jaRetomada: true, leitura: ok }).ok);
  assert(!avaliarRetomadaDeOperacao({ ...base, leitura: { ok: false, motivo: "ESTADO", estado: "concluida" } }).ok);
  assert(!avaliarRetomadaDeOperacao({ ...base, leitura: { ok: false, motivo: "PAPEL" } }).ok);
  assert(!avaliarRetomadaDeOperacao({ ...base, leitura: null }).ok);
});

Deno.test("resumo da retomada usa só o início do id", () => {
  const r = resumoDaRetomadaDeOperacao("12345678-aaaa", "Aviso x", "Reserva: y");
  assertEquals(r.split("\n"), ["Retomada: da operação do atendente 12345678 que não terminou", "Aviso: Aviso x", "Reserva: y"]);
});
