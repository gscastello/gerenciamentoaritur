import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  afirmaTerMexidoEmReserva,
  perguntaSemResposta,
  andamentoPeloHorario,
  CRONOGRAMA_PADRAO,
  cronogramaParaTexto,
  cronogramaValido,
  lugarNoCronograma,
  bairroDaTabela,
  bairroPorApelido,
  apelidosOrfaos,
  trechoDoPedido,
  calcularTotal,
  calendarioParaOPrompt,
  contemDadoInterno,
  converterMensagensDoChatwoot,
  areaDoDesembarque,
  blocosDoSistema,
  converterObservacoes,
  costumeParaFerramenta,
  nomeDeveSerCompletado,
  numerosPorExtenso,
  problemasDaResposta,
  somarUso,
  soCortesiaSemPergunta,
  USO_ZERADO,
  existeTextoNovoDoCliente,
  PREFIXO_DO_RASCUNHO,
  type MensagemBruta,
  diaCivil,
  diaPorExtenso,
  equipeRespondeuRecentemente,
  formatarHistorico,
  licoesRelevantes,
  ultimaPerguntaDaEmpresa,
  somarDias,
  ultimaFoiDoCliente,
  validarPedidoDeReserva,
  type MensagemDaConversa,
  precoDoLocalDeOutros,
} from "./agentePuro.ts";

const m = (quem: MensagemDaConversa["quem"], texto: string, em: string): MensagemDaConversa => ({ quem, texto, em });

Deno.test("dia civil usa o calendário de Fortaleza (UTC-3), não o de UTC", () => {
  // 02:00 UTC de 29/10 ainda é 23:00 de 28/10 em Fortaleza
  assertEquals(diaCivil(new Date("2026-10-29T02:00:00Z")), "2026-10-28");
  assertEquals(diaCivil(new Date("2026-10-29T12:00:00Z")), "2026-10-29");
});

Deno.test("dia por extenso e soma de dias", () => {
  assertEquals(diaPorExtenso("2026-11-03"), "terça-feira, 03/11/2026");
  assertEquals(somarDias("2026-11-30", 1), "2026-12-01");
  assertEquals(somarDias("2026-03-01", -1), "2026-02-28");
});

Deno.test("calendário do prompt diz hoje, amanhã e os próximos dias", () => {
  const c = calendarioParaOPrompt(new Date("2026-11-03T17:30:00Z")); // 14:30 em Fortaleza
  assertStringIncludes(c, "14:30");
  assertStringIncludes(c, "terça-feira, 03/11/2026");
  assertStringIncludes(c, "Amanhã: quarta-feira, 04/11/2026 (2026-11-04)");
  assertStringIncludes(c, "Daqui a 7 dias: terça-feira, 10/11/2026");
});

Deno.test("histórico: ordem cronológica, rótulos e dia/hora", () => {
  const h = formatarHistorico([
    m("bot", "Oi! Em que posso ajudar?", "2026-11-03T12:01:00Z"),
    m("cliente", "tem vaga amanhã?", "2026-11-03T12:02:00Z"),
    m("cliente", "Bom dia", "2026-11-03T12:00:00Z"),
  ]);
  const linhas = h.split("\n");
  assertEquals(linhas.length, 3);
  assertStringIncludes(linhas[0], "CLIENTE: Bom dia");
  assertStringIncludes(linhas[1], "VOCÊ (atendente virtual): Oi!");
  assertStringIncludes(linhas[2], "CLIENTE: tem vaga amanhã?");
  assertStringIncludes(linhas[0], "09:00");
});

Deno.test("histórico: limita quantidade e tamanho; anexo vazio vira marcador", () => {
  const muitas = Array.from({ length: 60 }, (_, i) =>
    m("cliente", `msg ${i}`, new Date(Date.UTC(2026, 10, 3, 12, i)).toISOString()),
  );
  const h = formatarHistorico(muitas, 40);
  assertEquals(h.split("\n").length, 40);
  assertStringIncludes(h, "msg 59");
  assertEquals(h.includes("msg 5\n"), false);
  assertStringIncludes(formatarHistorico([m("cliente", "   ", "2026-11-03T12:00:00Z")]), "[anexo sem texto]");
  assertEquals(formatarHistorico([m("cliente", "a".repeat(2000), "2026-11-03T12:00:00Z")], 40, 100).length < 140, true);
});

Deno.test("silêncio: só conta resposta HUMANA dentro da janela de 10 minutos", () => {
  const agora = new Date("2026-11-03T15:00:00Z");
  const msgs = [
    m("cliente", "oi", "2026-11-03T14:40:00Z"),
    m("equipe", "já te respondo", "2026-11-03T14:55:00Z"),
    m("cliente", "ok", "2026-11-03T14:58:00Z"),
  ];
  assertEquals(equipeRespondeuRecentemente(msgs, agora), true);
  assertEquals(equipeRespondeuRecentemente(msgs, new Date("2026-11-03T15:06:00Z")), false);
  // resposta do próprio bot não conta como humano
  assertEquals(equipeRespondeuRecentemente([m("bot", "oi", "2026-11-03T14:59:00Z")], agora), false);
});

Deno.test("última palavra: só responde se foi do cliente", () => {
  assertEquals(ultimaFoiDoCliente([]), false);
  assertEquals(ultimaFoiDoCliente([m("cliente", "oi", "2026-11-03T12:00:00Z")]), true);
  assertEquals(
    ultimaFoiDoCliente([m("cliente", "oi", "2026-11-03T12:00:00Z"), m("equipe", "olá", "2026-11-03T12:01:00Z")]),
    false,
  );
});

const PEDIDO = {
  data: "2026-11-05",
  direcao: "ida",
  ponto: "rodoviaria",
  quantidade: 2,
  desembarque: "Pirapemas centro",
  forma_pagamento: "pix",
  cliente_confirmou: true,
};

Deno.test("pedido de reserva completo e confirmado é válido", () => {
  const r = validarPedidoDeReserva(PEDIDO, "2026-11-03");
  assertEquals(r.ok, true);
  if (r.ok) {
    assertEquals(r.pedido.quantidade, 2);
    assertEquals(r.pedido.formaPagamento, "pix");
    assertEquals(r.pedido.nomeCliente, null);
  }
});

Deno.test("pedido: sem confirmação do cliente não grava", () => {
  const r = validarPedidoDeReserva({ ...PEDIDO, cliente_confirmou: false }, "2026-11-03");
  assertEquals(r.ok, false);
  if (!r.ok) assertStringIncludes(r.erros.join(" "), "não confirmou");
  // "true" como texto também não vale: tem que ser o booleano
  assertEquals(validarPedidoDeReserva({ ...PEDIDO, cliente_confirmou: "true" }, "2026-11-03").ok, false);
});

