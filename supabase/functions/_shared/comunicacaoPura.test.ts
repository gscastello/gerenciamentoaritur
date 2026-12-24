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

Deno.test("quantidade: confere dígito e extenso; sem número não diverge", () => {
  const g = [{ acao: "criar" as const, trip_date: "2026-12-25", direction: "ida", quantidade: 2 }];
  assertEquals(confereComResultado("Reserva confirmada: 2 passagens, 25/12.", g).ok, true);
  assertEquals(confereComResultado("Reserva confirmada: duas passagens.", g).ok, true);
  assertEquals(confereComResultado("Reserva confirmada: 3 passagens.", g).divergencias, ["quantidade_diferente_do_gravado"]);
  assertEquals(confereComResultado("Reserva confirmada: uma passagem.", g).divergencias, ["quantidade_diferente_do_gravado"]);
  assertEquals(confereComResultado("Reserva confirmada, tudo certo.", g).ok, true);
});
Deno.test("valor: total ou unitário gravado, formatos pt-BR", () => {
  const g = [{ acao: "criar" as const, valor_unitario: 25, valor_total: 50 }];
  assertEquals(confereComResultado("Reserva confirmada, R$ 50,00 no total (R$25 cada).", g).ok, true);
  assertEquals(confereComResultado("Reserva confirmada, R$ 1.250,50.", [{ acao: "criar" as const, valor_total: 1250.5 }]).ok, true);
  assertEquals(confereComResultado("Reserva confirmada, R$ 60,00.", g).divergencias, ["valor_diferente_do_gravado"]);
  assertEquals(confereComResultado("Reserva confirmada, sem valor aqui.", g).ok, true);
});
Deno.test("valor nulo (a confirmar) + texto citando valor = divergência", () => {
  const g = [{ acao: "criar" as const, valor_unitario: null, valor_total: null }];
  assertEquals(confereComResultado("Reserva confirmada, R$ 50,00.", g).divergencias, ["valor_diferente_do_gravado"]);
  assertEquals(confereComResultado("Reserva confirmada, o valor um atendente confirma.", g).ok, true);
});

