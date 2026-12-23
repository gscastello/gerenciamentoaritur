import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  blocoDeLicoes,
  blocoDoCliente,
  conteudoAtualizadoValido,
  deveAprender,
  mascararDados,
  montarTranscricoes,
  normalizarTitulo,
  pontuacaoDaLicao,
  licoesQueValem,
  modoDaTrava,
  statusInicial,
  validarSugestoesDePreco,
  validarLicoesNovas,
  validarNotasDeClientes,
  type LicaoGuardada,
  type Observacao,
} from "./aprendizado.ts";

Deno.test("mascara telefone, e-mail e link", () => {
  assertEquals(mascararDados("me liga 98 99999-8888 ok"), "me liga [telefone] ok");
  assertEquals(mascararDados("+55 (98) 98101-2388"), "[telefone]");
  assertEquals(mascararDados("maria@exemplo.com.br"), "[email]");
  assertEquals(mascararDados("veja https://site.com/x?y=1 agora"), "veja [link] agora");
});

Deno.test("não mascara números curtos (quantidade, hora, valor)", () => {
  assertEquals(mascararDados("2 passagens às 6h por R$ 80,00"), "2 passagens às 6h por R$ 80,00");
});

const obs = (conv: number, author: Observacao["author"], content: string, t: string): Observacao => ({
  chatwoot_conversation_id: conv,
  author,
  content,
  created_at: t,
});

Deno.test("transcrição agrupa por conversa, ordena no tempo e rotula quem falou", () => {
  const t = montarTranscricoes([
    obs(1, "equipe", "Qual o endereço?", "2026-10-28T10:01:00Z"),
    obs(1, "cliente", "quero ir amanhã, 98999998888", "2026-10-28T10:00:00Z"),
    obs(2, "cliente", "bom dia", "2026-10-28T09:00:00Z"),
    obs(1, "bot_rascunho", "Qual o endereço de embarque?", "2026-10-28T10:01:30Z"),
  ]);
  assertEquals(t.length, 2);
  const c1 = t.find((x) => x.conversa === 1)!;
  assertEquals(c1.texto.split("\n"), [
    "CLIENTE: quero ir amanhã, [telefone]",
    "ATENDENTE: Qual o endereço?",
  ]);
});

Deno.test("transcrição: o bot aprende só com o atendente, nunca com o que ele mesmo escreveu", () => {
  const t = montarTranscricoes([
    obs(1, "bot_rascunho", "1 - Ida 2 - Volta. Responda com o número da opção.", "2026-10-28T10:00:00Z"),
    obs(1, "bot", "Oi! Como posso ajudar?", "2026-10-28T10:00:30Z"),
    obs(1, "equipe", "Bom dia, é ida ou volta?", "2026-10-28T10:01:00Z"),
    obs(2, "bot_rascunho", "Para qual data?", "2026-10-28T11:00:00Z"),
  ]);
  assertEquals(t.length, 1);
  assertEquals(t[0].texto, "ATENDENTE: Bom dia, é ida ou volta?");
});

Deno.test("transcrição respeita o limite de tamanho e de conversas", () => {
  const muitas = Array.from({ length: 5 }, (_, i) => obs(i + 1, "cliente", "oi", `2026-10-28T10:0${i}:00Z`));
  assertEquals(montarTranscricoes(muitas, { maxConversas: 3 }).length, 3);
  const longa = [obs(1, "cliente", "a".repeat(300), "2026-10-28T10:00:00Z"), obs(1, "cliente", "b".repeat(300), "2026-10-28T10:01:00Z")];
  const [c] = montarTranscricoes(longa, { maxCharsPorConversa: 400 });
  assertEquals(c.texto.includes("bbb"), false);
});

Deno.test("fato e negócio nascem proposta; situação com número também; o resto nasce ativa", () => {
  assertEquals(statusInicial("fato"), "proposta");
  assertEquals(statusInicial("negocio"), "proposta");
  assertEquals(statusInicial("operacao", "Na rodoviária, a van fica na primeira plataforma."), "ativa");
  assertEquals(statusInicial("operacao", "Sai 12h de Pirapemas e chega em São Luís por volta das 17h."), "ativa");
  assertEquals(statusInicial("operacao", "O trecho até Miranda fica R$ 30."), "proposta");
  assertEquals(statusInicial("operacao", "O trecho até Miranda fica 30 reais."), "proposta");
  assertEquals(statusInicial("situacao", "Se pedem desconto, o atendente diz que não há."), "ativa");
  assertEquals(statusInicial("situacao", "Se pedem desconto, o atendente faz por R$ 10."), "proposta");
  assertEquals(statusInicial("linguagem_cliente"), "ativa");
  assertEquals(statusInicial("estilo_atendente"), "ativa");
  assertEquals(statusInicial("fluxo_agendamento"), "ativa");
});

