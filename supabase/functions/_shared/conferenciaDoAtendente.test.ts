import { assertEquals } from "jsr:@std/assert@1";
import { conferirOutroEmBairro, soFlagsPerguntadas, telefoneNaConversa, bairroRepetidoPeloCliente, cidadeDeCostumeDaVolta, conferirComProva, conferirUmaReservaPorEndereco, conferirPedidoDoAtendente, conferirMudancaDoAtendente, conferirReservaCitada, diasAindaSemReserva, trechoDoPedidoAtual, conferirQualReserva, conferirCancelamento, diaCorrigido } from "./conferenciaDoAtendente.ts";
import { PERGUNTA_ILEGIVEL } from "./pedidoPuro.ts";

// 10/12/2026 (quinta) às 10h de São Luís = 13h UTC; dados inventados
const em = (h: number) => `2026-12-10T${String(h).padStart(2, "0")}:00:00Z`;
const cli = (texto: string, h = 13) => ({ quem: "cliente", texto, em: em(h) });
const ctx = { hoje: "2026-12-10", horaAgora: "10:00" };
const ida = { data: "2026-12-11", direcao: "ida" as const, ponto: "busca", quantidade: 1 };
const codigo = (r: ReturnType<typeof conferirPedidoDoAtendente>) => (r.ok ? "ok" : r.codigo);

Deno.test("pedido com dia e quantidade escritos passa", () => {
  assertEquals(codigo(conferirPedidoDoAtendente(ida, [cli("quero uma passagem pra amanhã")], ctx)), "ok");
});

Deno.test("última mensagem ilegível: não grava e usa o texto do dono", () => {
  const r = conferirPedidoDoAtendente(ida, [cli("quero uma passagem amanhã"), cli("[mensagem editada] ��")], ctx);
  assertEquals(codigo(r), "MENSAGEM_ILEGIVEL");
  assertEquals(!r.ok && r.erro.includes(PERGUNTA_ILEGIVEL), true);
});

Deno.test("conversa só com áudio sem transcrição: pede por escrito", () => {
  assertEquals(codigo(conferirPedidoDoAtendente(ida, [cli("[áudio sem transcrição — ouça no WhatsApp]")], ctx)), "MENSAGEM_ILEGIVEL");
  assertEquals(
    codigo(conferirPedidoDoAtendente(ida, [cli("[áudio sem transcrição — ouça no WhatsApp]"), { quem: "equipe", texto: "Bom dia", em: em(13) }], ctx)),
    "MENSAGEM_ILEGIVEL",
  );
});

Deno.test("dia sem prova e dia diferente do escrito viram pergunta", () => {
  assertEquals(codigo(conferirPedidoDoAtendente(ida, [cli("quero uma passagem")], ctx)), "DIA_SEM_PROVA");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-12" }, [cli("uma passagem pra amanhã")], ctx)), "NAO_BATE_COM_O_CLIENTE");
});

Deno.test("data confirmada pelo atendente vale como escrita", () => {
  const conversa = [cli("quero uma passagem"), { quem: "bot", texto: "Seria amanhã, sexta?", em: em(13) }, cli("isso")];
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, ctx)), "ok");
});

Deno.test("viagem de hoje que já saiu não grava", () => {
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-10" }, [cli("uma passagem hoje")], { ...ctx, horaAgora: "08:00" })), "VIAGEM_JA_SAIU");
});

Deno.test("quantidade: a mais sem número escrito pergunta; número escrito vale", () => {
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, quantidade: 2 }, [cli("passagem pra amanhã")], ctx)), "QUANTIDADE_SEM_PROVA");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, quantidade: 2 }, [cli("duas passagens pra amanhã")], ctx)), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, quantidade: 2 }, [cli("duas passagens pra amanhã")], { ...ctx, conferido: true })), "ok");
});

