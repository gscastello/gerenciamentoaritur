// Fase 7 (Arion 2.0 §10): cenários 1, 3, 5 e 15 pelo CHAMADOR de verdade (whatsappService) com a RPC simulada.
// Sem rede, sem IA, sem secrets: só dados inventados. Rodar:
//   deno test --allow-env supabase/functions/_e2e/fase7Cenarios.e2e.test.ts
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.set("CHATWOOT_API_TOKEN", "chave-falsa");
Deno.env.set("CHATWOOT_ACCOUNT_ID", "1");

// O stubBanco sempre responde 200; aqui cada RPC pode virar erro HTTP, falha de rede ou resposta própria.
type Resposta = { status?: number; corpo?: unknown } | "rede";
const chamadas: { rpc: string; corpo: Record<string, unknown> }[] = [];
const respostas: Record<string, Resposta | ((corpo: Record<string, unknown>) => Resposta)> = {};
const stub = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const req = new Request(entrada, init);
  const rpc = new URL(req.url).pathname.match(/\/rest\/v1\/rpc\/(\w+)/)?.[1];
  if (rpc && rpc in respostas) {
    const corpo = req.method === "POST" ? await req.clone().json() : {};
    chamadas.push({ rpc, corpo });
    const r = typeof respostas[rpc] === "function" ? (respostas[rpc] as (c: Record<string, unknown>) => Resposta)(corpo) : respostas[rpc];
    if (r === "rede") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(r.corpo ?? null), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }
  if (rpc) chamadas.push({ rpc, corpo: req.method === "POST" ? await req.clone().json() : {} });
  return await stub(entrada, init);
}) as typeof fetch;

const { whatsappService, WhatsappServiceError } = await import("../_shared/whatsappService.ts");

function preparar(modo: unknown, rpcs: Record<string, Resposta | ((c: Record<string, unknown>) => Resposta)> = {}) {
  chamadas.length = 0;
  for (const k of Object.keys(respostas)) delete respostas[k];
  usarBanco({ tabelas: { users: [{ id: "bot-1", name: "Bot WhatsApp" }] }, rpc: {} });
  respostas.fn_effective_attendance_mode = { corpo: modo };
  Object.assign(respostas, rpcs);
}
const mutacoes = () => chamadas.filter((c) => c.rpc !== "fn_effective_attendance_mode" && c.rpc !== "rpc_operacao_registrar");
const PEDIDO = {
  detalhes: {}, mover: { trip_date: "2026-12-20", direction: "volta", route_point_code: "rodoviaria" } as { trip_date: string; direction: string; route_point_code: string } | null,
  quantidade: 4 as number | null, extra: null, resumo: ["viagem", "quantidade"],
};
const alterar = () => whatsappService.alterarReserva("conv-1", "res-1", PEDIDO);

// ---- cenário 1: alteração simultânea de viagem + quantidade (all-or-nothing numa RPC só) ---------------------
Deno.test("c1: viagem e quantidade vão numa única RPC atômica (nunca duas chamadas separadas)", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { success: true } } });
  await alterar();
  const m = mutacoes();
  assertEquals(m.length, 1);
  assertEquals(m[0].rpc, "rpc_bot_alterar_reserva");
  assertEquals(m[0].corpo.p_quantity, 4);
  assertEquals((m[0].corpo.p_move as { direction: string }).direction, "volta");
});

Deno.test("c1: RPC com erro HTTP lança erro verdadeiro (nunca sucesso) e nada mais é gravado", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { status: 500, corpo: { message: "deadlock detected" } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assert(/Falha ao alterar/.test(e.message));
  assertEquals(mutacoes().map((c) => c.rpc), ["rpc_bot_alterar_reserva"]);
});

Deno.test("c1: falha de rede na RPC também é erro verdadeiro, sem gravação parcial", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: "rede" });
  await assertRejects(alterar, Error);
  assertEquals(mutacoes().length, 1);
});

Deno.test("c1: quantidade acima da vaga: recusa do banco vira 'Não há vagas' (MOVE_REJECTED), sem sucesso", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { success: false, message: "CAPACIDADE: restam 2 vagas na Volta de 20/12" } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "MOVE_REJECTED");
  assertEquals(e.message, "Não há vagas para essa mudança.");
});

Deno.test("c1: viagem inexistente: a mensagem de recusa do banco sobe como está, com código MOVE_REJECTED", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { success: false, message: "Viagem não encontrada" } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assertEquals(e.message, "Viagem não encontrada");
  assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "MOVE_REJECTED");
});

Deno.test("c1: resposta vazia da RPC (sem success) é recusa, nunca sucesso", async () => {
  for (const corpo of [null, {}, { success: false }, { ok: true }]) {
    preparar("ia", { rpc_bot_alterar_reserva: { corpo } });
    await assertRejects(alterar, WhatsappServiceError);
  }
});

Deno.test("c1: o banco recusa por modo (BOT_NAO_PODE_AGIR) mesmo com a checagem inicial 'ia': vira BOT_BLOQUEADO", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { code: "BOT_NAO_PODE_AGIR", message: "humano assumiu" } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "BOT_BLOQUEADO");
});

