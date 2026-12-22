import { assertEquals } from "jsr:@std/assert";
import { BOTOES_DO_RESUMO, botoesValem, corpoDeBotoes } from "./botoesPuro.ts";

Deno.test("botoesValem: desligado por padrão e só para a lista de teste (#823)", () => {
  assertEquals(botoesValem(null, "5598991234567"), false);
  assertEquals(botoesValem({ ativo: false, numeros: ["5598991234567"] }, "5598991234567"), false);
  assertEquals(botoesValem({ ativo: true }, "5598991234567"), false);
  assertEquals(botoesValem({ ativo: true, numeros: ["5598991234567"] }, "5598991234567"), true);
  assertEquals(botoesValem({ ativo: true, numeros: ["559891234567"] }, "5598991234567"), true); // sem o nono dígito
  assertEquals(botoesValem({ ativo: true, numeros: ["5598991234567"] }, "5598980000000"), false);
});

Deno.test("corpoDeBotoes: input_select com até 3 itens e títulos de até 20 caracteres (#823)", () => {
  const c = corpoDeBotoes("Resumo");
  assertEquals(c.content_type, "input_select");
  assertEquals(c.content_attributes.items.length, 2);
  for (const b of BOTOES_DO_RESUMO) assertEquals(b.title.length <= 20, true);
  assertEquals(corpoDeBotoes("x", [1, 2, 3, 4].map((n) => ({ title: `b${n}`, value: `${n}` }))).content_attributes.items.length, 3);
});
