// Mensagem que não dá para registrar e reenvio do webhook (issue #803). Sem rede.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { mensagemJaProcessada, umaVezPorEvento } = await import("../_shared/eventoProcessado.ts");
const { whatsappService } = await import("../_shared/whatsappService.ts");

Deno.test("só pula com prova de que terminou", async () => {
  let rodou = 0;
  const rodar = () => Promise.resolve(void rodou++);
  usarBanco({ tabelas: {}, rpc: {} });
  await umaVezPorEvento("agendado-1", rodar);
  usarBanco({ tabelas: { bot_eventos_processados: [{ chave: "agendado-1" }] }, rpc: {} });
  await umaVezPorEvento("agendado-1", rodar);
  assertEquals(rodou, 1);
  usarBanco({ tabelas: { whatsapp_messages: [{ wa_message_id: "cw-1", processamento: "em_processamento" }, { wa_message_id: "cw-2", processamento: "concluida" }] }, rpc: {} });
  assertEquals([await mensagemJaProcessada("cw-1"), await mensagemJaProcessada("cw-2"), await mensagemJaProcessada("cw-3")], [false, true, false]);
});

Deno.test("mensagem não registrada vira uma pendência por conversa", async () => {
  let abertas = 0;
  const rpc = { rpc_open_support_ticket: () => ({ success: !!++abertas }) };
  usarBanco({ tabelas: {}, rpc });
  await whatsappService.avisarMensagemNaoProcessada("w1", "98900000001");
  usarBanco({ tabelas: { support_tickets: [{ id: "t1", status: "aberta", subject: "Mensagem do cliente não processada" }] }, rpc });
  await whatsappService.avisarMensagemNaoProcessada("w1", "98900000001");
  assertEquals(abertas, 1);
});
