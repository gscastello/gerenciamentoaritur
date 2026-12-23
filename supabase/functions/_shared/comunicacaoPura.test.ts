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
Deno.test("confirmação padrão do gravado não diverge de si mesma", () => {
  const t = confirmacaoDoGravado([g2]);
  assertEquals(t, "Reserva confirmada para 25/12, na ida, 2 passagens, R$ 160,00.");
  assertEquals(divergenciasDeCampo(t, [g2]), []);
  assertEquals(confirmacaoDoGravado([{ acao: "criar", trip_date: "2026-12-25", direction: "ida", valor_total: null }]), "Reserva confirmada para 25/12, na ida, valor a confirmar.");
});