// ---- cenário 3: humano assume a conversa ----------------------------------------------------------------------
Deno.test("c3: modo humano antes da operação: recusa com HUMAN_MODE_ACTIVE e NENHUMA gravação é tentada", async () => {
  preparar("humano", { rpc_bot_alterar_reserva: { corpo: { success: true } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "HUMAN_MODE_ACTIVE");
  assertEquals(mutacoes().length, 0);
});

Deno.test("c3: qualquer modo que não seja exatamente 'ia' recusa (híbrido, nulo, vazio, maiúsculas)", async () => {
  for (const modo of ["hibrido", null, "", "IA", "ia ", undefined]) {
    preparar(modo ?? null, { rpc_bot_alterar_reserva: { corpo: { success: true } } });
    const e = await assertRejects(alterar, WhatsappServiceError);
    assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "HUMAN_MODE_ACTIVE", String(modo));
    assertEquals(mutacoes().length, 0);
  }
});

Deno.test("c3: consulta do modo falhou (banco fora): a IA NÃO age (não presume que pode)", async () => {
  preparar("ia", { fn_effective_attendance_mode: { status: 500, corpo: { message: "connection refused" } }, rpc_bot_alterar_reserva: { corpo: { success: true } } });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assert(/Falha ao checar modo/.test(e.message));
  assertEquals(mutacoes().length, 0);
});

Deno.test("c3: as demais ações do bot também param em modo humano (criar, confirmar, cancelar, mover, desembarque, comprovante)", async () => {
  preparar("humano");
  const acoes: [string, () => Promise<unknown>][] = [
    ["criar", () => whatsappService.createReservation("conv-1", {})],
    ["confirmar", () => whatsappService.confirmReservation("conv-1", "res-1")],
    ["cancelar", () => whatsappService.cancelReservation("conv-1", "res-1")],
    ["mover", () => whatsappService.moveReservation("conv-1", "res-1", { tripDate: "2026-12-20", direction: "ida", routePointCode: "rodoviaria" })],
    ["desembarque", () => whatsappService.setDropoffLocation("conv-1", "res-1", "Centro")],
    ["comprovante", () => whatsappService.markProofReceived("conv-1", "pay-1")],
  ];
  for (const [nome, fn] of acoes) {
    const e = await assertRejects(fn, WhatsappServiceError, undefined, nome);
    assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "HUMAN_MODE_ACTIVE", nome);
  }
  assertEquals(mutacoes().length, 0);
});

Deno.test("c3: humano assume DURANTE a operação (1ª checagem 'ia', gravação recusada pelo banco): erro, nada concluído", async () => {
  let n = 0;
  preparar("ia", {
    fn_effective_attendance_mode: () => ({ corpo: ++n === 1 ? "ia" : "humano" }),
    rpc_bot_alterar_reserva: { corpo: { code: "BOT_NAO_PODE_AGIR", message: "Conversa em atendimento humano" } },
  });
  const e = await assertRejects(alterar, WhatsappServiceError);
  assertEquals((e as InstanceType<typeof WhatsappServiceError>).code, "BOT_BLOQUEADO");
});

// ---- cenário 15 e 5: auditoria/registro e banco indisponível ---------------------------------------------------
Deno.test("c15: com mensagemId a operação é registrada; registro que falha (RPC fora) não derruba a alteração já feita", async () => {
  preparar("ia", {
    rpc_bot_alterar_reserva: { corpo: { success: true } },
    rpc_operacao_registrar: { status: 500, corpo: { message: "registro fora" } },
  });
  const logs: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    await whatsappService.alterarReserva("conv-1", "res-1", PEDIDO, { mensagemId: 77 });
  } finally {
    console.error = original;
  }
  assert(chamadas.some((c) => c.rpc === "rpc_bot_alterar_reserva"));
  assert(chamadas.some((c) => c.rpc === "rpc_operacao_registrar"));
  assert(logs.some((l) => l.includes("bot_erro")), "falha de registro precisa virar evento nomeado");
});

Deno.test("c15: registro 'em_execucao' vem ANTES da gravação e leva a chave estável da mensagem", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { success: true } }, rpc_operacao_registrar: { corpo: null } });
  await whatsappService.alterarReserva("conv-1", "res-1", PEDIDO, { mensagemId: 77 });
  const ordem = chamadas.map((c) => c.rpc).filter((r) => r.startsWith("rpc_"));
  assertEquals(ordem[0], "rpc_operacao_registrar");
  assert(ordem.indexOf("rpc_bot_alterar_reserva") > 0);
  const reg = chamadas.find((c) => c.rpc === "rpc_operacao_registrar")!.corpo;
  assertEquals(reg.p_chave, "cw-77-alterar-res-1");
  assertEquals(reg.p_estado, "em_execucao");
});

Deno.test("c15: gravação que falha com registro ligado grava 'falhou' e o erro sobe igual (nunca 'concluida')", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { status: 500, corpo: { message: "x" } }, rpc_operacao_registrar: { corpo: null } });
  await assertRejects(() => whatsappService.alterarReserva("conv-1", "res-1", PEDIDO, { mensagemId: 78 }), WhatsappServiceError);
  const estados = chamadas.filter((c) => c.rpc === "rpc_operacao_registrar").map((c) => c.corpo.p_estado);
  assertEquals(estados, ["em_execucao", "falhou"]);
});

Deno.test("c5: banco fora na releitura: a operação NÃO é registrada como 'concluida' (fica parcial)", async () => {
  preparar("ia", { rpc_bot_alterar_reserva: { corpo: { success: true } }, rpc_operacao_registrar: { corpo: null } });
  // sem a tabela reservations no banco simulado a releitura volta vazia, como se o banco não respondesse
  await whatsappService.alterarReserva("conv-1", "res-1", PEDIDO, { mensagemId: 79 });
  const estados = chamadas.filter((c) => c.rpc === "rpc_operacao_registrar").map((c) => c.corpo.p_estado);
  assertEquals(estados.at(-1), "parcialmente_concluida");
});
