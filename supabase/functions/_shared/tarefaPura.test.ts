import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { chaveDaComunicacao, chaveDaRodada, classificar, ESTADOS_DA_TAREFA, TIPOS_DE_TAREFA, podeTransicionar, proximaTentativa } from "./tarefaPura.ts";

const agora = new Date("2026-12-15T15:00:00Z");
const c = { tentativas: 1, max: 3, agora, proximaEm: null };

Deno.test("transições válidas e inválidas", () => {
  assert(podeTransicionar("pendente", "em_execucao", c));
  assert(podeTransicionar("pendente", "cancelada", c));
  assert(podeTransicionar("em_execucao", "concluida", c));
  assert(podeTransicionar("em_execucao", "falhou", c));
  assert(podeTransicionar("em_execucao", "aguardando_humano", c));
  assert(podeTransicionar("falhou", "aguardando_humano", c));
  assert(podeTransicionar("aguardando_humano", "concluida", c));
  assert(podeTransicionar("aguardando_humano", "cancelada", c));
  assert(!podeTransicionar("pendente", "concluida", c));
  assert(!podeTransicionar("em_execucao", "pendente", c));
  assert(!podeTransicionar("cancelada", "em_execucao", c));
  for (const para of ESTADOS_DA_TAREFA) assert(!podeTransicionar("concluida", para, c), `concluida -> ${para}`);
});

Deno.test("falhou -> em_execucao exige tentativa sobrando e espera cumprida", () => {
  const depois = new Date(agora.getTime() + 60_000);
  assert(podeTransicionar("falhou", "em_execucao", { ...c, proximaEm: agora }));
  assert(!podeTransicionar("falhou", "em_execucao", { ...c, proximaEm: depois }));
  assert(!podeTransicionar("falhou", "em_execucao", { ...c, tentativas: 3 }));
});

Deno.test("backoff 2^n minutos com teto de 60", () => {
  const min = (n: number) => (proximaTentativa(n, agora).getTime() - agora.getTime()) / 60_000;
  assertEquals([1, 2, 3, 5, 6, 7, 20].map(min), [2, 4, 8, 32, 60, 60, 60]);
});

Deno.test("classificar erros", () => {
  assertEquals(classificar(new Error("fetch failed")), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar(new Error("Request timeout")), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar({ status: 503 }), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar({ status: 429 }), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar(new Error("HTTP 502 bad gateway")), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar({ status: 422 }), { recuperavel: false, gravidade: "alta" });
  assertEquals(classificar(new Error("status 403")), { recuperavel: false, gravidade: "alta" });
  assertEquals(classificar(new Error("violates check constraint")), { recuperavel: false, gravidade: "alta" });
  assertEquals(classificar("coisa estranha"), { recuperavel: true, gravidade: "media" });
  assertEquals(classificar(undefined), { recuperavel: true, gravidade: "media" });
});

Deno.test("chave da rodada: hora de São Luís, blocos de 5 min", () => {
  assertEquals(chaveDaRodada("lembrete_rodada", new Date("2026-12-15T15:07:59Z")), "lembrete_rodada:2026-12-15T12:05");
  assertEquals(chaveDaRodada("revisor_rodada", new Date("2026-12-15T15:04:59Z")), "revisor_rodada:2026-12-15T12:00");
  // 02:30Z do dia 16 ainda é 23:30 do dia 15 em São Luís
  assertEquals(chaveDaRodada("sentinela_rodada", new Date("2026-12-16T02:30:00Z")), "sentinela_rodada:2026-12-15T23:30");
  // meia-noite local vira 00, não 24
  assertEquals(chaveDaRodada("sentinela_rodada", new Date("2026-12-16T03:01:00Z")), "sentinela_rodada:2026-12-16T00:00");
});

Deno.test("chave da comunicação: uma por conversa e mensagem", () => {
  assertEquals(chaveDaComunicacao("c1", "9"), "op:c1:9");
});

Deno.test("TIPOS_DE_TAREFA espelha o check do banco (198, que mantém os da 173)", async () => {
  const sql = await Deno.readTextFile(new URL("../../../database/198-tarefa-de-comunicacao.sql", import.meta.url));
  const lista = /check \(tipo in \(([^)]*)\)\)/.exec(sql)![1];
  const doBanco = [...lista.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  assertEquals([...TIPOS_DE_TAREFA].sort(), doBanco);
  assert(TIPOS_DE_TAREFA.includes("auditor"));
});