Deno.test("cidade da Volta: só dita ou pelo costume", () => {
  const volta = { data: "2026-12-11", direcao: "volta" as const, ponto: "cantanhede", quantidade: 1 };
  assertEquals(codigo(conferirPedidoDoAtendente(volta, [cli("uma passagem pra São Luís amanhã")], ctx)), "CIDADE_DA_VOLTA");
  assertEquals(codigo(conferirPedidoDoAtendente(volta, [cli("uma passagem pra São Luís amanhã")], { ...ctx, costumeDaVolta: "cantanhede" })), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente(volta, [cli("uma passagem amanhã saindo de Cantanhede")], ctx)), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente(volta, [cli("uma passagem pra São Luís amanhã")], { ...ctx, cidadeConfirmada: true })), "ok");
});

Deno.test("pedido antigo (antes de uma pausa longa) não confere o de hoje", () => {
  const conversa = [cli("quero duas passagens", 1), cli("uma passagem pra amanhã", 13)];
  assertEquals(trechoDoPedidoAtual(conversa).length, 1);
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, ctx)), "ok");
});

Deno.test("costume da Volta: uma cidade só", () => {
  assertEquals(cidadeDeCostumeDaVolta([{ direction: "volta", route_point_code: "pirapemas" }, { direction: "ida", route_point_code: "busca" }]), "pirapemas");
  assertEquals(cidadeDeCostumeDaVolta([{ direction: "volta", route_point_code: "pirapemas" }, { direction: "volta", route_point_code: "cantanhede" }]), null);
  assertEquals(cidadeDeCostumeDaVolta([]), null);
});

Deno.test("Ida com embarque escrito no interior pergunta o sentido", () => {
  const r = conferirPedidoDoAtendente({ ...ida, endereco: "Rua Exemplo 10, Centro Pirapemas" }, [cli("uma passagem pra amanhã")], ctx);
  assertEquals(codigo(r), "SENTIDO_NAO_COMBINA");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, endereco: "Rua Exemplo 10, Centro Pirapemas" }, [cli("uma passagem pra amanhã")], { ...ctx, sentidoConfirmado: true })), "ok");
});

Deno.test("Outros num lugar da cidade pergunta; local cadastrado passa", () => {
  const outro = { ...ida, ponto: "outro", endereco: "em frente ao Shopping Exemplo" };
  assertEquals(codigo(conferirPedidoDoAtendente(outro, [cli("uma passagem pra amanhã")], { ...ctx, locaisDeOutros: ["Pedrinhas"] })), "PONTO_A_CONFERIR");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...outro, endereco: "Pedrinhas" }, [cli("uma passagem pra amanhã")], { ...ctx, locaisDeOutros: ["Pedrinhas"] })), "ok");
});

Deno.test("pedido começado ontem: o dia escrito antes da pausa vale se bater", () => {
  const conversa = [cli("quero uma passagem pra sexta", 1), cli("rua exemplo 10", 13)];
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, ctx)), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-12" }, conversa, ctx)), "NAO_BATE_COM_O_CLIENTE");
});

Deno.test("dia escrito sem reserva fica aberto para a pergunta", () => {
  const conversa = [cli("ida amanhã e volta domingo")];
  assertEquals(diasAindaSemReserva(conversa, ["2026-12-11"], "2026-12-10"), ["2026-12-13"]);
  assertEquals(diasAindaSemReserva(conversa, ["2026-12-11", "2026-12-13"], "2026-12-10"), []);
});

Deno.test("sentido escrito junto do dia e bairro desconhecido perguntam", () => {
  const conversa = [cli("ida dia 11 de São Luís"), cli("e de Pirapemas pra São Luís dia 13")];
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-13" }, conversa, ctx)), "NAO_BATE_COM_O_CLIENTE");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, bairro: "Bairro Exemplo" }, [cli("uma passagem amanhã, Bairro Exemplo")], { ...ctx, bairroConhecido: false })), "BAIRRO_DESCONHECIDO");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, bairro: "Bairro Exemplo" }, [cli("uma passagem amanhã, Bairro Exemplo")], { ...ctx, bairroConhecido: true })), "ok");
});

