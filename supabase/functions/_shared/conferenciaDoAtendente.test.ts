import { assertEquals } from "jsr:@std/assert@1";
import { cidadeDeCostumeDaVolta, conferirPedidoDoAtendente, diasAindaSemReserva, PERGUNTA_ILEGIVEL, trechoDoPedidoAtual } from "./conferenciaDoAtendente.ts";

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

Deno.test("prova citada pela IA: tem de estar na conversa e dizer o mesmo dia e sentido", () => {
  const conversa = [cli("uma passagem pra amanhã"), cli("e outra no domingo")];
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, { ...ctx, trechoDoDia: "uma passagem pra amanhã" })), "ok");
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, { ...ctx, trechoDoDia: "e outra no domingo" })), "DIA_SEM_PROVA");
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, { ...ctx, trechoDoDia: "sexta que vem" })), "DIA_SEM_PROVA");
  const saindo = [cli("uma passagem pra amanhã"), cli("Rua Exemplo 10, Pirapemas")];
  assertEquals(codigo(conferirPedidoDoAtendente(ida, saindo, { ...ctx, trechoDeOndeSai: "Rua Exemplo 10, Pirapemas", sentidoConfirmado: false })) !== "ok", true);
  assertEquals(codigo(conferirPedidoDoAtendente(ida, conversa, { ...ctx, trechoDeOndeSai: "rua que não existe" })), "SENTIDO_NAO_COMBINA");
});
