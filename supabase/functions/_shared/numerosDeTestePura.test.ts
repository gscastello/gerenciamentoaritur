import { assertEquals } from "jsr:@std/assert@1";
import { ehNumeroDeTeste, passouDoTetoDoDia } from "./numerosDeTestePura.ts";
import { botoesValem } from "./botoesPuro.ts";

const lista = { numeros: ["5598000000000"] };

Deno.test("ehNumeroDeTeste: número da lista vale, com máscara e com ou sem o nono dígito (#825)", () => {
  assertEquals(ehNumeroDeTeste(lista, "5598000000000"), true);
  assertEquals(ehNumeroDeTeste(lista, "+55 (98) 00000-0000"), true);
  assertEquals(ehNumeroDeTeste({ numeros: ["5598988880000"] }, "559888880000"), true); // lista com o nono, chega sem
  assertEquals(ehNumeroDeTeste({ numeros: ["559888880000"] }, "5598988880000"), true); // lista sem o nono, chega com
});

Deno.test("ehNumeroDeTeste: fora da lista, lista ausente, vazia ou malformada = ninguém (#825)", () => {
  assertEquals(ehNumeroDeTeste(lista, "5598111111111"), false);
  assertEquals(ehNumeroDeTeste(null, "5598000000000"), false);
  assertEquals(ehNumeroDeTeste(undefined, "5598000000000"), false);
  assertEquals(ehNumeroDeTeste({ numeros: [] }, "5598000000000"), false);
  assertEquals(ehNumeroDeTeste({ numeros: "5598000000000" }, "5598000000000"), false);
  assertEquals(ehNumeroDeTeste(lista, null), false);
});

Deno.test("passouDoTetoDoDia: soma o dia e compara com o teto (#825)", () => {
  assertEquals(passouDoTetoDoDia([0.4, 0.5], 1), false);
  assertEquals(passouDoTetoDoDia([0.5, "0.5"], 1), true);
  assertEquals(passouDoTetoDoDia([], 1), false);
  assertEquals(passouDoTetoDoDia([0.9, null], undefined), false); // sem teto: padrão US$ 1
  assertEquals(passouDoTetoDoDia([1.2], "abc"), true);
});

Deno.test("botoesValem: número de teste da equipe recebe os botões, salvo flag desligada; os outros seguem iguais (#825)", () => {
  assertEquals(botoesValem(undefined, "5598000000000", true), true);
  assertEquals(botoesValem({ ativo: false }, "5598000000000", true), false);
  assertEquals(botoesValem(undefined, "5598000000000"), false);
  assertEquals(botoesValem({ ativo: true, numeros: [] }, "5598000000000"), false);
});
