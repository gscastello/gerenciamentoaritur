import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { camposDivergentes, desfechoDaVarredura, estadoPelaVerificacao, operacaoParada } from "./operacaoPura.ts";
import { type Registro, executarComRegistro } from "./operacaoRegistro.ts";

const op = { chave: "k", conversationId: "c", acao: "criar" as const, pedido: { trip_date: "2026-12-20", direction: "ida", quantity: 2, status: "confirmada" as const } };
const ok = { trip_date: "2026-12-20", direction: "ida", quantity: 2, status: "confirmada" };

function fakes(linha: unknown, falhaRegistro = false) {
  const reg: Registro[] = [];
  return {
    reg,
    deps: {
      registrar: (r: Registro) => {
        reg.push(r);
        return falhaRegistro ? Promise.reject(new Error("rede")) : Promise.resolve();
      },
      reler: () => Promise.resolve(linha as never),
    },
  };
}

Deno.test("sucesso verificado: em_execucao -> concluida", async () => {
  const f = fakes(ok);
  const r = await executarComRegistro(op, () => Promise.resolve({ reservation_id: "r1" }), (d) => d.reservation_id, f.deps);
  assertEquals(r.reservation_id, "r1");
  assertEquals(f.reg.map((x) => x.estado), ["em_execucao", "concluida"]);
  assertEquals(f.reg[1].reservationId, "r1");
});

Deno.test("divergiu: parcialmente_concluida e evento só com nomes de campo", async () => {
  const f = fakes({ ...ok, quantity: 3 });
  const antes = console.error;
  const logs: string[] = [];
  console.error = (x: string) => logs.push(x);
  try {
    await executarComRegistro(op, () => Promise.resolve({ reservation_id: "r1" }), (d) => d.reservation_id, f.deps);
  } finally {
    console.error = antes;
  }
  assertEquals(f.reg[1].estado, "parcialmente_concluida");
  const ev = JSON.parse(logs[0]);
  assertEquals(ev.evento, "bot_verificacao_divergiu");
  assertEquals(ev.campos, ["quantidade"]);
  assert(!logs[0].includes("esperado"));
});

Deno.test("gravação lança: falhou e o erro sobe igual", async () => {
  const f = fakes(ok);
  const erro = Object.assign(new Error("x"), { code: "BOT_BLOQUEADO" });
  await assertRejects(() => executarComRegistro(op, () => Promise.reject(erro), () => null, f.deps), Error, "x");
  assertEquals(f.reg.map((x) => x.estado), ["em_execucao", "falhou"]);
  assertEquals(f.reg[1].dados, { erro: "BOT_BLOQUEADO" });
});

Deno.test("falha de registro não impede a reserva", async () => {
  const f = fakes(ok, true);
  const antes = console.error;
  console.error = () => {};
  try {
    const r = await executarComRegistro(op, () => Promise.resolve({ reservation_id: "r1" }), (d) => d.reservation_id, f.deps);
    assertEquals(r.reservation_id, "r1");
  } finally {
    console.error = antes;
  }
});

Deno.test("releitura que não acha: parcialmente_concluida (não prova nem refuta)", async () => {
  const f = fakes(null);
  const antes = console.error;
  console.error = () => {};
  try {
    await executarComRegistro(op, () => Promise.resolve({ reservation_id: "r1" }), (d) => d.reservation_id, f.deps);
  } finally {
    console.error = antes;
  }
  assertEquals(f.reg[1].estado, "parcialmente_concluida");
});

Deno.test("decisões puras de tempo e desfecho", () => {
  const agora = new Date("2026-12-15T12:00:00Z");
  assert(operacaoParada("em_execucao", "2026-12-15T11:57:00Z", agora));
  assert(!operacaoParada("em_execucao", "2026-12-15T11:59:00Z", agora));
  assert(!operacaoParada("concluida", "2026-12-15T10:00:00Z", agora));
  assertEquals(desfechoDaVarredura(ok, { ok: true }), "concluida");
  assertEquals(desfechoDaVarredura(ok, { ok: false }), "interrompida");
  assertEquals(desfechoDaVarredura(null, { ok: true }), "interrompida");
  assertEquals(estadoPelaVerificacao(null, { ok: false }), "parcialmente_concluida");
  assertEquals(camposDivergentes(["data: esperado a, lido b", "status: esperado c, lido vazio"]), ["data", "status"]);
});