Deno.test("normaliza título (acentos, caixa, pontuação)", () => {
  assertEquals(normalizarTitulo("  Pedido de 'Retorno'!  "), "pedido de retorno");
  assertEquals(normalizarTitulo("Endereço"), "endereco");
});

Deno.test("valida lições: tipo, tamanhos, dado pessoal e repetidas", () => {
  const ok = { kind: "linguagem_cliente", title: "Pedem 'pra amanhã cedo'", content: "Dizem 'pra amanhã cedo' querendo a viagem do dia seguinte de manhã." };
  const r = validarLicoesNovas(
    [
      ok,
      { ...ok }, // repetida no lote
      { kind: "inventado", title: "Tipo ruim", content: "conteúdo suficientemente longo" },
      { kind: "fato", title: "Curto", content: "x" },
      { kind: "fato", title: "Tem telefone", content: "Ligue para 98 99999-8888 para combinar." },
      { kind: "fato", title: "Tem marca", content: "Falar com [telefone] da central de vendas." },
      { kind: "estilo_atendente", title: "Já existia", content: "Cumprimenta com bom dia e pergunta o destino." },
    ],
    [{ kind: "estilo_atendente", title: "já existia" }],
  );
  assertEquals(r.length, 1);
  assertEquals(r[0].title, "Pedem 'pra amanhã cedo'");
});

Deno.test("entrada que não é lista vira lista vazia", () => {
  assertEquals(validarLicoesNovas(undefined), []);
  assertEquals(validarLicoesNovas("x"), []);
});

Deno.test("atualização válida precisa de texto no tamanho e sem dado pessoal", () => {
  assertEquals(conteudoAtualizadoValido("  Texto novo com tamanho bom.  "), "Texto novo com tamanho bom.");
  assertEquals(conteudoAtualizadoValido("curto"), null);
  assertEquals(conteudoAtualizadoValido("Ligue 98 99999-8888 agora mesmo ok"), null);
  assertEquals(conteudoAtualizadoValido(undefined), null);
});

Deno.test("bloco do prompt: tipos pedidos, mais vistas primeiro, com limite", () => {
  const licoes: LicaoGuardada[] = [
    { id: "1", kind: "linguagem_cliente", title: "Rara", content: "Aparece pouco nas conversas.", evidence_count: 1 },
    { id: "2", kind: "linguagem_cliente", title: "Comum", content: "Aparece muito nas conversas.", evidence_count: 9 },
    { id: "3", kind: "estilo_atendente", title: "Tom", content: "Cumprimenta e pergunta o destino.", evidence_count: 4 },
  ];
  const bloco = blocoDeLicoes(licoes, ["linguagem_cliente"]);
  assertStringIncludes(bloco, "COMO OS CLIENTES COSTUMAM ESCREVER:");
  assertEquals(bloco.indexOf("Comum") < bloco.indexOf("Rara"), true);
  assertEquals(bloco.includes("Tom"), false);
  assertEquals(blocoDeLicoes(licoes, ["fato"]), "");
  assertEquals(blocoDeLicoes(licoes, ["linguagem_cliente"], { maxChars: 40 }).includes("Rara"), false);
});

Deno.test("bloco do prompt: o limite é dividido e nenhum tipo fica sem lição", () => {
  const licao = (id: string, kind: LicaoGuardada["kind"], evidence_count: number): LicaoGuardada => ({
    id,
    kind,
    evidence_count,
    title: `L${id}`,
    content: "x".repeat(96),
  });
  const licoes = [
    ...["1", "2", "3", "4", "5"].map((id) => licao(id, "estilo_atendente", 50)),
    licao("6", "situacao", 1),
  ];
  const bloco = blocoDeLicoes(licoes, ["estilo_atendente", "situacao"], { maxChars: 420 });
  assertStringIncludes(bloco, "L6:");
  assertEquals((bloco.match(/- L/g) ?? []).length, 3);
});