Deno.test("dia e cidade ditos pelo atendente e confirmados pelo cliente provam", () => {
  const volta = { data: "2026-12-12", direcao: "volta" as const, ponto: "cantanhede", quantidade: 1 };
  const conversa = [cli("quero ir pra São Luís"), { quem: "bot", texto: "Então sábado, saída de Cantanhede", em: em(13) }, cli("ok")];
  assertEquals(codigo(conferirPedidoDoAtendente(volta, conversa, ctx)), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...volta, ponto: "pirapemas" }, conversa, ctx)), "CIDADE_DA_VOLTA");
});

// prova por campo, por cima das conferências de sempre; dados inventados
const conversaProvada = [cli("quero uma passagem pra amanhã saindo da Rua Exemplo 10")];
const campos = { dia: "2026-12-11", sentido: "ida", quantidade: 1, embarque: "Rua Exemplo 10" };
const frase = { frase: "uma passagem pra amanhã" };
const provas = { dia: frase, sentido: frase, quantidade: frase, embarque: { frase: "saindo da Rua Exemplo 10" } };
const passou = { ok: true } as const;

Deno.test("prova: citação literal do cliente passa", () => {
  assertEquals(codigo(conferirComProva(passou, campos, provas, [], conversaProvada)), "ok");
});

Deno.test("prova: ausente, inventada, só da empresa, de contexto ou de outro dia viram pergunta", () => {
  const conversa = [...conversaProvada, { quem: "bot", texto: "São duas passagens?", em: em(13) }, cli("minha tia vai no domingo")];
  const ruim = (p: unknown, contexto: unknown = []) => codigo(conferirComProva(passou, campos, p, contexto, conversa));
  assertEquals(ruim(undefined), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, quantidade: undefined }), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, quantidade: { frase: "" } }), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, quantidade: { frase: "três passagens" } }), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, quantidade: { frase: "duas passagens" } }), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, quantidade: { ...frase, pergunta: "pergunta que ninguém fez" } }), "PROVA_SEM_FRASE");
  assertEquals(ruim({ ...provas, dia: { frase: "vai no domingo" } }), "PROVA_SEM_FRASE");
  assertEquals(ruim(provas, [{ tipo: "parente", trecho: conversaProvada[0].texto }]), "PROVA_SEM_FRASE");
  assertEquals(ruim(provas, null), "PROVA_SEM_FRASE");
});

Deno.test("prova: o sim ao resumo prova os campos que o resumo diz", () => {
  const resumo = "Amanhã, Ida, te buscando na Rua Exemplo 10 até Cantanhede, 1 passagem. Confirmo?";
  const conversa = [cli("quero ir"), { quem: "bot", texto: resumo, em: em(13) }, cli("sim")];
  const sim = { frase: "sim", pergunta: resumo };
  const r = conferirComProva(passou, { ...campos, desembarque: "Cantanhede" }, { dia: sim, sentido: sim, quantidade: sim, embarque: sim, desembarque: sim }, [], conversa);
  assertEquals(codigo(r), "ok");
});

Deno.test("prova: sem campo a gravar (só pagamento) não exige", () => {
  assertEquals(codigo(conferirComProva(passou, { dia: null, quantidade: null }, undefined, undefined, [])), "ok");
});