Deno.test("pedido: data passada, quantidade ruim e campos faltando voltam como erros", () => {
  const r = validarPedidoDeReserva(
    { data: "2026-11-01", direcao: "meio", ponto: "", quantidade: 0, desembarque: "", forma_pagamento: "cheque" },
    "2026-11-03",
  );
  assertEquals(r.ok, false);
  if (!r.ok) {
    const t = r.erros.join(" | ");
    assertStringIncludes(t, "a data já passou");
    assertStringIncludes(t, "direcao");
    assertStringIncludes(t, "ponto de embarque");
    assertStringIncludes(t, "quantidade");
    assertStringIncludes(t, "forma_pagamento");
  }
});

Deno.test("#504 pedido: onde desce, nome e quantidade não dita não travam a reserva (dono, 23/11)", () => {
  const minimo = { data: "2026-11-04", direcao: "volta", ponto: "cantanhede", cliente_confirmou: true };
  const r = validarPedidoDeReserva(minimo, "2026-11-03");
  assertEquals(r.ok, true);
  if (r.ok) {
    assertEquals(r.pedido.desembarque, "");
    assertEquals(r.pedido.quantidade, 1);
    assertEquals(r.pedido.nomeCliente, null);
    assertEquals(r.pedido.formaPagamento, "dinheiro");
  }
  // o que é crucial continua travando: dia, sentido, embarque e a confirmação do cliente
  for (const falta of ["data", "direcao", "ponto", "cliente_confirmou"]) {
    const sem = { ...minimo, [falta]: undefined };
    assertEquals(validarPedidoDeReserva(sem, "2026-11-03").ok, false, falta);
  }
  // quantidade dita errada continua sendo erro (0 não vira 1)
  assertEquals(validarPedidoDeReserva({ ...minimo, quantidade: 0 }, "2026-11-03").ok, false);
});

Deno.test("pedido: hoje vale; limite de passagens por pedido; nome curto", () => {
  assertEquals(validarPedidoDeReserva({ ...PEDIDO, data: "2026-11-03" }, "2026-11-03").ok, true);
  const muitas = validarPedidoDeReserva({ ...PEDIDO, quantidade: 11 }, "2026-11-03");
  assertEquals(muitas.ok, false);
  const nome = validarPedidoDeReserva({ ...PEDIDO, nome_cliente: "Jo" }, "2026-11-03");
  assertEquals(nome.ok, false);
  assertEquals(validarPedidoDeReserva({ ...PEDIDO, quantidade: "2" }, "2026-11-03").ok, true);
  assertEquals(validarPedidoDeReserva({ ...PEDIDO, quantidade: 1.5 }, "2026-11-03").ok, false);
});

Deno.test("valor total com duas casas", () => {
  assertEquals(calcularTotal(60, 2), 120);
  assertEquals(calcularTotal(33.33, 3), 99.99);
  assertEquals(calcularTotal(0.1, 3), 0.3);
});

Deno.test("detecta resposta que afirma ter mexido numa reserva", () => {
  assertEquals(afirmaTerMexidoEmReserva("Pronto! Sua reserva está confirmada para amanhã."), true);
  assertEquals(afirmaTerMexidoEmReserva("Reserva cancelada com sucesso."), true);
  assertEquals(afirmaTerMexidoEmReserva("Confirmei sua passagem para sexta."), true);
  assertEquals(afirmaTerMexidoEmReserva("Remarquei para quinta, tudo certo."), false); // sem o objeto: o resto da trava cobre
  assertEquals(afirmaTerMexidoEmReserva("Tem vaga amanhã, quer que eu reserve?"), false);
  assertEquals(afirmaTerMexidoEmReserva("Posso confirmar a reserva se você disser sim."), false);
});

Deno.test("identificador interno não vaza", () => {
  assertEquals(contemDadoInterno("sua reserva 3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f"), true);
  assertEquals(contemDadoInterno("sua reserva de sexta"), false);
});

const bruta = (id: number, message_type: number, content: string, extra: Partial<MensagemBruta> = {}): MensagemBruta => ({
  id,
  message_type,
  content,
  created_at: 1793700000 + id,
  ...extra,
});

Deno.test("Chatwoot → conversa: cliente, equipe, bot; atividades e notas comuns ficam de fora", () => {
  const r = converterMensagensDoChatwoot([
    bruta(1, 0, "Bom dia"),
    bruta(2, 1, "Bom dia! Em que posso ajudar?", { sender: { type: "agent_bot" } }),
    bruta(3, 1, "Já te respondo", { sender: { type: "user" } }),
    bruta(4, 2, "Conversa aberta"),
    bruta(5, 1, "Transferido pelo bot. Motivo: x", { private: true }),
    bruta(6, 0, "", { attachments: [{}] }),
    bruta(7, 0, ""),
  ]);
  assertEquals(r.map((x) => [x.id, x.quem]), [[1, "cliente"], [2, "bot"], [3, "equipe"], [6, "cliente"]]);
});

Deno.test("Chatwoot → conversa: o rascunho do modo sombra vira fala do bot (sem o prefixo)", () => {
  const r = converterMensagensDoChatwoot([
    bruta(1, 0, "tem vaga amanhã?"),
    bruta(2, 1, `${PREFIXO_DO_RASCUNHO}

Tem sim! Quantas passagens?`, { private: true }),
    bruta(3, 1, "🤖 [SOMBRA] Criaria a reserva: {}", { private: true }),
  ]);
  assertEquals(r.length, 2);
  assertEquals(r[1].quem, "bot");
  assertEquals(r[1].texto, "Tem sim! Quantas passagens?");
});

Deno.test("mensagem nova de texto do cliente faz esta rodada ceder; figurinha/anexo não", () => {
  const msgs = [bruta(10, 0, "oi"), bruta(11, 0, "", { attachments: [{}] }), bruta(12, 1, "resposta", { sender: { type: "user" } })];
  assertEquals(existeTextoNovoDoCliente(msgs, 10), false);
  assertEquals(existeTextoNovoDoCliente([...msgs, bruta(13, 0, "tem vaga?")], 10), true);
  assertEquals(existeTextoNovoDoCliente([...msgs, bruta(13, 0, "tem vaga?")], 13), false);
  assertEquals(existeTextoNovoDoCliente([bruta(14, 0, "nota", { private: true })], 10), false);
});

