// Os 7 casos da issue #640, com dados inventados (nome, rua e telefone fictícios). Cada teste segue a
// leitura guardada do caso pelo mesmo caminho do código do Agendado (rascunhoReserva.ts), em pedaços puros.
import { assert, assertEquals } from "jsr:@std/assert";
import { bairroPelosLugares } from "./agentePuro.ts";
import { completarLugares } from "./lugaresDoPedido.ts";
import {
  conferenciaFinal,
  datasEscritas,
  origemDoPedido,
  pedidosPelaOrigem,
  pedidosPeloSentidoDoDia,
  semFalaDeEncomenda,
} from "./pedidoDoCliente.ts";
import {
  cidadeEscritaPeloCliente,
  duvidasDoPassageiro,
  perguntaAoCliente,
  semPedidoJaAtendido,
  sentidoPeloLugarDoEmbarque,
  type PedidoExtraido,
  validarPedidoExtraido,
  viagemDeHojePeloAgendado,
} from "./rascunhoPuro.ts";

const pontos = { ida: ["busca", "rodoviaria", "retorno", "outro"], volta: ["pirapemas", "cantanhede"] };
const lugares = { pontos, bairros: ["Cohama", "Centro", "Rio Grande"], sentidos: ["volta"] as (string | null)[] };
// horário de São Luís (UTC-3) em ISO
const em = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-03:00`).toISOString();

Deno.test("#640 (9439adf0): Pirapemas/São Luís lido como Ida: a Volta não desce em Pirapemas", () => {
  const origem = origemDoPedido([{ quem: "cliente", texto: "Ainda tem vaga Pirapemas/ São Luís para amanhã ❓" }]);
  assertEquals(origem?.sentido, "volta");
  const lido: PedidoExtraido = { tipo: "passagem", data: "2026-03-13", direcao: "ida", ponto: "busca", bairro: "Centro", endereco: "Praça Exemplo, 10", desembarque: "Pirapemas" };
  const [p] = pedidosPelaOrigem([lido], origem);
  assertEquals([p.direcao, p.cidade_dita, p.desembarque], ["volta", "pirapemas", "Pirapemas"]); // antes: ficava assim
  completarLugares(p, [], lugares);
  assertEquals(p.desembarque, null); // vazio = São Luís (#497): não vira pendência
  const v = validarPedidoExtraido(p, { hoje: "2026-03-12", pontos, agendado: true });
  assert(v.ok);
  if (v.ok) assertEquals([v.rascunho.direction, v.rascunho.route_point_code, v.rascunho.dropoff_location], ["volta", "pirapemas", null]);
});

Deno.test("#640 (d4d0716e): 'amanhã para São Luís' vira a Volta sem levar o destino da Ida", () => {
  const lido: PedidoExtraido = { tipo: "passagem", data: "2026-03-20", direcao: "ida", ponto: "outro", endereco: "do lado da delegacia", desembarque: "Pirapemas" };
  const [p] = pedidosPeloSentidoDoDia([lido], [{ texto: "Vou querer uma amanhã para São Luís.", em: em("2026-03-19", "09:46") }]);
  assertEquals([p.direcao, p.cidade_dita], ["volta", "pirapemas"]);
  completarLugares(p, [], lugares);
  assertEquals(p.desembarque, null);
  // Volta de Pirapemas a Cantanhede (trecho de verdade) continua com o desembarque
  const curta = { tipo: "passagem", direcao: "volta", cidade_dita: "pirapemas", endereco: "Rua Exemplo", desembarque: "Cantanhede" };
  completarLugares(curta, [], lugares);
  assertEquals(curta.desembarque, "Cantanhede");
});

Deno.test("#640 (5b2533a6): 'ida pra Cantanhede' com embarque em Cantanhede: o embarque é cópia do destino e vale o costume", () => {
  const p = { tipo: "passagem", data: "2026-03-16", direcao: "ida", ponto: "outro", endereco: "Cantanhede", desembarque: "Cantanhede" };
  const feito = completarLugares(p, [{ quem: "cliente", texto: "Pode confirmar minha ida pra Cantanhde na segunda, tudo bem?" }], { ...lugares, sentidos: ["ida"] });
  assertEquals([p.endereco, p.ponto], [null, null]);
  assert(feito.some((f) => f.includes("é o destino")));
  const costume = { ida: { route_point_code: "busca", route_point_name: "Buscar em casa", neighborhood: "Cohama", detail: null, dropoff_location: null } };
  const v = validarPedidoExtraido(p, { hoje: "2026-03-14", pontos, agendado: true, costume });
  assert(v.ok);
  if (v.ok) {
    assertEquals([v.rascunho.direction, v.rascunho.route_point_code, v.rascunho.pickup_neighborhood], ["ida", "busca", "Cohama"]);
    assertEquals(v.rascunho.dropoff_location, "Cantanhede");
  }
  // Ida que sobe numa cidade e desce em outra (Cantanhede → Pirapemas) não é cópia
  const outra = { tipo: "passagem", direcao: "ida", ponto: "outro", endereco: "Cantanhede", desembarque: "Pirapemas" };
  completarLugares(outra, [], { ...lugares, sentidos: ["ida"] });
  assertEquals([outra.endereco, outra.ponto], ["Cantanhede", "outro"]);
});

Deno.test("#640 (03b88a7f): a cidade escrita é onde a Volta desce (Pirapemas → Cantanhede), não a origem", () => {
  const textos = ["Quando chegarem à Cantanhede, encosta na Mercearia Exemplo, por favor", "Agenda minha passagem de amanhã, por favor!", "Do mesmo modo"];
  const msgs = textos.map((texto) => ({ texto, em: em("2026-03-21", "06:32") }));
  const cidade = cidadeEscritaPeloCliente(textos);
  assertEquals(cidade, "cantanhede");
  const r = { type: "passagem", trip_date: "2026-03-22", direction: "volta", quantity: 1, route_point_code: "pirapemas", dropoff_location: "Cantanhede, Mercearia Exemplo" };
  assertEquals(conferenciaFinal(r, msgs, { hoje: "2026-03-21", pedidosLidos: 1, cidadeEscrita: cidade }), []);
  // sem a cidade no desembarque, continua não batendo
  assertEquals(conferenciaFinal({ ...r, dropoff_location: null }, msgs, { hoje: "2026-03-21", pedidosLidos: 1, cidadeEscrita: cidade }).length, 1);
  // a origem dita ("de Cantanhede pra São Luís") vence o desembarque lido
  const origem = { sentido: "volta" as const, de: "cantanhede" as const, para: "sao luis" as const };
  assertEquals(conferenciaFinal(r, msgs, { hoje: "2026-03-21", pedidosLidos: 1, cidadeEscrita: cidade, origem }).length, 1);
});

Deno.test("#640 (45a4e9c0): o pedido de ontem, já lançado e já viajado, não diz o sentido do pedido de hoje", () => {
  const falas = [
    { quem: "cliente", texto: "queria reservar uma passagem pra São Luís aqui de pirapemas", em: em("2026-03-10", "20:49") },
    { quem: "cliente", texto: "rua Exemplo n 1", em: em("2026-03-10", "20:53") },
    { quem: "cliente", texto: "queria reservar 3 vagas pra amanhã", em: em("2026-03-11", "13:46") },
    { quem: "cliente", texto: "vou esperar na entrada da vila Itamar", em: em("2026-03-11", "13:47") },
  ];
  const reservas = [{ criadaEm: em("2026-03-10", "21:00"), data: "2026-03-11", direcao: "volta" }];
  const ctx = { hoje: "2026-03-11", horaAgora: "15:10", diasDe: (m: { texto: string; em: string }) => datasEscritas([m]), pedidosLidos: [{ data: "2026-03-12" }] };
  const doPedido = semPedidoJaAtendido(falas, reservas, ctx);
  assertEquals(doPedido.map((f) => f.texto), [falas[2].texto, falas[3].texto]);
  const r = { type: "passagem", trip_date: "2026-03-12", direction: "ida", quantity: 3, route_point_code: "outro" };
  // antes: o "pra São Luís" de ontem fazia a conferência final travar a Ida de hoje
  assertEquals(conferenciaFinal(r, falas, { hoje: "2026-03-11", pedidosLidos: 1 }).length, 1);
  assertEquals(conferenciaFinal(r, doPedido, { hoje: "2026-03-11", pedidosLidos: 1 }), []);
  // a Volta de hoje que ainda não saiu (13:00), ou sem 6 h de pausa, não fecha nada
  assertEquals(semPedidoJaAtendido(falas, reservas, { ...ctx, horaAgora: "13:00" }).length, 4);
  assertEquals(semPedidoJaAtendido(falas, [{ ...reservas[0], criadaEm: em("2026-03-11", "10:00") }], ctx).length, 4);
  // mensagem antiga que cita um dia ainda por vir fica
  const comDia = [{ quem: "cliente", texto: "e a volta dia 14/03", em: em("2026-03-10", "20:50") }, ...falas];
  assert(semPedidoJaAtendido(comDia, reservas, ctx).some((f) => f.texto.includes("14/03")));
});

Deno.test("#640 risco: pedido antigo ainda aberto, sem dia, não some das conferências", () => {
  // pediu ida e volta; só a Ida foi lançada (e já viajou); a Volta, sem dia, ficou sem reserva
  const falas = [
    { quem: "cliente", texto: "quero ida e volta, a volta eu vejo depois", em: em("2026-03-09", "18:00") },
    { quem: "cliente", texto: "rua Exemplo n 2", em: em("2026-03-09", "18:02") },
    { quem: "cliente", texto: "bom dia, e minha volta?", em: em("2026-03-10", "08:30") },
  ];
  const reservas = [{ criadaEm: em("2026-03-09", "19:00"), data: "2026-03-10", direcao: "ida" }];
  const ctx = { hoje: "2026-03-10", horaAgora: "08:31", diasDe: (m: { texto: string; em: string }) => datasEscritas([m]) };
  // a IA leu a Volta sem dia: pode ser o pedido aberto; o texto antigo fica para as regras que conferem
  assertEquals(semPedidoJaAtendido(falas, reservas, { ...ctx, pedidosLidos: [{ data: null }] }).length, 3);
  // só pedidos com dia: o pedido de antes (já atendido) sai
  assertEquals(semPedidoJaAtendido(falas, reservas, { ...ctx, pedidosLidos: [{ data: "2026-03-11" }] }).length, 1);
});

Deno.test("#640 (530da78e): o 'hoje' da encomenda não vira o dia das passagens; sem dia, pergunta o dia", () => {
  const msgs = [
    { texto: "Pra pegar hoje a encomenda", em: em("2026-03-16", "10:44") },
    { texto: "Eu já quero marcar duas passagens", em: em("2026-03-16", "16:08") },
    { texto: "Daqui de São Luís pra Pirapemas", em: em("2026-03-16", "16:09") },
  ];
  assertEquals(datasEscritas(msgs), ["2026-03-16"]); // antes: contava para a passagem
  assertEquals(datasEscritas(semFalaDeEncomenda(msgs)), []);
  // ninguém escreveu o dia da passagem; a Ida de hoje já saiu: não vira amanhã calado (#452)
  const proxima = viagemDeHojePeloAgendado({ direcao: "ida", ponto: "busca" }, {
    agendado: true, hoje: "2026-03-16", horaAgora: "17:53", pontos, mensagensDoCliente: msgs, sentidoEscrito: "ida",
  });
  assertEquals(proxima, null);
  const v = validarPedidoExtraido({ data: null, direcao: "ida", ponto: "busca", bairro: "Recanto dos Vinhais", quantidade: 2 }, {
    hoje: "2026-03-16", pontos, agendado: true, horaAgora: "17:53",
  });
  assertEquals(v, { ok: false, motivo: "sem_data" });
  const pergunta = perguntaAoCliente(duvidasDoPassageiro(["sem_data"], []), []);
  assertEquals(pergunta?.codigo, "sem_data");
});

Deno.test("#640 (487b5b13): rua forte só em Pirapemas com qualquer lugar de São Luís continua pergunta (nunca Volta calada)", () => {
  const noInterior = [
    { tipo: "rua", nome: "Rua Exemplo", em_pirapemas: true, em_cantanhede: false, reservas_pirapemas: 9, reservas_cantanhede: 0 },
  ];
  // memória de São Luís fraca: 1 reserva só, sem confirmação. A rua repete nas cidades: só o cliente sabe
  const deSaoLuis = [{ bairro: "Bairro A", lugar: "Rua Exemplo", tipo: "rua", ocorrencias: 1, confirmado: false, fonte: "reservas" }];
  const b = bairroPelosLugares(deSaoLuis);
  assertEquals(b?.vezes, 1);
  assertEquals(sentidoPeloLugarDoEmbarque({ lugares: noInterior, bairroDeSaoLuisEscrito: false, lugarDeSaoLuis: !!b }), "duvida");
  // sem nada de São Luís, a rua forte do interior decide (regra antiga, #419)
  const so = sentidoPeloLugarDoEmbarque({ lugares: noInterior, bairroDeSaoLuisEscrito: false, lugarDeSaoLuis: false });
  assert(so && so !== "duvida");
  // e a resposta "indo pra São Luís" ao "Ida ou Volta?" fecha a Volta (#476)
  const respondido = sentidoPeloLugarDoEmbarque({ lugares: noInterior, bairroDeSaoLuisEscrito: false, lugarDeSaoLuis: true, sentidoEscrito: "volta" });
  assert(respondido && respondido !== "duvida");
});
