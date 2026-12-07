import { assertEquals } from "jsr:@std/assert";
import { somaNaReservaDeOutro } from "./somaPura.ts";

// Issue #603 (dados fictícios)
const agora = new Date("2026-12-07T15:00:00Z");
const f = (quem: "cliente" | "equipe", texto: string) => ({ quem, texto, em: "2026-12-07T11:00:00.000Z" });
const card = f("cliente", "Maria [contato compartilhado: Maria — 5598900000000]");
const pedido = f("equipe", "Adicionar só mais uma passagem na mesma reserva dela certo");

Deno.test("contato de quem marcou + 'mais uma na reserva dela' soma 1", () => {
  assertEquals(somaNaReservaDeOutro([card, pedido, f("cliente", "Sim!")], agora), {
    telefone: "5598900000000",
    somar: 1,
    contatoEm: card.em,
  });
});

Deno.test("sem contato, sem o pedido, com dois contatos ou com 'não': nada", () => {
  assertEquals(somaNaReservaDeOutro([pedido], agora), null);
  assertEquals(somaNaReservaDeOutro([card, f("cliente", "marca pra ela")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, f("cliente", "[contato compartilhado: 5598911111111]"), pedido], agora), null);
  assertEquals(somaNaReservaDeOutro([card, f("equipe", "não dá pra pôr mais uma passagem na reserva dela")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, pedido], new Date("2026-12-20T00:00:00Z")), null);
});
