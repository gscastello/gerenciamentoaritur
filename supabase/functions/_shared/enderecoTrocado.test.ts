import { assertEquals } from "jsr:@std/assert";
import { enderecoTrocado } from "./confirmacaoAoCliente.ts";

Deno.test("completar o endereço não é troca; outro endereço é", () => {
  const antes = { bairro: "São Raimundo", embarque: "Rua 18" };
  assertEquals(enderecoTrocado(antes, { embarque: "Rua 18, Quadra 64, Casa 13" }), false);
  assertEquals(enderecoTrocado({ embarque: "A confirmar" }, { embarque: "Rua Nova, 10" }), false);
  assertEquals(enderecoTrocado(antes, { embarque: "Rua 7, casa 2" }), true);
  assertEquals(enderecoTrocado(antes, { bairro: "Cohab" }), true);
  // #564: correção só no desembarque não traz bairro nem embarque
  assertEquals(enderecoTrocado(antes, {}), false);
});