// monotonicidade: com prova, só grava o que as conferências de sempre já gravariam, e a recusa delas não muda
Deno.test("prova por cima nunca libera o que as conferências recusaram", () => {
  const conversas = [
    conversaProvada,
    [cli("quero uma passagem")],
    [cli("duas passagens pra amanhã")],
    [cli("uma passagem pra São Luís amanhã")],
    [cli("[áudio sem transcrição — ouça no WhatsApp]")],
  ];
  const pedidos = [ida, { ...ida, data: "2026-12-12" }, { ...ida, quantidade: 2 }, { ...ida, direcao: "volta" as const, ponto: "cantanhede" }];
  let recusados = 0;
  for (const conversa of conversas) {
    for (const p of pedidos) {
      const atual = conferirPedidoDoAtendente(p, conversa, ctx);
      const citada = { frase: conversa[0].texto };
      for (const pr of [undefined, {}, { dia: citada, sentido: citada, quantidade: citada, embarque: citada }]) {
        const r = conferirComProva(atual, { dia: p.data, sentido: p.direcao, quantidade: p.quantidade, embarque: "Rua" }, pr, [], conversa);
        if (!atual.ok) {
          recusados++;
          assertEquals(r, atual);
        }
        if (r.ok) assertEquals(atual.ok, true);
      }
    }
  }
  assertEquals(recusados > 0, true);
});

Deno.test("bairro que São Luís não conhece não é beco sem saída: a mensagem diz como seguir depois que o cliente confirmou", () => {
  const c = [cli("uma passagem amanhã, Bairro Exemplo")];
  const r = conferirPedidoDoAtendente({ ...ida, bairro: "Bairro Exemplo" }, c, { ...ctx, bairroConhecido: false });
  assertEquals(!r.ok && r.erro.includes("conferido_com_cliente=true"), true);
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, bairro: "Bairro Exemplo" }, c, { ...ctx, bairroConhecido: false, conferido: true })), "ok");
});

Deno.test("três pessoas escritas e reserva de 1: a mensagem diz que são reservas separadas com telefone", () => {
  const r = conferirPedidoDoAtendente({ ...ida, quantidade: 1 }, [cli("são três vagas amanhã")], ctx);
  assertEquals(!r.ok && r.codigo === "NAO_BATE_COM_O_CLIENTE" && r.erro.includes("uma reserva por endereço, com o telefone"), true);
});

Deno.test("prova sem frase: o motivo vem em português claro", () => {
  const r = conferirComProva({ ok: true }, { dia: "2026-12-11" }, { dia: { frase: "amanhã", pergunta: "Pergunta que ninguém fez" } }, [], [cli("amanhã")]);
  assertEquals(!r.ok && r.erro.includes("não foi feita por nós"), true);
});

Deno.test("endereços diferentes: uma reserva por endereço, nunca juntos; telefone só se o cliente escreveu", () => {
  const conversa = [cli("são três vagas"), cli("Travessa Alfa, 10"), cli("Rua Beta, 5"), cli("o da Rua Beta é 98 91234-5678")];
  const dois = ["Travessa Alfa, 10", "Rua Beta, 5"];
  assertEquals(conferirUmaReservaPorEndereco(1, undefined, "Rua Beta, 5", conversa).ok, true);
  assertEquals(conferirUmaReservaPorEndereco(3, Array(3).fill("Travessa Alfa, 10"), "Travessa Alfa, 10", conversa).ok, true);
  const curta = conferirUmaReservaPorEndereco(3, ["Travessa Alfa, 10"], "Travessa Alfa, 10", conversa);
  assertEquals(!curta.ok && curta.codigo, "FALTAM_OS_ENDERECOS");
  // 2+ passagens com endereço e sem a lista: o modelo tem de listar; sem endereço (Rodoviária) nada muda
  const semLista = conferirUmaReservaPorEndereco(3, undefined, "Travessa Alfa, 10", conversa);
  assertEquals(!semLista.ok && semLista.codigo, "FALTAM_OS_ENDERECOS");
  assertEquals(conferirUmaReservaPorEndereco(3, undefined, null, conversa).ok, true);
  // mesmo endereço para todos, montado de várias mensagens, não trava
  assertEquals(conferirUmaReservaPorEndereco(2, ["Travessa Alfa, 10, casa 2", "travessa alfa, 10, Casa 2"], "Travessa Alfa, 10, casa 2", conversa).ok, true);
  const lista = conferirUmaReservaPorEndereco(2, dois, "Travessa Alfa, 10; Rua Beta, 5", conversa);
  assertEquals(!lista.ok && lista.codigo, "UMA_RESERVA_POR_ENDERECO");
  const junto = conferirUmaReservaPorEndereco(3, [...dois, "Rua Beta, 5"], "Travessa Alfa, 10; Rua Beta, 5", conversa);
  assertEquals(!junto.ok && junto.codigo, "UMA_RESERVA_POR_ENDERECO");
  assertEquals(!junto.ok && junto.erro.includes("telefone de cada pessoa"), true);
  const inventado = conferirUmaReservaPorEndereco(3, [...dois, "Rua Gama"], null, conversa);
  assertEquals(!inventado.ok && inventado.codigo, "ENDERECO_FORA_DA_CONVERSA");
  assertEquals(telefoneNaConversa("98912345678", conversa), true);
  assertEquals(telefoneNaConversa("98900000000", conversa), false);
});

