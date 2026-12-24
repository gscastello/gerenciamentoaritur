// #841 (ids 5daf7ee2, 8b2d4183): duas datas no mesmo pedido, só uma lançada. A conferência (datasSemPedido) só avisa
// do dia que falta se datasEscritas achar os dois dias.
import { assertEquals } from "jsr:@std/assert";
import { datasEscritas, datasSemPedido } from "./pedidoDoCliente.ts";

const sexta = (texto: string) => datasEscritas([{ texto, em: "2026-12-18T13:00:00Z" }]);

Deno.test("#841: datas em lista e com o mês por extenso", () => {
  assertEquals(sexta("quero ida dia 23 e volta dia 27"), ["2026-12-23", "2026-12-27"]);
  assertEquals(sexta("ida 23/12 e volta 27/12"), ["2026-12-23", "2026-12-27"]);
  assertEquals(sexta("ida dia 23 e volta 27"), ["2026-12-23", "2026-12-27"]);
  assertEquals(sexta("dia 23 e 27"), ["2026-12-23", "2026-12-27"]);
  assertEquals(sexta("dias 23, 27 e 30"), ["2026-12-23", "2026-12-27", "2026-12-30"]);
  assertEquals(sexta("ida 23 volta 27 de dezembro"), ["2026-12-23", "2026-12-27"]);
  assertEquals(sexta("pode ser 23 de dezembro"), ["2026-12-23"]);
  assertEquals(sexta("volta 3 de janeiro"), ["2027-01-03"]);
  assertEquals(sexta("dia 5 e 7 de janeiro"), ["2027-01-05", "2027-01-07"]);
});

Deno.test("#841: o que não é dia continua fora", () => {
  assertEquals(sexta("dia 23 e 2 pessoas"), ["2026-12-23"]);
  assertEquals(sexta("dia 23 as 5 da manhã"), ["2026-12-23"]);
  assertEquals(sexta("dia 23 e 5 horas"), ["2026-12-23"]);
  assertEquals(sexta("dia 20 de manhã"), ["2026-12-20"]); // "dia N" vale como antes
  assertEquals(sexta("ida 2 pessoas"), []); // sem "dia" nem mês, número solto não é dia
  assertEquals(sexta("ida 23 volta 27"), []); // sem mês: não arrisca
});

Deno.test("#841: o dia de fora vira aviso (datasSemPedido)", () => {
  assertEquals(datasSemPedido(sexta("dia 23 e 27"), ["2026-12-23"], [], "2026-12-18"), ["2026-12-27"]);
  assertEquals(datasSemPedido(sexta("ida dia 23 e volta 27"), ["2026-12-23", "2026-12-27"], [], "2026-12-18"), []);
});

Deno.test("#841 rodada 1b: número depois da barra e rua com nome de mês não são outra data", () => {
  assertEquals(sexta("ida dia 26/12 à tarde e a volta domingo à tarde"), ["2026-12-20", "2026-12-26"]);
  assertEquals(sexta("ida 26/12/2026 e volta dia 28"), ["2026-12-26", "2026-12-28"]);
  assertEquals(sexta("moro na rua 1º de Maio"), []);
  assertEquals(sexta("av. 7 de setembro, rua nº 1 de maio"), []);
  assertEquals(sexta("pode ser 1 de maio"), ["2027-05-01"]);
});