import { confirmacaoDoGravado, divergenciasDeCampo } from "./comunicacaoPura.ts";
const g2 = { acao: "criar" as const, trip_date: "2026-12-25", direction: "ida", quantidade: 2, valor_unitario: 80, valor_total: 160 };
Deno.test("campo diferente do gravado barra: data, sentido, quantidade e valor", () => {
  assertEquals(divergenciasDeCampo("Reserva confirmada para 26/12, na ida, 2 passagens, R$ 160,00.", [g2]), ["data_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo("Reserva confirmada para 25/12, na volta.", [g2]), ["sentido_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo("Reservei 3 passagens para 25/12.", [g2]), ["quantidade_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo("Reserva para 25/12, R$ 90,00.", [g2]), ["valor_diferente_do_gravado"]);
});
Deno.test("sem falso positivo: vagas restantes e data alternativa", () => {
  assertEquals(divergenciasDeCampo("Reservado 25/12, 2 passagens. Restam 5 vagas. A próxima viagem é 27/12.", [g2]), []);
  assertEquals(divergenciasDeCampo("Reserva confirmada para 25/12, na ida, 2 passagens, R$ 160,00 (R$ 80,00 cada).", [g2]), []);
});
Deno.test("'e outra na BR' (a outra passagem) não esconde data trocada; 'outra data' continua alternativa", () => {
  const t = "Reservado! Segunda, 25/12, Ida, 2 passagens: uma te buscamos em casa, e outra na BR, a partir das 5h30.";
  assertEquals(divergenciasDeCampo(t, [g2]), []);
  assertEquals(divergenciasDeCampo(t, [{ ...g2, trip_date: "2026-01-02" }]), ["data_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo("Reservado 25/12, 2 passagens. Se preferir outra data, tem 27/12.", [g2]), []);
});
Deno.test("confirmação padrão do gravado não diverge de si mesma", () => {
  const t = confirmacaoDoGravado([g2]);
  assertEquals(t, "Reserva confirmada para 25/12, na ida, 2 passagens, R$ 160,00.");
  assertEquals(divergenciasDeCampo(t, [g2]), []);
  assertEquals(confirmacaoDoGravado([{ acao: "criar", trip_date: "2026-12-25", direction: "ida", valor_total: null }]), "Reserva confirmada para 25/12, na ida, valor a confirmar.");
});

// Casos do corpus real (#841) reescritos sem dado de passageiro.
const ida20 = { acao: "criar" as const, trip_date: "2026-11-20", direction: "ida", quantidade: 1, valor_unitario: 80, valor_total: 80 };
const volta22 = { acao: "criar" as const, trip_date: "2026-11-22", direction: "volta", quantidade: 1, valor_unitario: 80, valor_total: 80 };
Deno.test("586ee4c3: pergunta sobre outro trecho (data e sentido) não diverge", () => {
  assertEquals(divergenciasDeCampo("Só para não errar: no dia 22/11 é a volta, saindo de A para B, certo?", [ida20]), []);
  assertEquals(divergenciasDeCampo("Reservado! Ida de *sexta 20/11*, de A até B. A volta do dia *22/11* é de B para A? Se for, me diz de onde sai.", [ida20]), []);
  assertEquals(divergenciasDeCampo("Reservado! Ida de sexta 20/11. E a volta, *domingo 22/11*: sai de B e desce em A, 1 passagem. Posso confirmar?", [ida20]), []);
  // mas afirmar como gravada uma data que não existe continua barrado
  assertEquals(divergenciasDeCampo("Reservado! Ida de sexta 21/11.", [ida20]), ["data_diferente_do_gravado"]);
});
Deno.test("#841: 'Reservado!' solto antes da volta gravada ancora a data; a proposta seguinte continua livre", () => {
  const t = "Reservado! Volta de 27/12, saindo de A até B, 1 passagem. E a ida de 25/12, de B até A, 1 passagem: posso confirmar também?";
  const v = { acao: "criar" as const, trip_date: "2026-12-27", direction: "volta", quantidade: 1, valor_unitario: 60, valor_total: 60 };
  assertEquals(divergenciasDeCampo(t, [v]), []);
  assertEquals(divergenciasDeCampo(t, [{ ...v, trip_date: "2026-01-02" }]), ["data_diferente_do_gravado"]);
});
Deno.test("586ee4c3: data do trecho já gravado antes (contexto) não diverge", () => {
  const t = "Pronto, reservadas! Ida *sexta 20/11*, e volta *domingo 22/11*, 1 passagem cada.";
  assertEquals(divergenciasDeCampo(t, [volta22]), ["data_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo(t, [volta22], [ida20]), []);
});
Deno.test("c4155261: gravou a ida e propõe a volta com pergunta", () => {
  const t = "Reservado! Quarta, *02/12*, ida, 1 passagem. Pra volta de quinta, *03/12*, de B, 1 passagem: posso reservar?";
  assertEquals(divergenciasDeCampo(t, [{ ...ida20, trip_date: "2026-12-02" }]), []);
  assertEquals(divergenciasDeCampo(t, [{ ...ida20, trip_date: "2026-12-04" }]), ["data_diferente_do_gravado"]);
});
Deno.test("d8a7fc17: 'as 3 passagens' = soma de 3 reservas de 1; acerto 71edceba mantido", () => {
  const tres = [1, 2, 3].map(() => ({ acao: "criar" as const, trip_date: "2026-11-29", direction: "volta", quantidade: 1 }));
  assertEquals(divergenciasDeCampo("Reservado! As três passagens de *domingo 29/11*, Volta. Onde descem?", tres), []);
  assertEquals(divergenciasDeCampo("Reservado! As 3 passagens estão feitas para domingo 29/11, volta.", tres), []);
  assertEquals(divergenciasDeCampo("Reservado! As 4 passagens estão feitas para domingo 29/11, volta.", tres), ["quantidade_diferente_do_gravado"]);
  assertEquals(divergenciasDeCampo("Reservado! Sua ida de 08/12 está confirmada, 1 passagem.", [{ acao: "criar", trip_date: "2026-12-08", direction: "ida", quantidade: 3 }]), ["quantidade_diferente_do_gravado"]);
});
Deno.test("ccdd32ec: 'por volta das 6h' não é sentido Volta", () => {
  const g = [{ acao: "criar" as const, trip_date: "2026-12-05", direction: "ida" }];
  assertEquals(divergenciasDeCampo("Beleza! Pode esperar aí, a van passa por volta das 6h.", g), []);
  assertEquals(divergenciasDeCampo("Beleza! Sua volta está reservada, a van passa por volta das 6h.", g), ["sentido_diferente_do_gravado"]);
});
Deno.test("afirma_*: negação não conta", () => {
  assertEquals(confereComResultado("Ainda não reservei, preciso do nome.", []).divergencias, []);
  assertEquals(confereComResultado("Não cancelei sua passagem, ela segue de pé.", []).divergencias, []);
  assertEquals(confereComResultado("Cancelei sua passagem.", []).divergencias, ["afirma_cancelada_sem_gravacao"]);
});

import { contextoDoPedido } from "./comunicacaoPura.ts";
Deno.test("#841: contexto vindo do pedido salvo (turno anterior) evita falso positivo de data", () => {
  const t = "Pronto, reservadas! Ida *sexta 20/11*, e volta *domingo 22/11*, 1 passagem cada.";
  const ctx = contextoDoPedido([{ acao: "criar", campos: { trip_date: "2026-11-20", direction: "ida" } }]);
  assertEquals(ctx, [{ acao: "criar", trip_date: "2026-11-20", direction: "ida" }]);
  assertEquals(divergenciasDeCampo(t, [volta22], ctx), []);
  assertEquals(divergenciasDeCampo(t, [volta22], []), ["data_diferente_do_gravado"]);
});