Deno.test("bairro que o cliente escreveu em duas mensagens já está confirmado", () => {
  assertEquals(bairroRepetidoPeloCliente("Residencial Exemplo", [cli("bairro Residencial Exemplo"), cli("é no Residencial Exemplo mesmo")]), true);
  assertEquals(bairroRepetidoPeloCliente("Residencial Exemplo", [cli("bairro Residencial Exemplo")]), false);
});

Deno.test("mesmo endereço com 2+ telefones de outras pessoas é recusado até o cliente confirmar", () => {
  const proprio = "5598900000000";
  const end = "Rua Beta, 5";
  const conferir = (texto: string, conferido = false) =>
    conferirUmaReservaPorEndereco(2, [end, end], end, [cli(texto)], proprio, conferido);
  const dois = "Rua Beta, 5\n(98) 91111-1111 Rua Alfa 10\n98 9 2222 2222 Rua Gama, 1234";
  const r = conferir(dois);
  assertEquals(!r.ok && r.codigo, "UMA_RESERVA_POR_ENDERECO");
  assertEquals(conferir(dois, true).ok, true);
  assertEquals(conferir("Rua Beta, 5, o outro é 98 91111-1111, casa 1234, R$ 150,00").ok, true);
  assertEquals(conferir("Rua Beta, 5. Meu número 98 90000-0000 e o dela 91111-1111").ok, true);
});

Deno.test("flag do modelo só vale depois da pergunta do código, num turno seguinte", () => {
  const args = { conferido_com_cliente: true, em_pe: true };
  const salvo = { perguntas: ["#QUANTIDADE_SEM_PROVA"], ultima_mensagem_id: 5 };
  assertEquals(soFlagsPerguntadas(args, salvo, 6), { conferido_com_cliente: true } as typeof args);
  assertEquals(soFlagsPerguntadas(args, salvo, 5), {} as typeof args);
  assertEquals(soFlagsPerguntadas(args, null, 6), {} as typeof args);
});

Deno.test("ponto escrito na Ida diferente do lido vira pergunta", () => {
  const r = conferirPedidoDoAtendente(
    { data: "2026-12-11", direcao: "ida", ponto: "retorno", quantidade: 1 },
    [{ quem: "cliente", texto: "amanhã, espero na rodoviária", em: "2026-12-10T11:00:00-03:00" }],
    { hoje: "2026-12-10" },
  );
  assertEquals(!r.ok && r.codigo, "PONTO_A_CONFERIR");
});

Deno.test("conferirComProva: sem o parâmetro contexto, a recusa diz que é ele que falta", () => {
  const r = conferirComProva({ ok: true }, { quantidade: 1 }, {}, undefined, []);
  if (r.ok || !r.erro.includes("faltou o parâmetro contexto")) throw new Error(JSON.stringify(r));
});

