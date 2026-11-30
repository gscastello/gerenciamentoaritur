import { assert, assertEquals } from "jsr:@std/assert";
import { buscaNoPontoFixo, pontoFixoContraOEndereco } from "./ladoDaRota.ts";
import {
  buscaNoDesembarqueDaVolta,
  codigoDaViagemSemPedido,
  diaSoDeCompromisso,
  pendenciaDaConversaToda,
  umaReservaPorPassageiro,
  viagemSemPedidoDoCliente,
} from "./pedidoDoCliente.ts";
import { cancelamentosValidos, decidirCancelamentos } from "./revisaoPura.ts";
import { clienteConcretizou, pedidoComDiaESentido } from "./sentinelaPura.ts";

// Simulação sem IA de 29/11 (issue #554): o que passava ou se perdia. Dados fictícios. 27/11/2026 é sexta.
const t0 = Date.parse("2026-11-27T12:00:00Z");
const em = (i: number) => new Date(t0 + i * 60_000).toISOString();
const cli = (...t: string[]) => t.map((texto, i) => ({ quem: "cliente", texto, em: em(i) }));
const msgs = (...t: string[]) => t.map((texto, i) => ({ texto, em: em(i) }));

Deno.test("1 clienteConcretizou: pedidos reais que caíam em 'só pergunta'", () => {
  for (
    const f of [
      ["queria reservar uma passagem pra amanhã"],
      ["vou querer uma pra amanhã"],
      ["tava querendo uma passagem amanhã de Pirapemas pra São Luís"],
      ["marca 2 vagas amanhã pra São Luís"],
      ["confirmado"],
      ["R. do Campo, 5 - Pirapemas"],
      ["Estrada da Vitória, 120"],
      ["se tiver deixa uma pra mim"],
    ]
  ) assert(clienteConcretizou(cli(...f)), f[0]);
  // "é no <bairro>" e "sim" só valem respondendo à equipe
  const resposta = (pergunta: string, texto: string) => [{ quem: "equipe", texto: pergunta, em: em(0) }, { quem: "cliente", texto, em: em(1) }];
  assert(clienteConcretizou(resposta("Onde a senhora embarca?", "é no Cohatrac")));
  assert(clienteConcretizou(resposta("Buscar na rua do sol, certo", "Sim")));
  assertEquals(clienteConcretizou(cli("é no Cohatrac")), false);
  assertEquals(clienteConcretizou(resposta("Tudo bem?", "Sim")), false);
  // pergunta continua não sendo pedido
  for (const t of ["tem vaga amanhã?", "confirmado?", "quanto é pra São Luís", "vou querer saber o valor?"]) {
    assertEquals(clienteConcretizou(cli(t)), false, t);
  }
});

Deno.test("1 só pergunta com dia e sentido escritos não some calada (vira pendência)", () => {
  assert(pedidoComDiaESentido(cli("amanhã cedo pra Pirapemas")));
  assert(pedidoComDiaESentido(cli("quero voltar domingo pra São Luís")));
  // sem dia, ou o dia só numa pergunta, ou sem sentido: segue "só pergunta"
  assertEquals(pedidoComDiaESentido(cli("pra Pirapemas")), false);
  assertEquals(pedidoComDiaESentido(cli("tem vaga amanhã pra Pirapemas?")), false);
  assertEquals(pedidoComDiaESentido(cli("amanhã eu vejo")), false);
});

Deno.test("2 pontoFixoContraOEndereco: estrada, rodovia, r. e bloco/ap em qualquer posição", () => {
  const ida = { direction: "ida", route_point_code: "rodoviaria" };
  for (const t of ["Estrada de Exemplo, bloco 01 - Ap 101 Residencial Exemplo", "Rodovia Exemplo 300", "R. Exemplo, 32 - Centro", "Residencial Exemplo, ap 12"]) {
    assert(pontoFixoContraOEndereco(ida, ["marca pra sábado", t], []), t);
  }
  // ponto dito, ou sem casa escrita: não barra
  assertEquals(pontoFixoContraOEndereco(ida, ["Estrada Exemplo 10", "vou esperar na rodoviária"], []), null);
  assertEquals(pontoFixoContraOEndereco(ida, ["marca pra sábado de São Luís"], []), null);
});

