import { assertEquals } from "jsr:@std/assert";
import { reivindicar, traduzirReivindicacao } from "./idempotenciaPura.ts";

Deno.test("traduz retorno do banco", () => {
  assertEquals(traduzirReivindicacao({ data: "novo", error: null }), "novo");
  assertEquals(traduzirReivindicacao({ data: "processado", error: null }), "processado");
  assertEquals(traduzirReivindicacao({ data: null, error: { message: "x" } }), "desconhecido");
  assertEquals(traduzirReivindicacao({ data: "novo", error: { message: "x" } }), "desconhecido");
  assertEquals(traduzirReivindicacao({ data: "qualquer", error: null }), "desconhecido");
  assertEquals(traduzirReivindicacao(null), "desconhecido");
});

Deno.test("falha de consulta (erro ou exceção) vira desconhecido e não lança", async () => {
  assertEquals(await reivindicar(() => Promise.resolve({ data: null, error: { message: "timeout" } })), "desconhecido");
  assertEquals(await reivindicar(() => Promise.reject(new Error("rede"))), "desconhecido");
});

Deno.test("duas entregas do mesmo id: só uma é 'novo'", async () => {
  const vistos = new Set<string>();
  const fake = (id: string) => () => {
    const dup = vistos.has(id);
    vistos.add(id);
    return Promise.resolve({ data: dup ? "processado" : "novo", error: null });
  };
  assertEquals(await reivindicar(fake("wamid.1")), "novo");
  assertEquals(await reivindicar(fake("wamid.1")), "processado");
  assertEquals(await reivindicar(fake("wamid.2")), "novo");
});