Deno.test("números por extenso viram dígitos para a trava de números", () => {
  assertEquals(numerosPorExtenso("quero duas passagens pra amanhã"), "2");
  assertEquals(numerosPorExtenso("Três pessoas e uma criança"), "3 1");
  assertEquals(numerosPorExtenso("bom dia"), "");
  // "uma" como artigo também entra: só afrouxa o número 1, nunca valores nem horários
  assertEquals(numerosPorExtenso("tem uma vaga?"), "1");
});

Deno.test("plano B: observações do banco viram conversa (rascunho conta como fala do bot)", () => {
  const r = converterObservacoes([
    { author: "bot_rascunho", content: "Tem sim!", created_at: "2026-11-03T12:01:00Z", chatwoot_message_id: null },
    { author: "cliente", content: "tem vaga?", created_at: "2026-11-03T12:00:00Z", chatwoot_message_id: 7 },
    { author: "equipe", content: "   ", created_at: "2026-11-03T12:02:00Z", chatwoot_message_id: 8 },
    { author: "equipe", content: "já vejo", created_at: "2026-11-03T12:03:00Z", chatwoot_message_id: 9 },
  ]);
  assertEquals(r.map((x) => x.quem), ["cliente", "bot", "equipe"]);
  assertEquals(r[0].id, 7);
});

// Cenário real: o app diz que há 5 vagas na Ida de amanhã e a Rodoviária sai às 05:40 por R$ 60.
const FONTES = [
  "PONTOS: Ida: Rodoviária às 05:40, R$ 60,00 por passagem",
  '{"ok":true,"data":"2026-11-04","direcao":"ida","capacidade":31,"vagas_disponiveis":5,"status_da_viagem":"ainda nao iniciada"}',
  "quero duas passagens amanhã",
  numerosPorExtenso("quero duas passagens amanhã"),
  '{"ok":true,"preco_por_passagem":60,"quantidade":2,"total":120}',
];
const LIVRE = { mexeuEmReserva: false, consultouReservas: false };

Deno.test("trava: resposta com números das ferramentas passa (vaga, horário, total, 'duas' → 2)", () => {
  assertEquals(
    problemasDaResposta("Amanhã na Ida tem 5 vagas! Saímos da Rodoviária às 5h40 e as 2 passagens dão R$ 120.", FONTES, LIVRE),
    [],
  );
  assertEquals(problemasDaResposta("Tem vaga sim, 5 disponíveis. Quer que eu reserve?", FONTES, LIVRE), []);
});

Deno.test("trava: vaga, valor ou horário inventados são barrados", () => {
  const vaga = problemasDaResposta("Tem 8 vagas amanhã.", FONTES, LIVRE);
  assertEquals(vaga.length, 1);
  assertStringIncludes(vaga[0], "8");
  assertEquals(problemasDaResposta("A passagem custa R$ 70.", FONTES, LIVRE).length, 1);
  assertEquals(problemasDaResposta("Saímos às 7h30.", FONTES, LIVRE).length, 1);
});

Deno.test("trava: 'reserva confirmada' sem ferramenta que deu certo é barrado; com ela passa", () => {
  const txt = "Pronto! Sua reserva está confirmada para amanhã.";
  assertEquals(problemasDaResposta(txt, FONTES, LIVRE).length, 1);
  assertEquals(problemasDaResposta(txt, FONTES, { mexeuEmReserva: true, consultouReservas: false }), []);
  // descrever uma reserva que já existe (depois de ver_minhas_reservas) também é válido
  assertEquals(problemasDaResposta(txt, FONTES, { mexeuEmReserva: false, consultouReservas: true }), []);
  // perguntar/oferecer não é afirmar
  assertEquals(problemasDaResposta("Posso confirmar a reserva se você disser sim.", FONTES, LIVRE), []);
});

Deno.test("trava: identificador interno e resposta longa demais", () => {
  assertEquals(problemasDaResposta("Sua reserva 3f2b8c1e-1a2b-4c3d-9e8f-0a1b2c3d4e5f", FONTES, LIVRE).length >= 1, true);
  assertEquals(problemasDaResposta("a".repeat(1600), FONTES, LIVRE).length, 1);
});

const AREAS_VOLTA = [
  { code: "bacabeira", label: "Bacabeira" },
  { code: "br", label: "BR (ponto de referência)" },
  { code: "casa", label: "Em casa (bairro)" },
  { code: "matoes", label: "Matões do Norte" },
  { code: "retorno", label: "Retorno" },
  { code: "rodoviaria", label: "Rodoviária" },
  { code: "santa_rita", label: "Santa Rita" },
];

Deno.test("desembarque: o que o cliente escreveu vira o local cadastrado", () => {
  assertEquals(areaDoDesembarque("Retorno do Aeroporto", AREAS_VOLTA), "retorno");
  assertEquals(areaDoDesembarque("na rodoviária de são luís", AREAS_VOLTA), "rodoviaria");
  assertEquals(areaDoDesembarque("Matões", AREAS_VOLTA), "matoes");
  assertEquals(areaDoDesembarque("Santa Rita", AREAS_VOLTA), "santa_rita");
  assertEquals(areaDoDesembarque("vou ficar em casa mesmo", AREAS_VOLTA), "casa");
});

Deno.test("desembarque: só palavra inteira e sem correspondência não inventa local", () => {
  assertEquals(areaDoDesembarque("Brasília", AREAS_VOLTA), null); // "br" dentro de outra palavra não conta
  assertEquals(areaDoDesembarque("Rua dos Pinheiros, 12", AREAS_VOLTA), null);
  assertEquals(areaDoDesembarque("", AREAS_VOLTA), null);
  assertEquals(areaDoDesembarque("BR 135", AREAS_VOLTA), "br");
});

Deno.test("nome completo completa o cadastro sem trocar um nome por outro", () => {
  assertEquals(nomeDeveSerCompletado("Cândido", "Amparo Rocha Cândido"), true);
  assertEquals(nomeDeveSerCompletado("Passageiro (calhau)", "Tayara Abreu Lima"), true);
  assertEquals(nomeDeveSerCompletado(null, "Ana Lima"), true);
  assertEquals(nomeDeveSerCompletado("Maria Silva", "Maria Silva"), false);
  assertEquals(nomeDeveSerCompletado("Maria Silva", "Joana Souza"), false);
  assertEquals(nomeDeveSerCompletado("Maria", "Maria Silva Santos"), true);
  assertEquals(nomeDeveSerCompletado("Ana", "Ana"), false);
  assertEquals(nomeDeveSerCompletado("Maria Silva", "Maria"), false); // novo precisa ser nome completo
});

