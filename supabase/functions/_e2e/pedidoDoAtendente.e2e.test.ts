// Memória do pedido (issue #672): todo turno do atendente deixa o pedido com status; recusa da RPC não derruba.
// Modelo e Chatwoot são simulados (sem IA paga, sem rede).
// Rodar: deno test --allow-env supabase/functions/_e2e/pedidoDoAtendente.e2e.test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.set("ANTHROPIC_API_KEY", "chave-falsa");
Deno.env.set("BOT_ESPERA_MS", "0");
Deno.env.set("CHATWOOT_API_TOKEN", "chave-falsa");
Deno.env.set("CHATWOOT_ACCOUNT_ID", "1");

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
let chamadas = 0;
let chatwootFora = false;
let envios = 0;
let doModelo: Linha[] = [];
const banco = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const url = String(entrada instanceof Request ? entrada.url : entrada);
  // só o envio ao Chatwoot responde; a leitura falha e a conversa vem de bot_observations
  if (url.includes("/api/v1/accounts/") && init?.method === "POST") {
    envios++;
    if (chatwootFora) throw new Error("Chatwoot fora do ar");
    return new Response("{}", { headers: { "content-type": "application/json" } });
  }
  if (!url.startsWith("https://api.anthropic.com")) return await banco(entrada, init);
  chamadas++;
  return new Response(JSON.stringify({ content: doModelo, usage: {} }), { headers: { "content-type": "application/json" } });
}) as typeof fetch;

const { responderComAgente } = await import("../_shared/agente.ts");
const { runWithBotContext } = await import("../_shared/botContext.ts");

const agora = () => new Date().toISOString();
const obs = (author: string, content: string, id: number) => ({ chatwoot_conversation_id: 1, author, content, created_at: agora(), chatwoot_message_id: id });
const aberto = { status: "esperando_cliente", itens: [{ acao: "criar", campos: { direction: "ida" }, prova: {} }], faltando: [], perguntas: [], versao: 3, ultima_mensagem_id: 4, atualizado_em: agora() };

/** Um turno de verdade sobre o banco simulado; devolve o que foi mandado gravar. `recusa`: a RPC recusa as N primeiras. */
async function turno(falas: Linha[], pedido: Linha | null, recusa = 0, salvos: Linha[] = [], tabelas: Record<string, Linha[]> = {}, rpcs: Linha = {}) {
  usarBanco({
    tabelas: { ...tabelas, bot_observations: falas, users: [{ id: "bot", name: "Bot WhatsApp" }] },
    rpc: {
      ...rpcs,
      rpc_pedido_da_conversa: { success: true, pedido },
      rpc_pedido_salvar: (p: Linha) => {
        salvos.push(p);
        return salvos.length <= recusa ? { success: false, message: "pedido mudou" } : { success: true };
      },
    },
  });
  await runWithBotContext(
    { chatwootConversationId: 1, conversationId: "w1", shadow: false },
    () => responderComAgente({ conversationId: "w1", telefone: "98900000001", waMessageId: "cw-5" }),
  );
  return salvos;
}

Deno.test("equipe respondeu há pouco: o pedido aberto fica com a equipe; sem pedido, nada", async () => {
  const falas = [obs("cliente", "quero uma passagem", 4), obs("equipe", "já vejo", 5)];
  const [s] = await turno(falas, aberto);
  assertEquals([s.p_status, s.p_versao, s.p_itens], ["com_equipe", 3, aberto.itens]);
  assertEquals(await turno(falas, null), []);
});

Deno.test("resposta com anotação na mesma chamada: esperando o cliente, com o que falta e a pergunta", async () => {
  doModelo = [
    { type: "text", text: "Qual o bairro?" },
    { type: "tool_use", id: "t1", name: "anotar_pedido", input: { itens: [{ acao: "criar", direction: "ida", route_point_code: "busca" }] } },
  ];
  chamadas = 0;
  const [s] = await turno([obs("cliente", "quero uma passagem", 5)], null);
  assertEquals(chamadas, 1);
  assertEquals([s.p_status, s.p_versao], ["esperando_cliente", 0]);
  assertEquals(s.p_faltando, ["trip_date", "quantity", "pickup_neighborhood"]);
  assertEquals(s.p_extra, { perguntas: ["Qual o bairro?"], ultima_mensagem_id: 5 });
});

