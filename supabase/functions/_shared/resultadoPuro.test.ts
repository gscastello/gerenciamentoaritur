import { assertEquals } from "jsr:@std/assert";
import { codigoDaRecusa, recusaDaRpc } from "./resultadoPuro.ts";

Deno.test("RPC aceita não tem recusa; recusada ou vazia devolve mensagem", () => {
  assertEquals(recusaDaRpc({ success: true }, "padrão"), null);
  assertEquals(recusaDaRpc({ success: false, message: "Já cancelada" }, "padrão"), "Já cancelada");
  assertEquals(recusaDaRpc({ success: false }, "padrão"), "padrão");
  assertEquals(recusaDaRpc(null, "padrão"), "padrão");
  assertEquals(recusaDaRpc(undefined, "padrão"), "padrão");
});

Deno.test("codigoDaRecusa devolve o code ou null", () => {
  assertEquals(codigoDaRecusa({ success: false, code: "BOT_NAO_PODE_AGIR" }), "BOT_NAO_PODE_AGIR");
  assertEquals(codigoDaRecusa({ success: true }), null);
  assertEquals(codigoDaRecusa({ code: 5 }), null);
  assertEquals(codigoDaRecusa(null), null);
});
