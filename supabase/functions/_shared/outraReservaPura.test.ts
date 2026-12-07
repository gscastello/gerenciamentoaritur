import { assertEquals } from "jsr:@std/assert@1";
import { mensagemDeSoma } from "./confirmacaoAoCliente.ts";
import {
  passagemMarcada,
  pedidoAoDono,
  separarPorConfirmacao,
  telefoneInformado,
  triagemValida,
  valeTriar,
} from "./outraReservaPura.ts";

const agora = new Date("2026-12-07T12:00:00Z");
const f = (texto: string, quem: "cliente" | "equipe" = "cliente") => ({ quem, texto, em: "2026-12-07T11:00:00Z" });
const eu = "5598900000000";

Deno.test("triagem: só vale quando é de outra pessoa, com ação conhecida e trecho", () => {
  assertEquals(triagemValida({ sobre_reserva_de_outro: true, acao: "somar", trecho: "mais uma" })?.acao, "somar");
  assertEquals(triagemValida({ sobre_reserva_de_outro: false, acao: "somar", trecho: "x" }), null);
  assertEquals(triagemValida({ sobre_reserva_de_outro: true, acao: "apagar", trecho: "x" }), null);
  assertEquals(triagemValida(null), null);
});

Deno.test("telefone: card ou digitado, só do cliente; dois diferentes pergunta de novo", () => {
  const card = f("[contato compartilhado: Fulana — 5598911111111]");
  assertEquals(telefoneInformado([card], eu, agora), { telefone: "5598911111111" });
  assertEquals(telefoneInformado([f("foi o (98) 91111-1111")], eu, agora), { telefone: "98911111111" });
  assertEquals(telefoneInformado([f("91111-1111")], eu, agora), { telefone: "98911111111" });
  assertEquals(telefoneInformado([card, f("98 92222-2222")], eu, agora), "dois");
  assertEquals(telefoneInformado([card, f("98 91111 1111")], eu, agora) !== "dois", true);
  assertEquals(telefoneInformado([f("98 91111-1111", "equipe"), f("meu é 98 90000-0000")], eu, agora), null);
  assertEquals(telefoneInformado([f("dia 10/12 às 5h, casa 1234")], eu, agora), null);
});

Deno.test("uma triagem a cada 2 h, salvo número novo", () => {
  const falas = [f("quero mudar a passagem que marcaram")];
  assertEquals(valeTriar(null, [f("bom dia")], null, agora), false);
  assertEquals(valeTriar(null, falas, null, agora), true);
  assertEquals(valeTriar({ em: "2026-12-07T11:30:00Z" }, falas, null, agora), false);
  assertEquals(valeTriar({ em: "2026-12-07T11:30:00Z" }, falas, "98911111111", agora), true);
});

Deno.test("dia e sentido esperam o sim; somar e endereço são diretos; tirar passagem é da equipe", () => {
  const base = { reserva_id: "r", motivos: [] };
  const a = separarPorConfirmacao({ ...base, data: "2026-12-10", embarque: "Rua A", quantidade: 3 }, { quantidade: 2 });
  assertEquals(a.confirmar?.data, "2026-12-10");
  assertEquals(a.confirmar?.embarque, undefined);
  assertEquals([a.direta?.data, a.direta?.embarque, a.direta?.quantidade], [undefined, "Rua A", 3]);
  const b = separarPorConfirmacao({ ...base, sentido: "volta", ponto: "x", embarque: "Praça" }, { quantidade: 1 });
  assertEquals(b.direta, null);
  assertEquals(b.confirmar?.embarque, "Praça");
  const c = separarPorConfirmacao({ ...base, quantidade: 1 }, { quantidade: 2 });
  assertEquals([c.direta, c.confirmar, !!c.equipe], [null, null, true]);
});

Deno.test("textos aprovados, sem dados de outra pessoa", () => {
  const r = { direcao: "ida", data: "2026-12-08" };
  assertEquals(passagemMarcada(r), "Sua passagem está marcada: Ida, dia 08/12.");
  assertEquals(pedidoAoDono({ cancelar: true }, r), "Recebemos um pedido para cancelar a passagem de 08/12 que você marcou. Posso fazer?");
  assertEquals(
    pedidoAoDono({ data: "2026-12-10" }, r),
    "Recebemos um pedido para mudar para dia 10/12 a passagem de 08/12 que você marcou. Posso fazer?",
  );
  assertEquals(
    mensagemDeSoma(r, 2),
    "Pronto! A reserva da Ida de 08/12 agora está com 2 passagens. Se algo estiver diferente, é só responder aqui.",
  );
});