Deno.test("costume: devolve por sentido o local de costume, sem nenhum valor", () => {
  const r = costumeParaFerramenta({
    sentido_sugerido: "volta",
    ida: {
      fonte: "historico",
      vezes: 4,
      route_point_code: "busca",
      route_point_name: "Buscar em Casa",
      neighborhood: "Prime Calhau",
      detail: "Quadra 3",
      dropoff_location: "Pirapemas",
    },
    volta: { fonte: "manual", route_point_code: "cantanhede", route_point_name: "Cantanhede", detail: "Rua do Sol" },
  });
  assertEquals(r.tem_endereco_de_costume, true);
  assertEquals(r.sentido_provavel, "volta");
  assertEquals(r.ida?.origem, "visto 4 vezes no histórico");
  assertEquals(r.ida?.codigo_do_ponto, "busca");
  assertEquals(r.ida?.bairro, "Prime Calhau");
  assertEquals(r.ida?.endereco_de_embarque, "Quadra 3");
  assertEquals(r.ida?.desembarque, "Pirapemas");
  assertEquals(r.volta?.origem, "fixado pela equipe");
  assertEquals(r.volta?.bairro, null);
  assertEquals(r.volta?.desembarque, null);
  // o resultado vira fonte da trava de números: não pode carregar preço
  assertEquals(/preco|valor|total/i.test(JSON.stringify(r)), false);
});

Deno.test("costume: uma viagem só vira 'última viagem'; sem costume avisa que não há", () => {
  const um = costumeParaFerramenta({
    ida: { fonte: "historico", vezes: 1, route_point_code: "rodoviaria" },
    volta: null,
  });
  assertEquals(um.ida?.origem, "última viagem do cliente");
  assertEquals(um.ida?.ponto, "rodoviaria");
  assertEquals(um.volta, null);
  assertEquals(um.sentido_provavel, null);

  const nada = costumeParaFerramenta({ ida: null, volta: null, sentido_sugerido: "sabado" });
  assertEquals(nada.tem_endereco_de_costume, false);
  assertEquals(nada.sentido_provavel, null);
  assertEquals(costumeParaFerramenta({}).tem_endereco_de_costume, false);
});

Deno.test("cache: o que varia fica depois do ponto de cache", () => {
  const blocos = blocosDoSistema(["REGRAS", "", "FATOS"], ["Agora são 14:32", "", "CLIENTE: Ana"]);
  assertEquals(blocos, [
    { type: "text", text: "REGRAS\n\nFATOS", cache_control: { type: "ephemeral", ttl: "1h" } },
    { type: "text", text: "Agora são 14:32\n\nCLIENTE: Ana" },
  ]);
});

Deno.test("cache: o bloco estável é idêntico para qualquer horário e cliente", () => {
  const manha = blocosDoSistema(["REGRAS"], ["Agora são 08:00", "CLIENTE: Ana"]);
  const tarde = blocosDoSistema(["REGRAS"], ["Agora são 17:45", "CLIENTE: João"]);
  assertEquals(manha[0], tarde[0]);
});

Deno.test("cache: sem conteúdo variável não manda bloco vazio (a API recusaria)", () => {
  assertEquals(blocosDoSistema(["REGRAS"], ["", ""]).length, 1);
});

Deno.test("uso: soma cada tipo de token e aguenta campos ausentes", () => {
  const um = somarUso(USO_ZERADO, {
    input_tokens: 100,
    output_tokens: 20,
    cache_creation_input_tokens: 11000,
    cache_read_input_tokens: 0,
  });
  const dois = somarUso(um, { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 11000 });
  assertEquals(dois, { entrada: 150, saida: 25, cacheEscrita: 11000, cacheLeitura: 11000 });
  assertEquals(somarUso(dois, undefined), dois);
  assertEquals(somarUso(dois, null), dois);
  assertEquals(USO_ZERADO, { entrada: 0, saida: 0, cacheEscrita: 0, cacheLeitura: 0 });
});

Deno.test("pedido: aceita dinheiro, pix e cartão; outra forma volta como erro", () => {
  const pedido = {
    data: "2026-11-10",
    direcao: "ida",
    ponto: "rodoviaria",
    quantidade: 1,
    desembarque: "Pirapemas",
    cliente_confirmou: true,
  };
  for (const forma of ["dinheiro", "pix", "cartao"] as const) {
    const r = validarPedidoDeReserva({ ...pedido, forma_pagamento: forma }, "2026-11-07");
    assertEquals(r.ok && r.pedido.formaPagamento, forma);
  }
  const ruim = validarPedidoDeReserva({ ...pedido, forma_pagamento: "cheque" }, "2026-11-07");
  assertEquals(ruim.ok ? [] : ruim.erros, ["forma_pagamento deve ser dinheiro, pix ou cartao"]);
});

const TRECHOS = [
  { origem: "Pirapemas", destino: "Miranda", price: 30 },
  { origem: "Vila Embratel", destino: "Matões do Norte", price: 70 },
  { origem: "Pirapemas", destino: "Jordoa", price: 80 },
];

Deno.test("trecho: compara onde sobe e onde desce, nos dois sentidos", () => {
  assertEquals(trechoDoPedido(["Pirapemas"], "Miranda do Norte", TRECHOS)?.price, 30);
  assertEquals(trechoDoPedido(["Miranda", null], "desço em Pirapemas", TRECHOS)?.price, 30);
  assertEquals(trechoDoPedido(["Buscar em Casa", "Vila Embratel"], "Matões", TRECHOS)?.price, 70);
  assertEquals(trechoDoPedido(["Pirapemas"], "Jordoa, Rua 7", TRECHOS)?.price, 80);
});

Deno.test("trecho: sem os dois lados na tabela, não há trecho", () => {
  assertEquals(trechoDoPedido(["Cantanhede"], "Miranda", TRECHOS), null);
  assertEquals(trechoDoPedido(["Pirapemas"], "Cohama", TRECHOS), null);
  assertEquals(trechoDoPedido(["Pirapemas"], null, TRECHOS), null);
  assertEquals(trechoDoPedido([], "Miranda", TRECHOS), null);
  assertEquals(trechoDoPedido(["Pirapemas"], "Mira", TRECHOS), null);
});

Deno.test("trecho: palavra solta não vale, e o mais específico vence", () => {
  assertEquals(trechoDoPedido(["Pirapemas"], "Mirandinha", TRECHOS), null);
  const t = [
    { origem: "Pirapemas", destino: "Vila", price: 10 },
    { origem: "Pirapemas", destino: "Vila Nova", price: 20 },
  ];
  assertEquals(trechoDoPedido(["Pirapemas"], "Vila Nova", t)?.price, 20);
});

