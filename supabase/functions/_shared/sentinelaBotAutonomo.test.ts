import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  deveReservarSozinho,
  nomeEscritoNaConversa,
  notaDoBot,
  type PedidoSemReserva,
  rascunhoDeOutraPessoa,
  rascunhoForaDoPedido,
} from "./sentinelaPura.ts";

// Issue #554: o bot lança a reserva sozinho quando a equipe não lançou (dados fictícios). 18/11/2026 é quarta.

const falas = [
  { quem: "cliente", texto: "bom dia, tem vaga amanhã pra Pirapemas?", em: "2026-11-18T09:00:00-03:00" },
  { quem: "equipe", texto: "Temos sim", em: "2026-11-18T09:05:00-03:00" },
  { quem: "cliente", texto: "pode reservar pra mim, saio do Cohatrac", em: "2026-11-18T09:10:00-03:00" },
];
const base = {
  agora: new Date("2026-11-18T09:45:00-03:00"),
  falas,
  esperaMin: 30,
  pedidos: [{ data: "2026-11-19", direcao: "ida", quantidade: 1, tipo: "passagem" }] as PedidoSemReserva[],
  reservasCriadasEm: [] as string[],
  aguardaCliente: false,
  hoje: "2026-11-18",
  horaAgora: "09:45",
};
const motivo = (o: Partial<typeof base>) => {
  const r = deveReservarSozinho({ ...base, ...o });
  return r.ok ? "ok" : r.motivo;
};

Deno.test("#554 pedido claro parado há 30 min sem reserva: reserva sozinho", () => {
  assertEquals(motivo({}), "ok");
  // reserva antiga (antes do pedido) não barra
  assertEquals(motivo({ reservasCriadasEm: ["2026-11-10T10:00:00-03:00"] }), "ok");
});

Deno.test("#554 barra: recente, esperando o cliente, encomenda, viagem que saiu, sem pedido", () => {
  assertEquals(motivo({ agora: new Date("2026-11-18T09:30:00-03:00") }), "recente");
  assertEquals(motivo({ esperaMin: 60 }), "recente");
  assertEquals(motivo({ aguardaCliente: true }), "aguarda_cliente");
  assertEquals(motivo({ pedidos: [{ ...base.pedidos[0], tipo: "encomenda" }] }), "encomenda");
  assertEquals(motivo({ pedidos: [{ data: "2026-11-18", direcao: "ida", quantidade: 1, tipo: "passagem" }], horaAgora: "08:00" }), "viagem_saiu");
  assertEquals(motivo({ pedidos: [{ data: "2026-11-17", direcao: "volta", quantidade: 1, tipo: "passagem" }] }), "viagem_saiu");
  assertEquals(motivo({ pedidos: [] }), "sem_pedido");
  assertEquals(motivo({ falas: [] }), "recente");
});

Deno.test("#554 barra: qualquer reserva criada depois do pedido, inclusive cancelada pela equipe", () => {
  assertEquals(motivo({ reservasCriadasEm: ["2026-11-18T09:20:00-03:00"] }), "reserva_depois_do_pedido");
});

Deno.test("#554 o pedido começa depois do último Agendado ☑️ (sem duplicar o que a equipe marcou)", () => {
  const comMarca = [
    { quem: "cliente", texto: "reserva pra segunda", em: "2026-11-16T08:00:00-03:00" },
    { quem: "equipe", texto: "Agendado ☑️", em: "2026-11-16T08:10:00-03:00" },
    ...falas,
  ];
  // a reserva do Agendado de segunda é anterior a este pedido: não barra
  assertEquals(motivo({ falas: comMarca, reservasCriadasEm: ["2026-11-16T08:10:30-03:00"] }), "ok");
  // a equipe marcou "Agendado ☑️" depois do pedido e nada novo do cliente: não há pedido aberto
  const marcadoDepois = [...falas, { quem: "equipe", texto: "Agendado ☑️", em: "2026-11-18T09:12:00-03:00" }];
  assertEquals(motivo({ falas: marcadoDepois }), "sem_pedido");
});

Deno.test("#554 nome só se escrito na conversa", () => {
  const textos = [{ quem: "cliente", texto: "Meu nome é Joana Teste, pode reservar" }];
  assertEquals(nomeEscritoNaConversa("Joana Teste", textos), true);
  assertEquals(nomeEscritoNaConversa("joana", textos), true);
  assertEquals(nomeEscritoNaConversa("Jo", [{ quem: "cliente", texto: "jogo amanhã" }]), false);
  assertEquals(nomeEscritoNaConversa("Perfil Zap", textos), false);
  assertEquals(nomeEscritoNaConversa(null, textos), false);
  // o cumprimento da equipe não prova o nome (pode ser de outra pessoa)
  assertEquals(nomeEscritoNaConversa("Maria", [{ quem: "equipe", texto: "Bom dia, Maria" }]), false);
  assertEquals(nomeEscritoNaConversa("Maria", [{ quem: "bot", texto: "Olá Maria, tudo bem?" }]), false);
});

Deno.test("#554 bot não lança rascunho de outra pessoa", () => {
  assertEquals(rascunhoDeOutraPessoa(null, "+55 98 98100-0001"), false);
  assertEquals(rascunhoDeOutraPessoa("98981000001", "+55 98 98100-0001"), false);
  // sem o nono dígito é o mesmo celular
  assertEquals(rascunhoDeOutraPessoa("9881000001", "+55 98 98100-0001"), false);
  assertEquals(rascunhoDeOutraPessoa("98981000002", "+55 98 98100-0001"), true);
});

Deno.test("#554 bot só lança o que a sentinela pediu", () => {
  const permitidas = new Set(["2026-11-19|ida"]);
  assertEquals(rascunhoForaDoPedido(permitidas, "2026-11-19", "ida"), false);
  assertEquals(rascunhoForaDoPedido(permitidas, "2026-11-19", "volta"), true);
  assertEquals(rascunhoForaDoPedido(permitidas, "2026-11-20", "ida"), true);
  // sem a lista (o Agendado da equipe), nada é barrado
  assertEquals(rascunhoForaDoPedido(undefined, "2026-11-20", "ida"), false);
});

Deno.test("#554 nota privada do bot", () => {
  const n = notaDoBot("lançou", "Ida 19/11, 1 passagem");
  assertStringIncludes(n, "🤖 Bot lançou: Ida 19/11, 1 passagem");
  assertStringIncludes(n, "mude na Agenda");
});
