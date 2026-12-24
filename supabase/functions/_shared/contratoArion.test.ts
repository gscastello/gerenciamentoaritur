import { assertEquals, assertThrows } from "jsr:@std/assert";
import { estadoPadrao } from "./contratoArion.ts";
import { ESTADOS as ESTADOS_DA_OPERACAO } from "./operacaoPura.ts";
import { ESTADOS_DA_TAREFA } from "./tarefaPura.ts";

// database/193: check (estado in (...)) de assistente_propostas
const ESTADOS_DA_PROPOSTA = ["aguardando", "concluida", "falhou", "recusada", "expirada", "substituida"];

Deno.test("todo estado de proposta, operação e tarefa do banco tem estado padrão", () => {
  for (const e of ESTADOS_DA_PROPOSTA) estadoPadrao("proposta", e);
  for (const e of ESTADOS_DA_OPERACAO) estadoPadrao("operacao", e);
  for (const e of ESTADOS_DA_TAREFA) estadoPadrao("tarefa", e);
});

Deno.test("mapa do plano", () => {
  assertEquals(estadoPadrao("proposta", "aguardando"), "awaiting_confirmation");
  assertEquals(estadoPadrao("proposta", "recusada"), "cancelled");
  assertEquals(estadoPadrao("proposta", "substituida"), "cancelled");
  assertEquals(estadoPadrao("proposta", "expirada"), "expired");
  assertEquals(estadoPadrao("operacao", "parcialmente_concluida"), "partially_completed");
  assertEquals(estadoPadrao("operacao", "interrompida"), "requires_human");
  assertEquals(estadoPadrao("tarefa", "aguardando_humano"), "requires_human");
});

Deno.test("valor desconhecido lança", () => {
  assertThrows(() => estadoPadrao("proposta", "inventado"));
  assertThrows(() => estadoPadrao("operacao", "aguardando"));
  assertThrows(() => estadoPadrao("tarefa", "expirada"));
});