Deno.test("bairro da tabela: acha pelo nome dentro do texto; o mais longo vence", () => {
  const tabela = [
    { neighborhood: "Anil", price: 80 },
    { neighborhood: "Cruzeiro do Anil", price: 85 },
    { neighborhood: "Cohatrac", price: 80 },
  ];
  assertEquals(bairroDaTabela("Cohatrac Condomínio Mazil", tabela)?.neighborhood, "Cohatrac");
  assertEquals(bairroDaTabela("cruzeiro do anil", tabela)?.price, 85);
  assertEquals(bairroDaTabela("Maiobão", tabela), null);
  assertEquals(bairroDaTabela("Coroadinho", [{ neighborhood: "Coroado" }]), null);
  assertEquals(bairroDaTabela(null, tabela), null);
});


// 2026-11-10 é terça; 2026-11-09 é segunda. São Luís = UTC-3.
const em = (data: string, hora: string) => new Date(`${data}T${hora}:00-03:00`);
const andamento = (direcao: "ida" | "volta", hora: string, textos: (string | null)[], data = "2026-11-10") =>
  andamentoPeloHorario({ cronograma: CRONOGRAMA_PADRAO, direcao, data, agora: em("2026-11-10", hora), textos, ajusteSegundaHoras: 1 });

Deno.test("andamento: o exemplo do dono (Pirapemas, 12:10) é em rota e logo passa", () => {
  const r = andamento("volta", "12:10", ["Rua da Floresta, Pirapemas", "Pirapemas"]);
  assertEquals(r.situacao, "em_rota_passando");
  assertEquals(r.lugar, "Pirapemas");
  assertEquals(r.janela, { de: "12:00", ate: "13:00" });
  assertEquals(r.chegada_prevista, { de: "16:30", ate: "17:00" });
  assertEquals(r.agora, "12:10");
});

Deno.test("andamento: cada momento da volta para quem embarca em Matões", () => {
  const matoes = ["Matões", "Cantanhede"];
  assertEquals(andamento("volta", "11:00", matoes).situacao, "ainda_nao_saiu");
  assertEquals(andamento("volta", "12:00", matoes).situacao, "em_rota_a_caminho");
  assertEquals(andamento("volta", "13:59", matoes).situacao, "em_rota_a_caminho");
  assertEquals(andamento("volta", "14:00", matoes).situacao, "em_rota_passando");
  assertEquals(andamento("volta", "15:30", matoes).situacao, "em_rota_passando");
  assertEquals(andamento("volta", "15:31", matoes).situacao, "passou_do_previsto");
  assertEquals(andamento("volta", "17:59", matoes).situacao, "passou_do_previsto");
  assertEquals(andamento("volta", "18:01", matoes).situacao, "viagem_encerrada");
  assertEquals(andamento("volta", "14:00", matoes).janela, { de: "14:00", ate: "15:00" });
});

Deno.test("andamento: janela com fim dito pelo dono e último ponto sem próximo", () => {
  assertEquals(andamento("volta", "15:40", ["Bacabeira"]).janela, { de: "15:30", ate: "16:00" });
  assertEquals(andamento("ida", "09:00", ["cantanhede"]).janela, { de: "09:00", ate: "10:00" });
});

Deno.test("andamento: a ida da segunda sai 1 hora mais cedo; a volta não", () => {
  const ida = andamentoPeloHorario({
    cronograma: CRONOGRAMA_PADRAO,
    direcao: "ida",
    data: "2026-11-09",
    agora: em("2026-11-09", "04:30"),
    textos: ["busca"],
    ajusteSegundaHoras: 1,
  });
  assertEquals(ida.janela, { de: "04:00", ate: "04:40" });
  assertEquals(ida.situacao, "em_rota_passando");
  assertEquals(ida.chegada_prevista, { de: "08:00", ate: "08:00" });
  const volta = andamentoPeloHorario({
    cronograma: CRONOGRAMA_PADRAO,
    direcao: "volta",
    data: "2026-11-09",
    agora: em("2026-11-09", "11:30"),
    textos: ["Pirapemas"],
    ajusteSegundaHoras: 1,
  });
  assertEquals(volta.janela, { de: "12:00", ate: "13:00" });
  assertEquals(volta.situacao, "ainda_nao_saiu");
});

Deno.test("andamento: outro dia, lugar desconhecido e lista de horários", () => {
  assertEquals(andamento("ida", "05:10", ["busca"], "2026-11-11").situacao, "programada");
  assertEquals(andamento("ida", "05:10", ["busca"], "2026-11-09").situacao, "viagem_encerrada");
  const semLugar = andamento("volta", "12:30", ["Pindaré"]);
  assertEquals(semLugar.lugar, null);
  assertEquals(semLugar.janela, null);
  assertEquals(semLugar.situacao, "em_rota_a_caminho");
  assertEquals(andamento("volta", "17:30", [null]).situacao, "viagem_encerrada");
  assertEquals(semLugar.horarios[0], "Pirapemas: a partir de 12:00");
  assertEquals(semLugar.horarios.at(-1), "São Luís (chegada): 16:30 às 17:00");
});

Deno.test("lugar no cronograma: endereço primeiro, palavra inteira, apelidos", () => {
  const volta = CRONOGRAMA_PADRAO.volta;
  assertEquals(lugarNoCronograma(volta, ["Rua X, Miranda", "Cantanhede"])?.lugar, "Miranda do Norte");
  assertEquals(lugarNoCronograma(volta, [null, "", "cantanhede"])?.lugar, "Cantanhede");
  assertEquals(lugarNoCronograma(volta, ["Mirandinha"]), null);
  assertEquals(lugarNoCronograma(CRONOGRAMA_PADRAO.ida, ["postocarone"])?.lugar, "Posto Carone");
});

Deno.test("cronograma salvo: só vale se bem formado, por sentido", () => {
  const ida = [{ lugar: "Rodoviária", de: "05:00" }];
  assertEquals(cronogramaValido({ ida }).ida, ida);
  assertEquals(cronogramaValido({ ida }).volta, CRONOGRAMA_PADRAO.volta);
  assertEquals(cronogramaValido({ ida: [{ lugar: "X", de: "5h" }] }).ida, CRONOGRAMA_PADRAO.ida);
  assertEquals(cronogramaValido({ ida: [{ lugar: "Rodoviária", de: "05:00", ate: "25:00" }] }).ida, CRONOGRAMA_PADRAO.ida);
  assertEquals(cronogramaValido({ volta: [] }).volta, CRONOGRAMA_PADRAO.volta);
  assertEquals(cronogramaValido(null), CRONOGRAMA_PADRAO);
});

