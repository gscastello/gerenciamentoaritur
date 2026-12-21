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

import { estadoDaMensagem } from "./idempotenciaPura.ts";
Deno.test("estadoDaMensagem: concluida, ignorada e falhou sem texto do erro", () => {
  assertEquals(estadoDaMensagem({}), { estado: "concluida", erro: null });
  assertEquals(estadoDaMensagem({ ignorada: true }), { estado: "ignorada", erro: null });
  assertEquals(estadoDaMensagem({ erro: new TypeError("fone 5598 999") }), { estado: "falhou", erro: "TypeError" });
  assertEquals(estadoDaMensagem({ erro: { code: "HUMAN_MODE_ACTIVE" } }), { estado: "falhou", erro: "HUMAN_MODE_ACTIVE" });
});

Deno.test("desconhecido tenta de novo antes de desistir", async () => {
  let n = 0;
  const chamar = () => Promise.resolve(++n < 3 ? { data: null, error: { message: "x" } } : { data: "novo", error: null });
  assertEquals([await reivindicar(chamar, [0, 0]), n], ["novo", 3]);
});
