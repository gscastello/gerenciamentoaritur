import { assertEquals } from "jsr:@std/assert@1";
import { mensagemDeSoma } from "./confirmacaoAoCliente.ts";
import { decidirRevisao } from "./revisaoPura.ts";
import {
  passagemMarcada,
  pedidoAoDono,
  separarPorConfirmacao,
  telefoneInformado,
  triagemValida,
  comPedidoDeOutro,
  marcaDeOutro,
  proximaTriagem,
  travaVale,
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

Deno.test("cumprimento não gasta o pedido: até 6 triagens em 2 h, número novo sempre passa", () => {
  const depoisDoBomDia = proximaTriagem(null, null, agora);
  assertEquals(proximaTriagem(depoisDoBomDia, null, agora)?.horas?.length, 2);
  const cheio = { horas: Array(6).fill("2026-12-07T11:00:00Z"), numero: null };
  assertEquals(proximaTriagem(cheio, null, agora), null);
  assertEquals(proximaTriagem(cheio, "98911111111", agora)?.numero, "98911111111");
  assertEquals(proximaTriagem(cheio, null, new Date("2026-12-07T14:00:00Z"))?.horas?.length, 1);
});

Deno.test("pendência esquecida não trava para sempre", () => {
  const meta = { em: "2026-12-07T11:00:00Z" };
  assertEquals(travaVale({ status: "aberta", meta }, agora), true);
  assertEquals(travaVale({ status: "resolvida", meta }, agora), false);
  assertEquals(travaVale({ status: "aberta", meta }, new Date("2026-12-10T11:00:00Z")), false);
});

Deno.test("revisor de rotina não desfaz o que outra pessoa pediu; fala nova do dono vira pendência", () => {
  const pedido = marcaDeOutro({ reserva_id: "r", quantidade: 3, motivos: [] }, undefined, "2026-12-07T10:00:00Z");
  const mudancas = { r: comPedidoDeOutro(undefined, pedido) };
  const reserva = {
    id: "r", data: "2026-12-09", direcao: "ida" as const, trip_id: "t", ponto: null, bairro: null, embarque: null,
    desembarque: null, quantidade: 3, valor: null, tipo: "passagem" as const, status: "confirmada",
    criada_pelo_bot: true, criada_em: "2026-12-06T10:00:00Z",
  };
  const revisar = (em: string) =>
    decidirRevisao(
      [{ reserva_id: "r", campo: "quantidade", valor_atual: "3", valor_correto: "2", evidencia: "são duas passagens", quem_errou: "bot", certeza: "alta", explicacao: "" }],
      {
        reservas: [reserva], conversa: "CLIENTE: são duas passagens", hoje: "2026-12-07", pontos: { ida: [], volta: [] },
        falas: [{ em, texto: "são duas passagens", quem: "cliente" }], mudancasDaEquipe: mudancas,
      },
    );
  const antiga = revisar("2026-12-06T11:00:00Z");
  assertEquals([antiga.correcoes.length, antiga.pendencias.length], [0, 0]);
  const nova = revisar("2026-12-07T11:00:00Z");
  assertEquals([nova.correcoes.length, nova.pendencias.length], [0, 1]);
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