Deno.test("Outros num bairro da tabela é busca; BR, aeroporto, fora da tabela e já perguntado passam", () => {
  const bairros = [{ neighborhood: "Cohab" }, { neighborhood: "Centro" }];
  const ver = (endereco: string, conferido = false, direcao = "ida") =>
    conferirOutroEmBairro({ direcao, ponto: "outro", endereco }, bairros, ["Estiva"], conferido)?.codigo ?? "ok";
  assertEquals(ver("na frente do terminal, na Cohab"), "PONTO_A_CONFERIR");
  for (const passa of ["Aeroporto, perto da Cohab", "BR, entrada da Cohab", "Estiva, Cohab", "Rodoviária, Centro", "Cantanhede, Centro", "terminal do Bairro Exemplo"]) {
    assertEquals(ver(passa), "ok", passa);
  }
  assertEquals(ver("terminal da Cohab", true), "ok");
  assertEquals(ver("terminal da Cohab", false, "volta"), "ok");
});

Deno.test("apelido confirmado vale como o bairro da tabela; não confirmado não", () => {
  const ver = (confirmado: boolean) =>
    conferirOutroEmBairro({ direcao: "ida", ponto: "outro", endereco: "frente do terminal, na Vila X" }, [{ neighborhood: "Vila Exemplo I" }], [], false, [
      { apelido: "Vila X", bairro: "Vila Exemplo I", confirmado },
    ]);
  assertEquals(ver(true)?.erro.includes('o bairro "Vila Exemplo I"'), true);
  assertEquals(ver(false), null);
});

// alterar: dia e quantidade novos passam pela conferência (frente 6); a reserva citada confere com a escolhida (frente 4)
const cod = (r: { ok: boolean; codigo?: string }) => (r.ok ? "ok" : r.codigo);
Deno.test("alterar: quantidade nova sem número escrito pergunta; total ou acréscimo escrito vale", () => {
  const q = { nova: 3, atual: 2 };
  assertEquals(cod(conferirMudancaDoAtendente({ quantidade: q }, [cli("muda pra 3 passagens")], ctx)), "ok");
  assertEquals(cod(conferirMudancaDoAtendente({ quantidade: q }, [cli("coloca mais 1 passagem")], ctx)), "ok");
  assertEquals(cod(conferirMudancaDoAtendente({ quantidade: q }, [cli("coloca mais gente")], ctx)), "QUANTIDADE_SEM_PROVA");
  assertEquals(cod(conferirMudancaDoAtendente({ quantidade: q }, [cli("agora são 5 passagens")], ctx)), "QUANTIDADE_SEM_PROVA");
  assertEquals(cod(conferirMudancaDoAtendente({ quantidade: q }, [cli("agora são 5 passagens")], { ...ctx, conferido: true })), "ok");
});

Deno.test("alterar: dia novo precisa estar escrito e bater", () => {
  assertEquals(cod(conferirMudancaDoAtendente({ data: "2026-12-12" }, [cli("passa pra sábado")], ctx)), "ok");
  assertEquals(cod(conferirMudancaDoAtendente({ data: "2026-12-12" }, [cli("passa pra segunda")], ctx)), "NAO_BATE_COM_O_CLIENTE");
  assertEquals(cod(conferirMudancaDoAtendente({ data: "2026-12-12" }, [cli("quero mudar")], ctx)), "DIA_SEM_PROVA");
});

