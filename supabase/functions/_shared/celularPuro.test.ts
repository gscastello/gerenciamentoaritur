import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { aparelhoMorto, conteudoDoCelular } from "./celularPuro.ts";

Deno.test("conteúdo: título e texto do aviso, tag própria", () => {
  const c = conteudoDoCelular({ id: "a1", kind: "lotacao", title: "Ida 01/12 lotou", body: "15 de 15" });
  assertEquals(c, { title: "Ida 01/12 lotou", body: "15 de 15", tag: "aviso-a1", url: "/" });
});

Deno.test("conteúdo: texto longo é cortado com reticências e sem quebras", () => {
  const c = conteudoDoCelular({ id: "a2", kind: "pendencia", title: "x", body: `linha\n${"a".repeat(300)}` });
  assertEquals(c.body.length, 180);
  assertEquals(c.body.endsWith("…"), true);
  assertEquals(c.body.startsWith("linha a"), true);
});

Deno.test("conteúdo: sem título nem texto não quebra", () => {
  const c = conteudoDoCelular({ id: "a3", kind: "x", title: "", body: null });
  assertEquals(c.title, "AriTur");
  assertEquals(c.body, "");
});

Deno.test("aparelho morto só em 404/410", () => {
  assertEquals([404, 410, 400, 429, 500, 201].map(aparelhoMorto), [true, true, false, false, false, false]);
});
