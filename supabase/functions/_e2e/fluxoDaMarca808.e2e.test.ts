// Marcas da equipe no webhook: reenvio, entregas simultâneas e falha no meio (issue #808). Sem rede.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");

// a tabela das reivindicações com memória (o stubBanco não grava)
let eventos = new Map<string, string>();
let foraDoAr = false;
const banco = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  if (foraDoAr) throw new Error("fora do ar");
  const req = new Request(entrada, init);
  const url = new URL(req.url);
  if (!url.pathname.endsWith("/bot_eventos_processados")) return await banco(req);
  const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), { status, headers: { "content-type": "application/json" } });
  const corpo = req.method === "GET" ? null : await req.json();
  const chave = url.searchParams.get("chave")?.slice(3) ?? corpo.chave;
  if (req.method === "GET") {
    return eventos.has(chave) ? json({ chave }) : json({ code: "PGRST116", message: "0 linhas" }, 406);
  }
  if (req.method === "POST") {
    const jaTem = eventos.has(chave);
    if (jaTem && req.headers.get("prefer")?.includes("ignore-duplicates")) return json([], 201);
    eventos.set(chave, new Date().toISOString());
    return json([{ chave }], 201);
  }
  const antesDe = url.searchParams.get("processado_em")?.slice(3);
  if (!eventos.has(chave) || (antesDe && eventos.get(chave)! >= antesDe)) return json([]);
  eventos.set(chave, corpo.processado_em);
  return json([{ chave }]);
}) as typeof fetch;

const { tratarMarcaDaEquipe } = await import("../_shared/fluxoDaMarca.ts");
const { bancoResponde } = await import("../_shared/eventoProcessado.ts");

const marca = (texto: string, mensagemId = 7) => ({ autor: "equipe", texto, mensagemId, telefone: "98900000001", chatwootConversationId: 1 });
function acoes(o: { falhar?: () => boolean; semReserva?: boolean; resultado?: string } = {}) {
  const feito: string[] = [];
  return {
    feito,
    lancar: async () => {
      await new Promise((r) => setTimeout(r, 10));
      if (o.falhar?.()) throw new Error("morreu no meio");
      feito.push("lancar");
    },
    revisar: () => Promise.resolve(void feito.push("revisar")).then(() => ({ semReserva: !!o.semReserva, resultado: o.resultado })),
    ehDeOutro: () => Promise.resolve(false),
  };
}

Deno.test("Agendado: entregas simultâneas e reenvio rodam uma vez só", async () => {
  eventos = new Map();
  const a = acoes();
  await Promise.all([tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a), tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a)]);
  await tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a);
  assertEquals(a.feito, ["lancar"]);
});

Deno.test("falha no meio libera o reenvio; reivindicação velha (função morta) expira", async () => {
  eventos = new Map();
  let vez = 0;
  const a = acoes({ falhar: () => ++vez === 1 });
  await tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a).catch(() => {});
  await tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a);
  assertEquals(a.feito, ["lancar"]);
  eventos = new Map([["agendado-7", new Date(Date.now() - 6 * 60_000).toISOString()]]);
  await tratarMarcaDaEquipe(marca("Agendado ☑️"), "w1", a);
  assertEquals(a.feito, ["lancar", "lancar"]);
});

Deno.test("Atualizado: sem reserva vale como Agendado; revisão com erro roda de novo; cliente não dispara", async () => {
  eventos = new Map();
  const semReserva = acoes({ semReserva: true });
  await tratarMarcaDaEquipe(marca("Atualizado ☑️"), "w1", semReserva);
  assertEquals(semReserva.feito, ["revisar", "lancar"]);
  const comErro = acoes({ resultado: "erro" });
  await tratarMarcaDaEquipe(marca("Atualizado ☑️", 8), "w1", comErro);
  await tratarMarcaDaEquipe(marca("Atualizado ☑️", 8), "w1", comErro);
  assertEquals(comErro.feito, ["revisar", "revisar"]);
  const doCliente = acoes();
  await tratarMarcaDaEquipe({ ...marca("Agendado ☑️", 9), autor: "cliente" }, "w1", doCliente);
  assertEquals(doCliente.feito, []);
});

Deno.test("banco respondendo ou não", async () => {
  usarBanco({ tabelas: {}, rpc: {} });
  assertEquals(await bancoResponde(), true);
  foraDoAr = true;
  assertEquals(await bancoResponde(100), false);
  foraDoAr = false;
});