Deno.test("cancelar/alterar: reserva escolhida tem de ser a que o cliente citou", () => {
  const reservas = [
    { id: "a", data: "2026-12-11", direcao: "ida" as const }, // sexta
    { id: "b", data: "2026-12-14", direcao: "volta" as const }, // segunda
  ];
  assertEquals(cod(conferirReservaCitada("a", reservas, [cli("cancela a de sexta")])), "ok");
  assertEquals(cod(conferirReservaCitada("b", reservas, [cli("cancela a de sexta")])), "RESERVA_NAO_BATE");
  assertEquals(cod(conferirReservaCitada("b", reservas, [cli("cancela a volta")])), "ok");
  assertEquals(cod(conferirReservaCitada("a", reservas, [cli("cancela a volta")])), "RESERVA_NAO_BATE");
  assertEquals(cod(conferirReservaCitada("b", reservas, [cli("quero cancelar")])), "ok"); // sem citação: quem confirma é o sim ao resumo
  assertEquals(cod(conferirReservaCitada("b", reservas, [cli("cancela a de sexta"), cli("e a de segunda também")])), "ok");
});

// ---- issue #809: qual reserva, alteração, data corrigida e histórias longas (dados inventados) ----

const falou = (texto: string, min: number, quem = "cliente") => ({ quem, texto, em: `2026-12-10T13:${String(min).padStart(2, "0")}:00Z` });
const sexta = { id: "a", data: "2026-12-11", direcao: "ida" as const, quantidade: 1, criada_em: "2026-12-09T10:00:00Z" };
const segunda = { ...sexta, id: "b", data: "2026-12-14", direcao: "volta" as const };
const qual = (falas: ReturnType<typeof falou>[], id = "a", reservas = [sexta, segunda], evidencia?: string) =>
  codigo(conferirQualReserva(id, reservas, falas, evidencia));

Deno.test("#809 qual reserva: zero ou mais de uma candidata pergunta; a citada passa", () => {
  assertEquals(qual([falou("muda o bairro", 1)]), "QUAL_RESERVA");
  assertEquals(qual([falou("muda o bairro da de sexta", 1)]), "ok");
  assertEquals(qual([falou("muda o bairro da de sexta", 1)], "b"), "QUAL_RESERVA");
  assertEquals(qual([falou("muda o bairro", 1)], "a", [sexta]), "ok");
  // o dia NOVO não identifica a reserva: vale o que ele citou antes
  assertEquals(qual([falou("a de sexta", 1), falou("passa pra quarta", 2)]), "ok");
  assertEquals(qual([falou("cancela a de sábado", 1)], "a", [sexta], "cancela a de sábado"), "QUAL_RESERVA");
});

Deno.test("#809 qual reserva: nossa pergunta confirmada pelo cliente identifica", () => {
  assertEquals(qual([falou("quero mudar", 1), falou("É a de sexta?", 2, "bot"), falou("isso", 3)]), "ok");
  assertEquals(qual([falou("cancela tudo", 1)], "b", [sexta, segunda], "cancela tudo"), "ok");
});

Deno.test("#809 cancelamento: paga, pergunta, troca de dia e parte das passagens não cancelam", () => {
  const cancelar = (texto: string, extra: { paga?: boolean; quantidade?: number } = {}) =>
    codigo(conferirCancelamento("a", [{ ...sexta, quantidade: extra.quantidade ?? 1 }], [falou(texto, 1)], texto, extra.paga ?? false));
  assertEquals(cancelar("não vou mais"), "ok");
  assertEquals(cancelar("não vou mais", { paga: true }), "RESERVA_PAGA");
  assertEquals(cancelar("posso cancelar?"), "CANCELAMENTO_A_CONFERIR");
  assertEquals(cancelar("desmarca, quero trocar o dia"), "CANCELAMENTO_A_CONFERIR");
  assertEquals(cancelar("cancela só uma passagem", { quantidade: 2 }), "CANCELAMENTO_A_CONFERIR");
  assertEquals(codigo(conferirCancelamento("a", [sexta], [falou("oi", 1)], "cancela por favor", false)), "CANCELAMENTO_A_CONFERIR");
});