Deno.test("cronograma em texto: os dois sentidos e o aviso da segunda", () => {
  const t = cronogramaParaTexto(CRONOGRAMA_PADRAO, 1);
  assertStringIncludes(t, "Pirapemas a partir de 12:00");
  assertStringIncludes(t, "Bacabeira de 15:30 às 16:00");
  assertStringIncludes(t, "a ida sai 1 hora(s) mais cedo");
  assertEquals(cronogramaParaTexto(CRONOGRAMA_PADRAO).includes("segunda"), false);
});

const LOCAIS_OUTROS = [{ local: "Aeroporto", price: 70 }];

Deno.test("preço de Outros: embarque dentro do aeroporto usa o preço próprio (issue #263)", () => {
  for (const t of ["Aeroporto de São Luís", "no aeroporto", "AEROPORTO, saguão", "terminal do aeroporto"]) {
    assertEquals(precoDoLocalDeOutros(t, LOCAIS_OUTROS), 70, t);
  }
});

Deno.test("preço de Outros: 'retorno do aeroporto' NÃO é o aeroporto", () => {
  for (const t of ["Retorno do aeroporto", "no retorno perto do aeroporto", "retorno"]) {
    assertEquals(precoDoLocalDeOutros(t, LOCAIS_OUTROS), null, t);
  }
});

Deno.test("preço de Outros: local sem preço próprio, vazio ou valor inválido → null", () => {
  assertEquals(precoDoLocalDeOutros("BR — Maracanã", LOCAIS_OUTROS), null);
  assertEquals(precoDoLocalDeOutros("", LOCAIS_OUTROS), null);
  assertEquals(precoDoLocalDeOutros(null, LOCAIS_OUTROS), null);
  assertEquals(precoDoLocalDeOutros("aeroportos", LOCAIS_OUTROS), null);
  assertEquals(precoDoLocalDeOutros("aeroporto", [{ local: "Aeroporto", price: "x" }]), null);
});

Deno.test("preço de Outros: o local mais específico vence", () => {
  const locais = [{ local: "Aeroporto", price: 70 }, { local: "Aeroporto Hangar", price: 90 }];
  assertEquals(precoDoLocalDeOutros("aeroporto hangar 2", locais), 90);
  assertEquals(precoDoLocalDeOutros("aeroporto", locais), 70);
});

Deno.test("bairroPorApelido: condomínio citado vira o bairro da memória (issue #270)", () => {
  const memoria = [
    { apelido: "Residencial Colinas", bairro: "Turu", confirmado: true },
    { apelido: "Colinas", bairro: "Cohama", confirmado: false },
    { apelido: "Vila Palmeira", bairro: "Vila Palmeira" },
  ];
  assertEquals(bairroPorApelido("residencial colinas, bloco 3 apto 201", memoria), "Turu");
  assertEquals(bairroPorApelido("Residêncial Colinas", memoria), "Turu");
  // confirmado vence o não confirmado, mesmo mais curto do lado não confirmado
  assertEquals(bairroPorApelido("Colinas", [{ apelido: "Colinas", bairro: "Turu", confirmado: true }, ...memoria.slice(1)]), "Turu");
  assertEquals(bairroPorApelido("perto do colinas", memoria), "Cohama");
  // palavra inteira: "Colinasx" não é "Colinas"
  assertEquals(bairroPorApelido("Colinasx", memoria), null);
  assertEquals(bairroPorApelido("", memoria), null);
  assertEquals(bairroPorApelido(null, memoria), null);
});

Deno.test("#297: bairro pelos lugares de São Luís — confirmado vence, dúvida não chuta", async () => {
  const { bairroPelosLugares } = await import("./agentePuro.ts");
  const l = (bairro: string, ocorrencias: number, confirmado = false) =>
    ({ bairro, lugar: `Lugar ${bairro}`, tipo: "referencia", ocorrencias, confirmado, fonte: "reservas" });
  assertEquals(bairroPelosLugares([]), null);
  assertEquals(bairroPelosLugares([l("Estrada da Maioba", 1)])?.bairro, "Estrada da Maioba");
  assertEquals(bairroPelosLugares([l("Turu", 3), l("Cohatrac", 1)])?.bairro, "Turu");
  assertEquals(bairroPelosLugares([l("Turu", 2), l("Cohatrac", 2)]), null);
  assertEquals(bairroPelosLugares([l("Turu", 1, true), l("Cohatrac", 5)])?.bairro, "Turu");
  assertEquals(bairroPelosLugares([l("Turu", 1, true), l("Cohatrac", 1, true)]), null);
  assertEquals(bairroPelosLugares([l("Turu", 0)]), null);
});

Deno.test("#297 regressão: 'Estrada da Maioba' escrita no endereço vence o bairro chutado", async () => {
  const { bairroEscritoNoEndereco } = await import("./agentePuro.ts");
  const tabela = [{ neighborhood: "Alto do Turu" }, { neighborhood: "Estrada da Maioba" }, { neighborhood: "Turu" }, { neighborhood: "Cohatrac" }];
  const endereco = "Condomínio Belleville Residence, Estrada da Maioba, bloco C3 apartamento 12";
  // o leitor chutou Alto do Turu; o cliente escreveu Estrada da Maioba
  assertEquals(bairroEscritoNoEndereco("Alto do Turu", endereco, "moro no cond belleville na estrada da maioba", tabela)?.neighborhood, "Estrada da Maioba");
  // sem bairro nenhum: o escrito
  assertEquals(bairroEscritoNoEndereco(null, "Cond. Jardim di Napoli, Estrada da Maioba", "", tabela)?.neighborhood, "Estrada da Maioba");
  // o cliente disse o bairro: fica o dele
  assertEquals(bairroEscritoNoEndereco("Cohatrac", "Rua do Turu, 12", "sou do cohatrac, rua do turu", tabela), null);
  // já é o mesmo
  assertEquals(bairroEscritoNoEndereco("Estrada da Maioba", endereco, "", tabela), null);
  // "Rua do Turu" não troca o bairro escolhido (nome de uma palavra só)
  assertEquals(bairroEscritoNoEndereco("Cohatrac", "Rua do Turu, 12", "", tabela), null);
  assertEquals(bairroEscritoNoEndereco(null, "Rua 5, Turu", "", tabela)?.neighborhood, "Turu");
  // endereço sem bairro da tabela
  assertEquals(bairroEscritoNoEndereco("Turu", "Residencial Colinas, rua 7", "", tabela), null);
});

