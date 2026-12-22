import { assertEquals } from "jsr:@std/assert";
import { desfechoDaFalha, entradaDaFila, esperaDoBackoffMs, MAX_TENTATIVAS } from "./filaPura.ts";

Deno.test("só message_created com id válido entra na fila", () => {
  assertEquals(entradaDaFila({ event: "message_created", id: 7 }), { chatwootMessageId: 7, evento: "message_created" });
  assertEquals(entradaDaFila({ event: "message_updated", id: 7 }), null);
  assertEquals(entradaDaFila({ event: "message_created" }), null);
  assertEquals(entradaDaFila({ event: "message_created", id: 0 }), null);
  assertEquals(entradaDaFila(null), null);
});

Deno.test("backoff cresce e tem teto", () => {
  assertEquals(esperaDoBackoffMs(1), 30_000);
  assertEquals(esperaDoBackoffMs(2), 120_000);
  assertEquals(esperaDoBackoffMs(3), 480_000);
  assertEquals(esperaDoBackoffMs(20), 3_600_000);
});

Deno.test("falha: repete até o limite e depois desiste", () => {
  const t0 = Date.UTC(2026, 11, 22);
  assertEquals(desfechoDaFalha(1, t0), { status: "pendente", proximaEm: new Date(t0 + 30_000).toISOString() });
  assertEquals(desfechoDaFalha(MAX_TENTATIVAS, t0), { status: "falhou", proximaEm: null });
});
