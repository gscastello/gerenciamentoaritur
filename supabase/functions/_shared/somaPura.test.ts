import { assertEquals } from "jsr:@std/assert";
import { mensagemDeSoma } from "./confirmacaoAoCliente.ts";
import { somaNaReservaDeOutro } from "./somaPura.ts";

// Issue #603 (dados fictícios)
const agora = new Date("2026-12-07T15:00:00Z");
const f = (quem: "cliente" | "equipe", texto: string) => ({ quem, texto, em: "2026-12-07T11:00:00.000Z" });
const card = f("cliente", "Maria [contato compartilhado: Maria — 5598900000000]");
const quem = f("cliente", "A que marcou a outra passagem.");

Deno.test("só com as falas do cliente: 'serão duas' + quem marcou + contato = total 2", () => {
  assertEquals(somaNaReservaDeOutro([f("cliente", "No caso, serão duas."), quem, card], agora), {
    telefone: "5598900000000",
    somar: null,
    total: 2,
    contatoEm: card.em,
  });
});

Deno.test("'quero mais uma passagem na reserva dela' soma 1", () => {
  assertEquals(somaNaReservaDeOutro([card, f("cliente", "Quero mais uma passagem na reserva dela")], agora)?.somar, 1);
});

Deno.test("falta o contato, o vínculo ou a quantidade, dois contatos ou 'não': nada", () => {
  const mais = f("cliente", "mais uma passagem");
  assertEquals(somaNaReservaDeOutro([quem, mais], agora), null);
  assertEquals(somaNaReservaDeOutro([card, mais, f("cliente", "marca pra ela")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, quem], agora), null);
  assertEquals(somaNaReservaDeOutro([card, quem, mais, f("cliente", "[contato compartilhado: 5598911111111]")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, f("cliente", "não quero mais uma passagem na reserva dela")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, quem, f("equipe", "mais uma passagem na reserva dela certo")], agora), null);
  assertEquals(somaNaReservaDeOutro([card, quem, mais], new Date("2026-12-20T00:00:00Z")), null);
});

Deno.test("aviso a quem pediu não leva nome nem endereço da outra pessoa", () => {
  assertEquals(
    mensagemDeSoma({ direcao: "ida", data: "2026-12-08" }, 2),
    "Pronto! A reserva da Ida de 08/12 agora está com 2 passagens. Se algo estiver diferente, é só responder aqui.",
  );
});