Deno.test("#326: trecho de R$ 50+ não pede confirmação; abaixo, só em dia cheio", async () => {
  const { trechoPrecisaDeConfirmacao, regraDoTrecho } = await import("./agentePuro.ts");
  assertEquals(trechoPrecisaDeConfirmacao({ preco: 50, vagasDepois: 0 }).pendente, false); // São Luís–Matões
  assertEquals(trechoPrecisaDeConfirmacao({ preco: 60, vagasDepois: 1 }).pendente, false);
  assertEquals(trechoPrecisaDeConfirmacao({ preco: 30, vagasDepois: 15 }).pendente, false); // Pirapemas–Miranda com vaga
  const cheio = trechoPrecisaDeConfirmacao({ preco: 30, vagasDepois: 4 });
  assertEquals(cheio.pendente, true);
  assertEquals(cheio.motivo?.includes("dia cheio"), true);
  assertEquals(trechoPrecisaDeConfirmacao({ preco: 30, vagasDepois: null }).pendente, true);
  assertEquals(trechoPrecisaDeConfirmacao({ preco: null, vagasDepois: 20 }).pendente, true);
  assertEquals(trechoPrecisaDeConfirmacao({ preco: 40, vagasDepois: 6, vagasMinimas: 5 }).pendente, false);
  assertEquals(regraDoTrecho(null), { valorMinimo: 50, vagasMinimas: 10 });
  assertEquals(regraDoTrecho({ valor_minimo: 45, vagas_minimas: "8" }), { valorMinimo: 45, vagasMinimas: 8 });
  assertEquals(regraDoTrecho({ valor_minimo: -1 }), { valorMinimo: 50, vagasMinimas: 10 });
});

Deno.test("#330: bairro cadastrado sem preço nunca vira R$ 0", async () => {
  const { precoDoBairroCadastrado } = await import("./agentePuro.ts");
  assertEquals(precoDoBairroCadastrado({ neighborhood: "Turu", price: 80 }), { ok: true, preco: 80 });
  assertEquals(precoDoBairroCadastrado({ neighborhood: "Turu", price: "90.00" }), { ok: true, preco: 90 });
  for (const price of [null, undefined, "", 0, "0"]) {
    const r = precoDoBairroCadastrado({ neighborhood: "Planalto Pingão", price });
    assertEquals(r.ok, false, String(price));
    if (!r.ok) assertEquals(r.erro.codigo, "BAIRRO_SEM_PRECO");
  }
});

Deno.test("#341: rua com nome de cidade não pega o valor do trecho da cidade", () => {
  const trechos = [{ origem: "Santa Rita", destino: "Cantanhede", price: 30 }, { origem: "São Luís", destino: "Cantanhede", price: 60 }];
  assertEquals(trechoDoPedido(["Rua Santa Rita de Cássia, nº 28 - Vila Isabel"], "Cantanhede", trechos), null);
  assertEquals(trechoDoPedido(["Santa Rita, perto do posto"], "Cantanhede", trechos)?.price, 30);
});

Deno.test("#349: a Volta cobra pelo lugar onde deixamos o cliente", async () => {
  const { comoCobrarAVolta } = await import("./agentePuro.ts");
  assertEquals(comoCobrarAVolta("Rodoviária"), { tipo: "ponto", code: "rodoviaria" });
  assertEquals(comoCobrarAVolta("Rodoviária, São Luís"), { tipo: "ponto", code: "rodoviaria" });
  assertEquals(comoCobrarAVolta("no retorno"), { tipo: "ponto", code: "retorno" });
  assertEquals(comoCobrarAVolta("Posto Carone"), { tipo: "ponto", code: "postocarone" });
  assertEquals(comoCobrarAVolta("Aeroporto de São Luís"), { tipo: "outro" });
  assertEquals(comoCobrarAVolta("na BR, Maracanã"), { tipo: "outro" });
  assertEquals(comoCobrarAVolta("2 no Santo Antônio; 2 na Estrada da Maioba")?.tipo, "bairro");
  assertEquals(comoCobrarAVolta("Cohatrac, Rua 7"), { tipo: "bairro", texto: "Cohatrac, Rua 7" });
  assertEquals(comoCobrarAVolta("Em casa (bairro)"), null);
  assertEquals(comoCobrarAVolta("São Luís"), null);
  assertEquals(comoCobrarAVolta(""), null);
  assertEquals(comoCobrarAVolta(null), null);
});

Deno.test("perguntaSemResposta: só a dúvida que faltou conhecimento entra na lista (issue #358)", () => {
  assertEquals(perguntaSemResposta("  Posso levar meu gatinho?  "), "Posso levar meu gatinho?");
  assertEquals(perguntaSemResposta(undefined), null); // transferência por regra: nada
  assertEquals(perguntaSemResposta(""), null);
  assertEquals(perguntaSemResposta("???"), null);
  assertEquals(perguntaSemResposta("98900000002"), null);
  assertEquals(perguntaSemResposta("x".repeat(600))?.length, 500);
});

Deno.test("#494: bairro como está na tabela", async () => {
  const { bairroComoNaTabela } = await import("./agentePuro.ts");
  const tabela = ["Aurora", "Cohatrac", "Novo Cohatrac", "Planalto Turu", "Turu", "Cohatrac I"].map((neighborhood) => ({ neighborhood }));
  // o nome inteiro que o cliente escreveu fica (o preço já sai pelo da tabela)
  assertEquals(bairroComoNaTabela("Novo Aurora", "Av. 02 casa 2", tabela), null);
  assertEquals(bairroComoNaTabela("Jardim Turu", "Rua 1", tabela), null);
  assertEquals(bairroComoNaTabela("Cohatrac", "Condomínio Village Reserva, Cohatrac novo", tabela), "Novo Cohatrac");
  assertEquals(bairroComoNaTabela("Cohatrac Condomínio Marsil", null, tabela), null);
  // já está igual, ou não está na tabela
  assertEquals(bairroComoNaTabela("Turu", "Rua 5", tabela), null);
  assertEquals(bairroComoNaTabela("Jardim Tal", null, tabela), null);
  // "Turu, Planalto Vinhais" não é "Planalto Turu"
  assertEquals(bairroComoNaTabela("Turu", "Turu, Planalto Vinhais", tabela), null);
  assertEquals(bairroComoNaTabela(null, "Cohatrac novo", tabela), null);
});

const fala = (quem: "cliente" | "bot" | "equipe", texto: string, min: number) => ({ quem, texto, em: new Date(Date.UTC(2026, 10, 23, 10, min)).toISOString() });

