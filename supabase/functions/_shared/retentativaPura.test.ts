import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { comRetentativa, esperaMs, MENSAGEM_ESGOTOU, ModeloIndisponivelError, statusRepetivel } from "./retentativaPura.ts";

/** fetch simulado: cada item é um status (Response) ou um Error (rede/timeout); conta as chamadas. */
function simulado(respostas: (number | Error)[]) {
  const estado = { chamadas: 0, esperas: [] as number[] };
  const fazer = () => {
    const r = respostas[Math.min(estado.chamadas++, respostas.length - 1)];
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(new Response(r === 200 ? "{}" : "falhou", { status: r }));
  };
  const op = { dormir: (ms: number) => { estado.esperas.push(ms); return Promise.resolve(); }, aleatorio: () => 1 };
  return { estado, fazer, op };
}

Deno.test("statusRepetivel: só 429 e 5xx", () => {
  assertEquals([200, 400, 401, 404, 429, 500, 503, 529].map(statusRepetivel), [false, false, false, false, true, true, true, true]);
});

Deno.test("esperaMs: exponencial com teto e jitter de 0 a 100%", () => {
  assertEquals([1, 2, 3, 4, 5].map((t) => esperaMs(t, () => 1)), [1000, 2000, 4000, 8000, 8000]);
  assertEquals(esperaMs(3, () => 0), 0);
  assertEquals(esperaMs(3, () => 0.5), 2000);
  assertEquals(esperaMs(1, () => 7), 1000); // sorteio fora de 0..1 não passa do teto
});

Deno.test("429 e depois 200: 2 chamadas e sucesso", async () => {
  const s = simulado([429, 200]);
  const r = await comRetentativa(s.fazer, s.op);
  assertEquals([r.status, s.estado.chamadas, s.estado.esperas], [200, 2, [1000]]);
});

Deno.test("500, 500 e 200: 3 chamadas, esperas crescentes", async () => {
  const s = simulado([500, 500, 200]);
  const r = await comRetentativa(s.fazer, s.op);
  assertEquals([r.status, s.estado.chamadas, s.estado.esperas], [200, 3, [1000, 2000]]);
});

Deno.test("429 sempre: esgota no teto de 3 chamadas e lança a mensagem clara, sem 4ª chamada", async () => {
  const s = simulado([429]);
  const e = await assertRejects(() => comRetentativa(s.fazer, s.op), ModeloIndisponivelError);
  assertEquals([e.message, s.estado.chamadas], [MENSAGEM_ESGOTOU, 3]);
  assertEquals(MENSAGEM_ESGOTOU, "O Arion não respondeu agora. Nada foi alterado.");
  assertEquals(e.detalhe.includes("API 429"), true);
});

Deno.test("4xx que não é 429 (400, 401, 404): 1 chamada, devolve a resposta para o chamador tratar", async () => {
  for (const status of [400, 401, 404]) {
    const s = simulado([status]);
    const r = await comRetentativa(s.fazer, s.op);
    assertEquals([r.status, s.estado.chamadas, s.estado.esperas.length], [status, 1, 0]);
  }
});

Deno.test("timeout/rede: tenta de novo e se recupera; se persistir, esgota", async () => {
  const timeout = new DOMException("timeout", "TimeoutError");
  const s = simulado([timeout, 200]);
  assertEquals((await comRetentativa(s.fazer, s.op)).status, 200);
  const t = simulado([timeout]);
  const e = await assertRejects(() => comRetentativa(t.fazer, t.op), ModeloIndisponivelError);
  assertEquals([t.estado.chamadas, e.detalhe.includes("rede/timeout")], [3, true]);
});

Deno.test("orçamento de tempo: se esperar estouraria o teto, não repete (timeout de 90 s não vira 270 s)", async () => {
  const s = simulado([new DOMException("timeout", "TimeoutError")]);
  let relogio = 0;
  const fazer = () => { relogio += 90_000; return s.fazer(); };
  await assertRejects(() => comRetentativa(fazer, { ...s.op, agora: () => relogio }), ModeloIndisponivelError);
  assertEquals(s.estado.chamadas, 1);
});

Deno.test("maxTentativas = 1 desliga a retentativa", async () => {
  const s = simulado([500]);
  await assertRejects(() => comRetentativa(s.fazer, { ...s.op, maxTentativas: 1 }), ModeloIndisponivelError);
  assertEquals(s.estado.chamadas, 1);
});