Deno.test("3 buscaNoPontoFixo: busca em casa com o embarque igual ao ponto fixo", () => {
  assert(buscaNoPontoFixo({ route_point_code: "busca", pickup_detail: "Retorno das Vans", pickup_neighborhood: "Tirirical" }));
  assert(buscaNoPontoFixo({ route_point_code: "busca", pickup_detail: "Rodoviária" }));
  assertEquals(buscaNoPontoFixo({ route_point_code: "busca", pickup_detail: "Rua Exemplo 10, perto da rodoviária" }), null);
  assertEquals(buscaNoPontoFixo({ route_point_code: "retorno", pickup_detail: "Retorno das Vans" }), null);
});

Deno.test("4 viagemSemPedidoDoCliente: dia e sentido de cada viagem do bot vêm do cliente", () => {
  const v = (trip_date: string, direction: string, x: Record<string, string> = {}) => ({ trip_date, direction, ...x });
  const pedido = msgs("marca pra mim a ida amanhã e a volta domingo", "me busca no Turu, rua 5 casa 10");
  // ida + volta pedidas juntas, lidas as duas na Ida
  const erradas = [v("2026-11-28", "ida"), v("2026-11-29", "ida")];
  assert(viagemSemPedidoDoCliente(erradas[1], erradas, pedido));
  const certas = [v("2026-11-28", "ida"), v("2026-11-29", "volta")];
  assertEquals(viagemSemPedidoDoCliente(certas[1], certas, pedido), null);
  // viagem a mais com o lugar desconhecido
  const so = msgs("deixa uma vaga pra mim segunda de manhã cedo, aqui em frente ao mercado");
  const extra = [v("2026-11-30", "ida"), v("2026-11-30", "volta", { pickup_detail: "Endereço a confirmar" })];
  assert(viagemSemPedidoDoCliente(extra[1], extra, so));
  assertEquals(viagemSemPedidoDoCliente(extra[0], [extra[0]], so), null);
  // dia que o cliente não escreveu (ele escreveu outro); sem dia escrito é a próxima viagem
  assert(viagemSemPedidoDoCliente(v("2026-11-29", "volta"), [v("2026-11-29", "volta")], msgs("marca uma vaga amanhã pra São Luís")));
  assertEquals(viagemSemPedidoDoCliente(v("2026-11-27", "volta"), [v("2026-11-27", "volta")], msgs("tem vaga pra São Luís? rua do sol 10")), null);
  // dia confirmado com "sim" à equipe vale
  assertEquals(viagemSemPedidoDoCliente(v("2026-11-29", "volta"), [v("2026-11-29", "volta")], msgs("amanhã não, depois"), ["2026-11-29"]), null);
});

Deno.test("4b viagem a mais inventada barra a conversa inteira; os outros motivos, só a viagem (issue #556)", () => {
  const v = (trip_date: string, direction: string, x: Record<string, string> = {}) => ({ trip_date, direction, ...x });
  const so = msgs("deixa uma vaga pra mim segunda de manhã cedo, aqui em frente ao mercado");
  const extra = [v("2026-11-30", "ida", { pickup_detail: "Em frente ao mercado" }), v("2026-11-30", "volta", { pickup_detail: "<UNKNOWN>" })];
  const motivo = viagemSemPedidoDoCliente(extra[1], extra, so)!;
  assertEquals(codigoDaViagemSemPedido(motivo), "viagem_a_mais");
  // a Ida (sem trava própria) também fica pendente
  const pendencias = [null, { motivo, codigo: codigoDaViagemSemPedido(motivo) }];
  assertEquals(pendenciaDaConversaToda(pendencias)?.codigo, "viagem_a_mais");
  // dia que o cliente não escreveu: pendência só daquela viagem
  const outroDia = viagemSemPedidoDoCliente(v("2026-11-29", "volta"), [v("2026-11-29", "volta")], msgs("marca uma vaga amanhã pra São Luís"))!;
  assertEquals(codigoDaViagemSemPedido(outroDia), "conferir");
  assertEquals(pendenciaDaConversaToda([null, { motivo: outroDia, codigo: "conferir" }]), null);
});

Deno.test("5 diaSoDeCompromisso: 3ª pessoa e 'precisa/tem que estar'", () => {
  assert(diaSoDeCompromisso(msgs("marca a volta de domingo pra minha mãe", "ela precisa estar em São Luís na segunda de manhã"), "2026-11-30"));
  assert(diaSoDeCompromisso(msgs("ele tem que estar lá na segunda"), "2026-11-30"));
  assert(diaSoDeCompromisso(msgs("ela tem consulta segunda"), "2026-11-30"));
  // o dia do pedido não é compromisso
  assertEquals(diaSoDeCompromisso(msgs("marca a volta de domingo pra minha mãe", "ela precisa estar em São Luís na segunda"), "2026-11-29"), false);
  assertEquals(diaSoDeCompromisso(msgs("marca a passagem dela segunda, precisa estar lá cedo"), "2026-11-30"), false);
});

