import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { executarReenvios, type DepsReenvio, type TarefaDeReenvio } from "./reenvio.ts";
import { ATRASOS_DO_REENVIO_MIN, decidirReenvio, MAX_REENVIOS, proximoReenvio } from "./reenvioPuro.ts";

const T0 = new Date("2026-12-22T12:00:00Z");

Deno.test("próxima tentativa: 1, 5 e 15 min; depois da 3ª esgotou", () => {
  assertEquals(ATRASOS_DO_REENVIO_MIN, [1, 5, 15]);
  assertEquals(MAX_REENVIOS, 3);
  assertEquals([0, 1, 2].map((n) => (proximoReenvio(n, T0)!.getTime() - T0.getTime()) / 60_000), [1, 5, 15]);
  assertEquals(proximoReenvio(3, T0), null);
  assertEquals(proximoReenvio(-4, T0)!.getTime() - T0.getTime(), 60_000);
});

Deno.test("decisão: já entregue, bot sem poder agir ou sem texto nunca reenvia", () => {
  const base = { jaEntregue: false, motivoDeNaoPoderAgir: null, texto: "Confirmado" };
  assertEquals(decidirReenvio(base), { acao: "reenviar" });
  assertEquals(decidirReenvio({ ...base, jaEntregue: true }), { acao: "dispensar", motivo: "ja_entregue" });
  assertEquals(decidirReenvio({ ...base, motivoDeNaoPoderAgir: "conversa em atendimento humano" }), { acao: "dispensar", motivo: "bot_nao_pode_agir" });
  assertEquals(decidirReenvio({ ...base, texto: "  " }), { acao: "dispensar", motivo: "sem_texto" });
  assertEquals(decidirReenvio({ ...base, texto: undefined }), { acao: "dispensar", motivo: "sem_texto" });
});

function fakes(over: Partial<{ entregue: boolean; motivo: string | null; quebraEnvio: boolean }> = {}) {
  const enviados: string[] = [];
  const resolvidos: unknown[][] = [];
  const t: TarefaDeReenvio = { id: "t1", chave: "op:c:1", dados: { conversation_id: "c", chatwoot: 9, texto: "Confirmado", botoes: false } };
  const deps: DepsReenvio = {
    pegar: () => Promise.resolve([t]),
    jaEntregue: () => Promise.resolve(over.entregue ?? false),
    motivoDeNaoPoderAgir: () => Promise.resolve(over.motivo ?? null),
    enviar: (e) => (over.quebraEnvio ? Promise.reject(new Error("status 500")) : (enviados.push(e.texto), Promise.resolve())),
    resolver: (...a) => (resolvidos.push(a), Promise.resolve()),
  };
  return { deps, enviados, resolvidos };
}

Deno.test("reenvia o mesmo texto e conclui como entregue", async () => {
  const f = fakes();
  assertEquals(await executarReenvios(f.deps), { entregues: 1, dispensadas: 0, falhas: 0 });
  assertEquals(f.enviados, ["Confirmado"]);
  assertEquals(f.resolvidos, [["t1", "entregue", "reenviado"]]);
});

Deno.test("já chegou: não envia de novo", async () => {
  const f = fakes({ entregue: true });
  await executarReenvios(f.deps);
  assertEquals(f.enviados, []);
  assertEquals(f.resolvidos, [["t1", "entregue", "ja_entregue"]]);
});

Deno.test("conversa com a equipe, modo não-ia ou sombra: não envia e escala para a equipe", async () => {
  const f = fakes({ motivo: "conversa em atendimento humano" });
  assertEquals(await executarReenvios(f.deps), { entregues: 0, dispensadas: 1, falhas: 0 });
  assertEquals(f.enviados, []);
  assertEquals(f.resolvidos, [["t1", "escalar", "bot_nao_pode_agir"]]);
});

Deno.test("envio que falha vira 'falhou' (o banco decide a próxima espera ou a equipe)", async () => {
  const f = fakes({ quebraEnvio: true });
  assertEquals(await executarReenvios(f.deps), { entregues: 0, dispensadas: 0, falhas: 1 });
  assertEquals(f.resolvidos, [["t1", "falhou", "status 500"]]);
});

Deno.test("banco fora ao pegar nunca lança", async () => {
  const f = fakes();
  assertEquals(await executarReenvios({ ...f.deps, pegar: () => Promise.reject(new Error("rede")) }), { entregues: 0, dispensadas: 0, falhas: 0 });
});

Deno.test("a data da tarefa vai para a conferência de entrega (qualquer saída depois dela conta)", async () => {
  const f = fakes();
  const vistos: unknown[] = [];
  const t: TarefaDeReenvio = { id: "t1", chave: "k", criado_em: "2026-12-22T12:00:00Z", dados: { conversation_id: "c", chatwoot: 9, texto: "Oi", botoes: false } };
  await executarReenvios({ ...f.deps, pegar: () => Promise.resolve([t]), jaEntregue: (...a) => (vistos.push(a), Promise.resolve(true)) });
  assertEquals(vistos, [["c", "k", "2026-12-22T12:00:00Z"]]);
  assertEquals(f.enviados, []);
});