Deno.test("#504 cortesia: 'ok'/'obrigado'/👍 depois de uma resposta sem pergunta não chama o modelo", () => {
  const feito = fala("bot", "Reserva confirmada! Ida amanhã às 05:40 da Rodoviária.", 0);
  for (const t of ["ok", "Obrigado!", "valeu 🙏", "👍", "👍🏽", "tá bom", "Ok obrigada", "amém", "beleza, até amanhã"]) {
    assertEquals(soCortesiaSemPergunta([feito, fala("cliente", t, 1)]), true, t);
  }
  // várias seguidas, todas de cortesia
  assertEquals(soCortesiaSemPergunta([feito, fala("cliente", "ok", 1), fala("cliente", "obrigado", 2)]), true);
});

Deno.test("#504 cortesia: 'ok' depois de uma pergunta é resposta e vai para o modelo", () => {
  const pergunta = fala("bot", "Resumo: Ida amanhã, 2 passagens. Posso confirmar?", 0);
  assertEquals(soCortesiaSemPergunta([pergunta, fala("cliente", "ok", 1)]), false);
  assertEquals(soCortesiaSemPergunta([fala("bot", "Pode ser às 5h? 🙂", 0), fala("cliente", "👍", 1)]), false);
});

Deno.test("#504 cortesia: pedido, número, cumprimento, áudio ou conversa nova vão para o modelo", () => {
  const feito = fala("bot", "Reserva confirmada!", 0);
  for (const t of ["2", "ok, e a volta?", "Bom dia", "boa tarde", "obrigado, quero mais uma", "[áudio: quero ir amanhã]", "[anexo sem texto]", ""]) {
    assertEquals(soCortesiaSemPergunta([feito, fala("cliente", t, 1)]), false, t);
  }
  // sem nada antes (primeira mensagem) ou a última não é do cliente
  assertEquals(soCortesiaSemPergunta([fala("cliente", "ok", 1)]), false);
  assertEquals(soCortesiaSemPergunta([fala("cliente", "ok", 1), fala("bot", "Reserva confirmada!", 2)]), false);
});

Deno.test("#524: dizer que cancelou ou reservou exige a ferramenta; dizer que avisou a equipe, o aviso", async () => {
  const { problemasDaResposta } = await import("./agentePuro.ts");
  const so = { mexeuEmReserva: false, consultouReservas: true, avisouEquipe: true };
  const n = (t: string, e: typeof so = so) => problemasDaResposta(t, [], e).length;
  assertEquals(n("Tudo bem. Cancelei as passagens de amanhã."), 1);
  assertEquals(n("Sua passagem de segunda-feira ficou desmarcada."), 1);
  assertEquals(n("Pronto, reservei sua vaga!") >= 1, true);
  assertEquals(n("Avisei a equipe para tirar você da lista."), 0);
  assertEquals(n("Ainda não reservei sua vaga, posso confirmar?"), 0);
  assertEquals(n("Sua reserva está confirmada para amanhã."), 0);
  assertEquals(n("Já avisei a equipe.", { ...so, avisouEquipe: false }), 1);
  assertEquals(n("Vou pedir para um atendente confirmar o valor e te passar.", { ...so, avisouEquipe: false }), 1);
  assertEquals(n("Vou pedir para um atendente confirmar o valor e te passar."), 0);
  assertEquals(n("Cancelei sua passagem de amanhã.", { ...so, mexeuEmReserva: true }), 0);
});

Deno.test("#524: horário de um dia só com os horários daquele dia consultados", async () => {
  const { problemasDaResposta } = await import("./agentePuro.ts");
  const n = (t: string, consultouHorario: boolean) =>
    problemasDaResposta(t, [t], { mexeuEmReserva: false, consultouReservas: true, consultouHorario }).length;
  assertEquals(n("Hoje a saída da Rodoviária é a partir das 5h, porque na segunda sai mais cedo.", false), 1);
  assertEquals(n("Amanhã, terça, passamos às 5:40.", false), 1);
  assertEquals(n("Amanhã, terça, passamos às 5:40.", true), 0);
  assertEquals(n("Amanhã temos vaga sim.", false), 0);
  assertEquals(n("A van sai do Retorno a partir das 6h.", false), 0);
});

Deno.test("histórico do atendente: mensagem longa inteira e limite por conversa", () => {
  const longa = m("cliente", "a".repeat(3000), "2026-11-03T12:00:00Z");
  assertEquals(formatarHistorico([longa]).includes("a".repeat(3000)), true);
  const antiga = m("cliente", "velha " + "b".repeat(200), "2026-11-03T11:00:00Z");
  assertEquals(formatarHistorico([antiga, longa], 40, undefined, 3100).includes("velha"), false);
  assertStringIncludes(formatarHistorico([antiga, longa], 40, undefined, 100), "a".repeat(3000));
});

Deno.test("última pergunta da empresa e lições do assunto", () => {
  const h = [m("equipe", "Qual o bairro?", "2026-11-03T12:00:00Z"), m("cliente", "Cohab?", "2026-11-03T12:01:00Z")];
  assertEquals(ultimaPerguntaDaEmpresa(h), "Qual o bairro?");
  const licoes = [
    { tipo: "situacao", titulo: "Encomenda", texto: "perguntar o que é a encomenda" },
    { tipo: "situacao", titulo: "Criança", texto: "criança de colo" },
  ];
  assertEquals(licoesRelevantes(licoes, "quero mandar uma encomenda", ""), [licoes[0]]);
  assertEquals(licoesRelevantes(licoes, "quero mandar uma encomenda", "- Encomenda: perguntar o que é a encomenda"), []);
});

Deno.test("apelidosOrfaos: só avisa quando o bairro de destino não está na tabela", () => {
  const ap = [{ apelido: "Terminal X", bairro: "Distrito Y" }, { apelido: "Outro", bairro: "Turu" }];
  assertEquals(apelidosOrfaos("Distrito Y", ["Turu"], ap), ["Terminal X"]);
  assertEquals(apelidosOrfaos("Turu", ["Turu"], ap), null);
});

Deno.test("bairroDeFonteIncerta: internet e localização perguntam, o resto afirma (#823)", async () => {
  const { bairroDeFonteIncerta } = await import("./agentePuro.ts");
  assertEquals(bairroDeFonteIncerta("internet"), true);
  assertEquals(bairroDeFonteIncerta("localizacao"), true);
  assertEquals(bairroDeFonteIncerta("memoria_nao_confirmada"), true);
  assertEquals(bairroDeFonteIncerta("memoria"), false);
  assertEquals(bairroDeFonteIncerta("lugares"), false);
  assertEquals(bairroDeFonteIncerta(undefined), false);
});
