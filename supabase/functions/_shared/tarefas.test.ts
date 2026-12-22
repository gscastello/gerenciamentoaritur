import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { comTarefa, type DepsTarefa, registrarFalhaDeComunicacao } from "./tarefas.ts";
import { erroCurto } from "./tarefaPura.ts";

function fakes(quebra?: "iniciar" | "terminar") {
  const chamadas: unknown[][] = [];
  const deps: DepsTarefa = {
    agora: () => new Date("2026-12-15T15:03:00Z"),
    iniciar: (...a) => {
      chamadas.push(["iniciar", ...a]);
      return quebra === "iniciar" ? Promise.reject(new Error("rede")) : Promise.resolve("t1");
    },
    terminar: (...a) => {
      chamadas.push(["terminar", ...a]);
      return quebra === "terminar" ? Promise.reject(new Error("rede")) : Promise.resolve();
    },
  };
  return { chamadas, deps };
}

Deno.test("rodada normal não grava nada", async () => {
  const f = fakes();
  assertEquals(await comTarefa("lembrete_rodada", (a) => (a({ falhas: 0 }), Promise.resolve(7)), f.deps), 7);
  assertEquals(f.chamadas.length, 0);
});

Deno.test("exceção: registra falhou e relança o mesmo erro", async () => {
  const f = fakes();
  const erro = new Error("status 500 no envio");
  const e = await assertRejects(() => comTarefa("revisor_rodada", () => Promise.reject(erro), f.deps));
  assert(e === erro);
  assertEquals(f.chamadas.map((c) => c[0]), ["iniciar", "terminar"]);
  assertEquals(f.chamadas[0][1], "revisor_rodada");
  assertEquals(f.chamadas[0][2], "revisor_rodada:2026-12-15T12:00");
  assertEquals(f.chamadas[1][4], "media");
});

Deno.test("falhas > 0: registra e devolve o resultado", async () => {
  const f = fakes();
  const r = await comTarefa("sentinela_rodada", (a) => (a({ falhas: 2, total: 5 }), Promise.resolve("ok")), f.deps);
  assertEquals(r, "ok");
  assertEquals(f.chamadas.map((c) => c[0]), ["iniciar", "terminar"]);
  assertEquals(f.chamadas[1][2], { falhas: 2, total: 5 });
});

Deno.test("RPC que falha não derruba a rodada", async () => {
  for (const q of ["iniciar", "terminar"] as const) {
    assertEquals(await comTarefa("lembrete_rodada", (a) => (a({ falhas: 1 }), Promise.resolve(1)), fakes(q).deps), 1);
    await assertRejects(() => comTarefa("lembrete_rodada", () => Promise.reject(new Error("x")), fakes(q).deps), Error, "x");
  }
});

Deno.test("erro sai sem telefone, e-mail e com corte", () => {
  const e = erroCurto(new Error("falha com 5598981234567 e fulano@exemplo.com " + "x".repeat(300)));
  assert(!/\d{8}/.test(e) && !e.includes("@"));
  assertEquals(e.length, 200);
  assertEquals(erroCurto("status 500"), "status 500");
});

Deno.test("comunicação: envio falhou depois de gravar vira tarefa de gravidade alta, só com ids e erro sem número", async () => {
  const f = fakes();
  await registrarFalhaDeComunicacao("conv-1", "42", 2, new Error("falhou para 5598999990000"), f.deps);
  assertEquals(f.chamadas, [
    ["iniciar", "comunicacao", "op:conv-1:42", { feitos: 2 }],
    ["terminar", "t1", { feitos: 2 }, "falhou para [número]", "alta"],
  ]);
});

Deno.test("comunicação: falha ao registrar nunca lança", async () => {
  await registrarFalhaDeComunicacao("conv-1", "42", 1, new Error("x"), fakes("iniciar").deps);
});
