import { assertEquals } from "jsr:@std/assert";
import { recusaDaRpc } from "./resultadoPuro.ts";

Deno.test("RPC aceita não tem recusa; recusada ou vazia devolve mensagem", () => {
  assertEquals(recusaDaRpc({ success: true }, "padrão"), null);
  assertEquals(recusaDaRpc({ success: false, message: "Já cancelada" }, "padrão"), "Já cancelada");
  assertEquals(recusaDaRpc({ success: false }, "padrão"), "padrão");
  assertEquals(recusaDaRpc(null, "padrão"), "padrão");
  assertEquals(recusaDaRpc(undefined, "padrão"), "padrão");
});