Deno.test("bloco do prompt: o que um tipo não usa passa para o seguinte", () => {
  const licoes: LicaoGuardada[] = [
    { id: "1", kind: "situacao", title: "A", content: "x".repeat(150), evidence_count: 3 },
    { id: "2", kind: "situacao", title: "B", content: "y".repeat(150), evidence_count: 2 },
  ];
  // sem nenhuma lição de estilo, a situação fica com o limite inteiro
  const bloco = blocoDeLicoes(licoes, ["estilo_atendente", "situacao"], { maxChars: 320 });
  assertEquals((bloco.match(/^- /gm) ?? []).length, 2);
  assertEquals(blocoDeLicoes(licoes, ["estilo_atendente", "situacao"], { maxChars: 200 }).includes("yyy"), false);
});

Deno.test("bloco do prompt traz negócio e situação com os títulos certos", () => {
  const licoes: LicaoGuardada[] = [
    { id: "1", kind: "negocio", title: "Busca em casa", content: "A van passa nas casas antes de seguir viagem.", evidence_count: 2 },
    { id: "2", kind: "situacao", title: "Pedem desconto", content: "O atendente explica que o valor é fixo.", evidence_count: 3 },
  ];
  assertStringIncludes(blocoDeLicoes(licoes, ["negocio"]), "COMO A EMPRESA FUNCIONA (aprovado pelo dono):");
  assertStringIncludes(blocoDeLicoes(licoes, ["situacao"]), "O QUE RESPONDER EM CADA SITUAÇÃO");
});

Deno.test("anotações de clientes: só de conversas conhecidas, sem dado pessoal, uma por cliente", () => {
  const mapa = new Map([
    [1, "cli-a"],
    [2, "cli-b"],
  ]);
  const r = validarNotasDeClientes(
    [
      { conversa: 1, resumo: "Costuma embarcar na Rodoviária, às sextas, com duas pessoas." },
      { conversa: 1, resumo: "Outra anotação repetida para o mesmo cliente." },
      { conversa: 2, resumo: "Liga no 98 99999-8888 sempre que atrasa." },
      { conversa: 9, resumo: "Conversa que não existe no lote lido." },
      { conversa: 2, resumo: "curta" },
    ],
    mapa,
  );
  assertEquals(r, [{ customerId: "cli-a", notes: "Costuma embarcar na Rodoviária, às sextas, com duas pessoas." }]);
  assertEquals(validarNotasDeClientes("nada", mapa), []);
});

Deno.test("bloco do cliente: vazio sem anotação, com aviso de confirmar quando há", () => {
  assertEquals(blocoDoCliente(null), "");
  assertEquals(blocoDoCliente("   "), "");
  assertStringIncludes(blocoDoCliente("Costuma ir na Rodoviária."), "nunca presuma");
});

Deno.test("aprende com bastante material, ou com pouco material esperando há mais de um dia", () => {
  const agora = new Date("2026-10-30T12:00:00Z");
  assertEquals(deveAprender({ pendentes: 25, maisAntigaEm: "2026-10-30T11:00:00Z", agora }), true);
  assertEquals(deveAprender({ pendentes: 5, maisAntigaEm: "2026-10-30T08:00:00Z", agora }), false);
  assertEquals(deveAprender({ pendentes: 5, maisAntigaEm: "2026-10-29T11:59:00Z", agora }), true);
  assertEquals(deveAprender({ pendentes: 0, maisAntigaEm: null, agora }), false);
  assertEquals(deveAprender({ pendentes: 3, maisAntigaEm: null, agora }), false);
});

Deno.test("lição nova e recente não fica de fora do prompt só por ter pouca evidência", () => {
  const agora = new Date("2026-10-30T12:00:00Z");
  const velha: LicaoGuardada = { id: "1", kind: "situacao", title: "Antiga", content: "Já era assim há muito tempo.", evidence_count: 4, last_seen_at: "2026-05-01T00:00:00Z" };
  const nova: LicaoGuardada = { id: "2", kind: "situacao", title: "Nova", content: "Começou a aparecer esta semana.", evidence_count: 2, last_seen_at: "2026-10-29T00:00:00Z" };
  assertEquals(pontuacaoDaLicao(nova, agora) > pontuacaoDaLicao(velha, agora), true);
  assertEquals(pontuacaoDaLicao({ ...velha, last_seen_at: undefined }, agora), 4);
  // data fixa: o teste não pode depender do dia em que roda
  const bloco = blocoDeLicoes([velha, nova], ["situacao"], { max: 1, agora });
  assertStringIncludes(bloco, "Nova");
  assertEquals(bloco.includes("Antiga"), false);
});

