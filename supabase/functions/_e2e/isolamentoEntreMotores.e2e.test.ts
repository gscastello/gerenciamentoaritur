// A falha de um motor não corrompe o outro (#841, critério 8): o atendente do WhatsApp (rpc_bot_*) e o Assistente/memória
// (rpc_assistente_*, rpc_memoria_*) falham de forma independente. Sem rede, sem IA; só dados inventados.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.set("CHATWOOT_API_TOKEN", "chave-falsa");
Deno.env.set("CHATWOOT_ACCOUNT_ID", "1");

const chamadas: string[] = [];
let quebrar: RegExp | null = null;
const stub = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const req = new Request(entrada, init);
  const alvo = new URL(req.url).pathname.match(/\/rest\/v1\/(?:rpc\/)?(\w+)/)?.[1];
  if (alvo) chamadas.push(alvo);
  if (alvo && quebrar?.test(alvo)) return new Response(JSON.stringify({ message: "motor fora do ar" }), { status: 500, headers: { "content-type": "application/json" } });
  return await stub(entrada, init);
}) as typeof fetch;

const { whatsappService } = await import("../_shared/whatsappService.ts");
const { decidirPropostaVia } = await import("../_shared/assistenteDecidir.ts");
const { supabaseAdmin } = await import("../_shared/supabaseAdmin.ts");

const MOTOR_ASSISTENTE = /^(rpc_assistente_|rpc_memoria_|assistente_)/;
const MOTOR_WHATSAPP = /^(rpc_bot_|rpc_create_reservation|whatsapp_|bot_)/;

Deno.test("Assistente e memória fora do ar: a reserva do WhatsApp é criada e nenhuma chamada toca o Assistente", async () => {
  chamadas.length = 0;
  quebrar = MOTOR_ASSISTENTE;
  usarBanco({
    tabelas: { users: [{ id: "bot-1", name: "Bot WhatsApp" }] },
    rpc: { fn_effective_attendance_mode: "ia", rpc_bot_criar_reserva: { success: true, reservation_id: "r1" } },
  });
  const r = await whatsappService.createReservation("conv-1", {
    tripDate: "2030-01-10", direction: "ida", customerName: "Teste", customerPhone: "5598000000000",
    routePointCode: null, quantity: 1, unitPrice: null, status: "confirmada", extraData: { origem: "agente" }, waMessageId: "isol-1",
  });
  assertEquals((r as { success?: boolean }).success, true);
  assert(chamadas.includes("rpc_bot_criar_reserva"), "a reserva foi gravada pelo motor do WhatsApp");
  assertEquals(chamadas.filter((c) => MOTOR_ASSISTENTE.test(c)), [], "o WhatsApp nunca chama o motor do Assistente");
});

Deno.test("WhatsApp fora do ar: o Assistente decide a proposta pelo próprio motor e nunca chama rpc_bot_*", async () => {
  chamadas.length = 0;
  quebrar = MOTOR_WHATSAPP;
  const log: string[] = [];
  const r = await decidirPropostaVia(supabaseAdmin as never, {
    propostaId: "p1", decisao: "recusar", userId: "u1", correlationId: "c1", precoAtual: () => Promise.resolve(null),
  }, (nome) => log.push(nome));
  // recusar não precisa reler a linha: só o executor do Assistente é chamado (a resposta do stub é nula = FALHOU claro)
  assertEquals(chamadas.filter((c) => MOTOR_WHATSAPP.test(c)), [], "o Assistente nunca chama o motor do WhatsApp");
  assertEquals(chamadas.includes("rpc_assistente_decidir"), true);
  assertEquals(r.ok, false);
  assertEquals(r.codigo, "FALHOU");
  assert(log.includes("assistente_decisao"));
});

Deno.test("Assistente fora do ar: decidir devolve falha clara (sem sucesso inventado), e o WhatsApp segue criando", async () => {
  chamadas.length = 0;
  quebrar = MOTOR_ASSISTENTE;
  const r = await decidirPropostaVia(supabaseAdmin as never, {
    propostaId: "p1", decisao: "recusar", userId: "u1", correlationId: "c1", precoAtual: () => Promise.resolve(null),
  }, () => {});
  assertEquals([r.ok, r.codigo, r.replay, r.estado], [false, "FALHOU", false, null]);
  usarBanco({
    tabelas: { users: [{ id: "bot-1", name: "Bot WhatsApp" }] },
    rpc: { fn_effective_attendance_mode: "ia", rpc_bot_criar_reserva: { success: true, reservation_id: "r2" } },
  });
  const w = await whatsappService.createReservation("conv-1", {
    tripDate: "2030-01-10", direction: "ida", customerName: "Teste", customerPhone: "5598000000000",
    routePointCode: null, quantity: 1, unitPrice: null, status: "confirmada", extraData: { origem: "agente" }, waMessageId: "isol-2",
  });
  assertEquals((w as { success?: boolean }).success, true);
});
