import { assertEquals } from "jsr:@std/assert@1";
import { chaveDoPedido, lerCabecalho, textoDoPedido } from "./pedidoPuro.ts";

const legado = async (rapido: string, pedido: string, rep: number) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rapido + pedido + (rep ? `|rep${rep}` : ""))))]
    .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);

Deno.test("pedido: a chave é a de sempre (respostas guardadas continuam valendo)", async () => {
  for (const rep of [0, 3]) assertEquals(await chaveDoPedido("haiku", '{"x":1}', rep), await legado("haiku", '{"x":1}', rep));
});

Deno.test("pedido: o cabeçalho diz o modelo e a repetição; pedido antigo vem sem modelo", () => {
  const t = textoDoPedido({ idFixo: "abc123", modelo: "haiku", rep: 2, porTurno: "cliente X", mensagens: "[]" });
  assertEquals(lerCabecalho(t), { modelo: "haiku", rep: 2, instrucoes: "instrucoes-abc123.txt" });
  assertEquals(lerCabecalho("INSTRUCOES FIXAS: instrucoes-abc123.txt (ler uma vez)\n\n=== DESTA"), { modelo: null, rep: 0, instrucoes: "instrucoes-abc123.txt" });
});