Deno.test("sugestões de preço: só bairro ou trecho completos, com valor plausível", () => {
  assertEquals(
    validarSugestoesDePreco([
      { tipo: "bairro", origem: " Maiobinha ", valor: 80 },
      { tipo: "trecho", origem: "Cantanhede", destino: "Matões", valor: "35" },
      { tipo: "bairro", origem: "maiobinha", valor: 80 },
      { tipo: "trecho", origem: "Cantanhede", valor: 35 },
      { tipo: "encomenda", origem: "Pirapemas", valor: 20 },
      { tipo: "bairro", origem: "AB", valor: 80 },
      { tipo: "bairro", origem: "Fale em 98981012388", valor: 80 },
      { tipo: "bairro", origem: "Fale com [telefone]", valor: 80 },
      { tipo: "bairro", origem: "Turu", valor: 4 },
      { tipo: "bairro", origem: "Turu", valor: 501 },
      { tipo: "bairro", origem: "Turu" },
    ]),
    [
      { tipo: "bairro", origem: "Maiobinha", destino: null, valor: 80 },
      { tipo: "trecho", origem: "Cantanhede", destino: "Matões", valor: 35 },
    ],
  );
  assertEquals(validarSugestoesDePreco("nada"), []);
});

Deno.test("sugestões de preço: valores nos limites e valores diferentes do mesmo lugar", () => {
  assertEquals(
    validarSugestoesDePreco([
      { tipo: "bairro", origem: "Turu", valor: 5 },
      { tipo: "bairro", origem: "Turu", valor: 500 },
    ]).map((s) => s.valor),
    [5, 500],
  );
});

Deno.test("bloco de lições: operação entra com título próprio", () => {
  const bloco = blocoDeLicoes(
    [{ id: "1", kind: "operacao", title: "Plataforma", content: "Primeira plataforma, ao lado do café." }],
    ["operacao"],
  );
  assertStringIncludes(bloco, "COMO A VIAGEM FUNCIONA NA PRÁTICA");
  assertStringIncludes(bloco, "- Plataforma: Primeira plataforma, ao lado do café.");
});

Deno.test("o que os clientes contam vira lição, mas nunca preço ou valor (issue #278)", () => {
  const r = validarLicoesNovas([
    { kind: "dito_pelo_cliente", title: "Choperia do Riba", content: "Clientes dizem que a choperia do Riba fica na Lister Caldas, em Pirapemas." },
    { kind: "dito_pelo_cliente", title: "Bagagem grande no início do mês", content: "É comum o cliente avisar que leva bagagem grande no início do mês." },
    { kind: "dito_pelo_cliente", title: "Preço que o cliente achou", content: "Cliente disse que a passagem é R$ 50 até Miranda." },
    { kind: "dito_pelo_cliente", title: "Valor do frete", content: "Cliente acha que o valor do frete é menor." },
  ]);
  assertEquals(r.map((l) => l.title), ["Choperia do Riba", "Bagagem grande no início do mês"]);
});

Deno.test("mascara dado pessoal com o rótulo certo e sem vazar o original", () => {
  const casos: [string, string, string][] = [
    ["meu cpf 123.456.789-09 ok", "[cpf]", "123.456.789"],
    ["cpf: 12345678909", "[cpf]", "12345678909"],
    ["rg 0123456 SSP/MA", "[rg]", "0123456"],
    ["cep 65000-123", "[cep]", "65000"],
    ["mora no 65000-123", "[cep]", "65000"],
    ["rua das Flores, 123, Cohatrac", "[endereco]", "Flores"],
    ["Qd 12 casa 4", "[endereco]", "12"],
    ["ag 1234 conta 56789-0", "[conta]", "56789"],
    ["agência 0001 conta corrente 123456-7", "[conta]", "123456"],
    ["pix 3f2504e0-4f89-41d3-9a0b-0305e82c3301", "[chave]", "3f2504e0"],
    ["chave pix: joao.teste@exemplo.com", "[chave]", "joao"],
    ["cartão 4111 1111 1111 1111", "[cartao]", "4111"],
    ["4111111111111111", "[cartao]", "4111"],
    ["nasc 12/03/1990", "[data]", "1990"],
    ["(98) 98765-4321", "[telefone]", "("],
  ];
  for (const [entrada, rotulo, original] of casos) {
    const r = mascararDados(entrada);
    assertEquals(r.includes(rotulo), true, `${entrada} -> ${r}`);
    assertEquals(r.includes(original), false, `${entrada} -> ${r}`);
  }
});