Deno.test("versão velha: relê e tenta de novo, sem derrubar o turno; turno mais novo vence", async () => {
  doModelo = [{ type: "text", text: "Certo!" }];
  const falas = [obs("cliente", "quero uma passagem", 5)];
  assertEquals((await turno(falas, aberto, 1)).length, 2);
  assertEquals((await turno(falas, aberto, 9)).length, 2);
  assertEquals(await turno(falas, { ...aberto, ultima_mensagem_id: 9 }), []);
});

Deno.test("erro no envio: o pedido não some, fica com a equipe", async () => {
  doModelo = [{ type: "text", text: "Certo!" }];
  chatwootFora = true;
  const salvos: Linha[] = [];
  await turno([obs("cliente", "quero uma passagem", 5)], null, 0, salvos).catch(() => {});
  chatwootFora = false;
  assertEquals(salvos.at(-1)?.p_status, "com_equipe");
});

Deno.test("#674 cancelar só depois do sim: primeiro vai o resumo, sem segunda chamada ao modelo", async () => {
  const reserva = { id: "r1", status: "confirmada", quantity: 1, trip: { trip_date: "2099-01-05", direction: "ida" } };
  doModelo = [{ type: "tool_use", id: "t1", name: "cancelar_reserva", input: { reserva_id: "r1", evidencia: "não vou mais", cliente_confirmou: true } }];
  chamadas = 0;
  const [s] = await turno([obs("cliente", "não vou mais", 5)], null, 0, [], {
    customers: [{ id: "c1", name: "Fulano", phone: "98900000001" }],
    reservations: [reserva],
  });
  assertEquals(chamadas, 1);
  assertEquals(s.p_status, "esperando_sim");
  assertEquals(s.p_extra.resumo_enviado, s.p_itens);
  assertEquals(s.p_extra.perguntas?.[0].includes("Posso confirmar?"), true);
});

Deno.test("flag que o código não perguntou não vale; perguntada num turno anterior, vale (alterar com bairro novo)", async () => {
  const reserva = {
    id: "r1", status: "confirmada", quantity: 1, pickup_neighborhood: "Turu",
    trip: { trip_date: "2099-01-05", direction: "ida" }, route_point: { code: "busca", name: "Em casa" },
  };
  const tabelas = {
    customers: [{ id: "c1", name: "Fulano", phone: "98900000001" }],
    reservations: [reserva],
    route_points: [{ id: "p1", code: "busca", name: "Em casa", direction: "ida", price: 90 }],
    neighborhood_pricing: [{ neighborhood: "Turu" }],
  };
  doModelo = [{
    type: "tool_use", id: "t1", name: "alterar_reserva",
    input: { reserva_id: "r1", novo_bairro: "Lugar Inventado", cliente_confirmou: false, conferido_com_cliente: true, contexto: [], provas: { embarque: { frase: "Lugar Inventado" } } },
  }];
  const falas = [obs("cliente", "agora me pega no Lugar Inventado", 5)];
  const perguntou = await turno(falas, null, 0, [], tabelas);
  assertEquals(perguntou.at(-1)?.p_extra.perguntas?.includes("#BAIRRO_DESCONHECIDO"), true);
  const depois = await turno(falas, { ...aberto, itens: [], perguntas: ["#BAIRRO_DESCONHECIDO"] }, 0, [], tabelas);
  assertEquals(depois.at(-1)?.p_status, "esperando_sim");
});

Deno.test("#803 a equipe assumiu enquanto o modelo pensava: não envia e o pedido fica com a equipe", async () => {
  doModelo = [{ type: "text", text: "Certo!" }];
  envios = 0;
  const salvos = await turno([obs("cliente", "quero uma passagem", 5)], null, 0, [], {}, { fn_bot_pode_agir: "conversa em atendimento humano" });
  assertEquals([envios, salvos.at(-1)?.p_status], [0, "com_equipe"]);
});