Deno.test("#809 data corrigida (sexta -> terça): o dia antigo vira pergunta", () => {
  const falas = [falou("Quero uma passagem sexta à tarde", 1), falou("Terça-feira à tarde, que tenho consulta na quarta", 2)];
  assertEquals(diaCorrigido(falas, "2026-12-11", "2026-12-10"), ["2026-12-15", "2026-12-16"]);
  assertEquals(codigo(conferirPedidoDoAtendente(ida, falas, ctx)), "NAO_BATE_COM_O_CLIENTE");
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-15" }, falas, ctx)), "ok");
  // confirmou o antigo depois: vale
  assertEquals(codigo(conferirPedidoDoAtendente(ida, [...falas, falou("Então é sexta?", 3, "bot"), falou("sim", 4)], ctx)), "ok");
  // ida e volta são duas viagens, não correção
  assertEquals(diaCorrigido([falou("ida sexta", 1), falou("e volta terça", 2)], "2026-12-11", "2026-12-10"), null);
});

Deno.test("#809 história longa: compromisso não vira data; sem o dia da viagem, pergunta", () => {
  const historia = [falou("Minha mãe fez cirurgia e eu preciso resolver umas coisas", 1), falou("queria uma passagem", 2)];
  assertEquals(codigo(conferirPedidoDoAtendente(ida, historia, ctx)), "DIA_SEM_PROVA");
  const comDia = [falou("Tenho médico dia 20, mas vou amanhã uma passagem", 1)];
  assertEquals(codigo(conferirPedidoDoAtendente({ ...ida, data: "2026-12-12" }, comDia, ctx)), "NAO_BATE_COM_O_CLIENTE");
});

Deno.test("#809 alteração: só o que muda é conferido", () => {
  const nada = { dia: false, sentido: false, ponto: false, embarque: false, quantidade: false, quantidadeAntes: 2 };
  const reserva = { ...ida, quantidade: 3 };
  // muda só a quantidade: não exige o dia escrito; "mais uma" vale como o acréscimo
  const soQuantidade = { ...ctx, alteracao: { ...nada, quantidade: true } };
  assertEquals(codigo(conferirPedidoDoAtendente(reserva, [falou("quero mais uma passagem", 1)], soQuantidade)), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente(reserva, [falou("aumenta aí", 1)], soQuantidade)), "QUANTIDADE_SEM_PROVA");
  assertEquals(codigo(conferirPedidoDoAtendente(reserva, [falou("quero 4 passagens", 1)], soQuantidade)), "NAO_BATE_COM_O_CLIENTE");
  // muda o dia: tem de estar escrito e bater
  const soDia = { ...ctx, alteracao: { ...nada, dia: true } };
  assertEquals(codigo(conferirPedidoDoAtendente(reserva, [falou("quero mudar o dia", 1)], soDia)), "DIA_SEM_PROVA");
  assertEquals(codigo(conferirPedidoDoAtendente(reserva, [falou("muda pra amanhã", 1)], soDia)), "ok");
  // muda a Volta de cidade sem o cliente dizer qual
  const volta = { data: "2026-12-11", direcao: "volta" as const, ponto: "cantanhede", quantidade: 1 };
  const soPonto = { ...ctx, alteracao: { ...nada, ponto: true, quantidadeAntes: 1 } };
  assertEquals(codigo(conferirPedidoDoAtendente(volta, [falou("vou sair de outro lugar", 1)], soPonto)), "CIDADE_DA_VOLTA");
});

Deno.test("#809 data corrigida depois de perguntarmos o endereço também é pega", () => {
  const falas = [falou("duas passagens pra sexta-feira à tarde", 1), falou("Qual o endereço?", 2, "equipe"), falou("é pra terça-feira à tarde", 5)];
  assertEquals(diaCorrigido(falas, "2026-12-11", "2026-12-10"), ["2026-12-15"]);
  // se fomos nós que falamos de outro dia, é outra conversa
  assertEquals(diaCorrigido([falou("sexta", 1), falou("E a volta, terça?", 2, "equipe"), falou("terça", 3)], "2026-12-11", "2026-12-10"), null);
});