Deno.test("não mascara hora, valor, quantidade, rodovia nem lugar público sem número", () => {
  for (const t of [
    "sai às 5h30",
    "fica R$ 60",
    "2 passagens",
    "pela BR-135",
    "a van para na Av. dos Holandeses",
    "desce no Posto Carone",
    "chega às 14:30 em Pirapemas",
    "rua das Flores às 6h",
    "Av. dos Holandeses 2 passagens",
    "pix 60 reais",
  ]) assertEquals(mascararDados(t), t);
});

Deno.test("lição com endereço ou dado pessoal é recusada", () => {
  const r = validarLicoesNovas([
    { kind: "situacao", title: "Cliente de rua", content: "Cliente da Rua das Flores 123 quadra 4 pede busca em casa." },
    { kind: "situacao", title: "Cliente com cpf", content: "Cliente passou cpf 123.456.789-09 para a reserva." },
    { kind: "situacao", title: "Van para na avenida", content: "A van para na Av. dos Holandeses às 5h30 para embarcar." },
  ]);
  assertEquals(r.map((x) => x.title), ["Van para na avenida"]);
  assertEquals(conteudoAtualizadoValido("Cliente mora na Rua das Flores, 123 em Cohatrac"), null);
});

// --- trava das lições (bot_licoes_trava) ---
const L = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "operacao" as const, title: id, content: "x", ...extra });
const CASOS = [
  L("sem_teste"),
  L("reprovada", { teste: { aprovado: false }, risco: "baixo" }),
  L("critica_sem_rev", { teste: { aprovado: true }, risco: "critico", reviewed_by: null }),
  L("critica_revisada", { teste: { aprovado: true }, risco: "critico", reviewed_by: "u1" }),
  L("baixa_aprovada", { teste: { aprovado: true }, risco: "baixo" }),
];

Deno.test("modoDaTrava: ausente ou inválido = off", () => {
  assertEquals(modoDaTrava(undefined), "off");
  assertEquals(modoDaTrava("liga"), "off");
  assertEquals(modoDaTrava("sombra"), "sombra");
  assertEquals(modoDaTrava({ modo: "on" }), "on");
});

Deno.test("licoesQueValem: off devolve a mesma lista, sem bloqueios", () => {
  const r = licoesQueValem(CASOS, "off");
  assertEquals(r.validas === CASOS, true);
  assertEquals(r.bloqueariam, []);
});

Deno.test("licoesQueValem: sombra devolve todas e aponta as que on bloquearia", () => {
  const r = licoesQueValem(CASOS, "sombra");
  assertEquals(r.validas, CASOS);
  assertEquals(r.bloqueariam, [
    { id: "sem_teste", motivo: "sem_teste" },
    { id: "reprovada", motivo: "teste_reprovado" },
    { id: "critica_sem_rev", motivo: "critica_sem_aprovacao" },
  ]);
});

Deno.test("licoesQueValem: on deixa só crítica revisada e baixa aprovada", () => {
  const r = licoesQueValem(CASOS, "on");
  assertEquals(r.validas.map((l) => l.id), ["critica_revisada", "baixa_aprovada"]);
  assertEquals(r.bloqueariam.length, 3);
});

Deno.test("licoesQueValem: exige_dono sem revisão humana bloqueia mesmo com risco baixo e teste aprovado", () => {
  const r = licoesQueValem([L("a", { teste: { aprovado: true, exige_dono: true }, risco: "baixo" })], "on");
  assertEquals(r.bloqueariam, [{ id: "a", motivo: "critica_sem_aprovacao" }]);
});

Deno.test("statusInicial: trava on manda operação/situação para proposta; off e sombra não mudam", () => {
  for (const modo of ["off", "sombra"] as const) {
    assertEquals(statusInicial("operacao", "A van fica na plataforma.", modo), "ativa");
    assertEquals(statusInicial("situacao", "Se pedem desconto, diz que não há.", modo), "ativa");
  }
  assertEquals(statusInicial("operacao", "A van fica na plataforma.", "on"), "proposta");
  assertEquals(statusInicial("situacao", "Se pedem desconto, diz que não há.", "on"), "proposta");
  assertEquals(statusInicial("linguagem_cliente", "", "on"), "ativa");
});