Deno.test("6 buscaNoDesembarqueDaVolta: 'deixa uma vaga' não diz onde desce", () => {
  const volta = { direction: "volta", dropoff_location: "Buscar em casa, São Luís" };
  assert(buscaNoDesembarqueDaVolta(volta, ["deixa uma vaga pra mim amanhã", "pode me buscar por último na agência"]));
  assertEquals(buscaNoDesembarqueDaVolta(volta, ["me deixa no Cohatrac", "me buscar por último"]), null);
  assertEquals(buscaNoDesembarqueDaVolta(volta, ["pode deixar em frente ao shopping"]), null);
  assertEquals(buscaNoDesembarqueDaVolta(volta, ["desço no retorno"]), null);
});

Deno.test("7 umaReservaPorPassageiro: um card de outra pessoa e a reserva no nome de quem escreve", () => {
  const card = "[contato compartilhado: Pessoa Exemplo — 5598900000099]";
  const textos = ["marca uma vaga amanhã pra ela, saindo de Cantanhede", card];
  assert(umaReservaPorPassageiro([{ tipo: "passagem", passageiro_telefone: null }], { quantity: 1 }, textos));
  // a reserva já é do contato do card: não barra
  assertEquals(umaReservaPorPassageiro([{ tipo: "passagem", passageiro_telefone: "5598900000099" }], { quantity: 1 }, textos), null);
  // sem card, nada muda
  assertEquals(umaReservaPorPassageiro([{ tipo: "passagem" }], { quantity: 1 }, ["marca uma vaga amanhã"]), null);
});

Deno.test("8 revisor: cortesia, imprevisto e 'pode despachar' cancelam; troca de horário não", () => {
  const reserva = {
    id: "r1", data: "2026-11-28", direcao: "ida" as const, trip_id: "t1", ponto: "busca", bairro: "Turu", embarque: "x",
    desembarque: "Pirapemas", quantidade: 1, valor: null, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true,
    criada_em: "2026-11-27T13:00:00Z",
  };
  const decide = (falas: string[], equipe?: string) => {
    const lista: { quem: "cliente" | "equipe"; texto: string; em: string }[] = falas.map((texto, i) => ({
      quem: "cliente",
      texto,
      em: new Date(Date.parse(reserva.criada_em) + (60 + i) * 60_000).toISOString(),
    }));
    if (equipe) lista.unshift({ quem: "equipe", texto: equipe, em: new Date(Date.parse(reserva.criada_em) + 59 * 60_000).toISOString() });
    return decidirCancelamentos(cancelamentosValidos([{ reserva_id: "r1", evidencia: falas[0], certeza: "alta" }]), {
      // deno-lint-ignore no-explicit-any
      reservas: [reserva] as any,
      conversa: lista.map((f) => f.texto).join("\n"),
      falas: lista,
    }).cancelar.length > 0;
  };
  for (const f of [["Cancela minha passagem", "Por favor"], ["Pode desmarcar", "Vai desculpando aí amigo"], ["pode cancelar", "Desde já eu agradeço"], ["pode cancelar", "Deus abençoe"]]) {
    assert(decide(f), f.join(" / "));
  }
  assert(decide(["Oi, infelizmente tive um imprevisto e não poderei ir"]));
  assert(decide(["pode despachar, segunda eu ligo de novo"], "Bom dia! Vai viajar amanhã?"));
  // sem pergunta da equipe, "pode despachar" sozinho não é desistência
  assertEquals(decide(["pode despachar, segunda eu ligo de novo"]), false);
  assertEquals(decide(["pode despachar"], "Posso despachar a encomenda?"), false);
  // retomada depois da cortesia continua barrando; troca de horário não cancela
  assertEquals(decide(["pode cancelar", "por favor, quero remarcar pra domingo"]), false);
  assertEquals(decide(["não vou mais de manhã, só à tarde"]), false);
  assertEquals(decide(["não vou mais cedo"]), false);
  assert(decide(["não vou mais amanhã"]));
});
