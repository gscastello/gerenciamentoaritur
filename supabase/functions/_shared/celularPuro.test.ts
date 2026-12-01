import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { aparelhoMorto, conteudoDoCelular } from "./celularPuro.ts";

const HOJE = "2026-11-30";
const vagas = (restam: number | null, trip_date = HOJE, direction = "volta") =>
  conteudoDoCelular(
    { id: "v", kind: "lotacao", title: "Restam — volta", body: "longo", trip_date, direction, meta: restam == null ? { trip_id: "t" } : { restam } },
    HOJE,
  ).title;

Deno.test("a frase vai no título, sem texto embaixo, e tag própria", () => {
  const c = conteudoDoCelular({ id: "a1", kind: "lotacao", title: "x", trip_date: HOJE, direction: "ida", meta: { restam: 3 } }, HOJE);
  assertEquals(c, { title: "Apenas 3 vagas restantes na ida de hoje!", body: "", tag: "aviso-a1", url: "/" });
});

Deno.test("vagas: contagem regressiva, singular e lotação", () => {
  assertEquals(vagas(5), "Apenas 5 vagas restantes na volta de hoje!");
  assertEquals(vagas(1), "Apenas 1 vaga restante na volta de hoje!");
  assertEquals(vagas(null), "A volta de hoje lotou!");
});

Deno.test("vagas: amanhã, outro dia e virada de mês", () => {
  assertEquals(vagas(4, "2026-12-01"), "Apenas 4 vagas restantes na volta de amanhã!");
  assertEquals(vagas(2, "2026-12-03", "ida"), "Apenas 2 vagas restantes na ida de 03/12!");
});

Deno.test("vagas sem data ou com número estranho caem no título", () => {
  assertEquals(conteudoDoCelular({ id: "x", kind: "lotacao", title: "Restam 2", meta: { restam: 2 } }, HOJE).title, "Restam 2");
  assertEquals(vagas(0), "Restam — volta");
});

Deno.test("pendência e cancelamento usam o texto; os outros, o título", () => {
  const c = (kind: string) => conteudoDoCelular({ id: "k", kind, title: "Título", body: "Texto" }, HOJE).title;
  assertEquals([c("pendencia"), c("cancelamento"), c("mudanca_embarque"), c("vencimento")], ["Texto", "Texto", "Título", "Título"]);
});

Deno.test("texto longo é cortado com reticências e sem quebras", () => {
  const c = conteudoDoCelular({ id: "a2", kind: "pendencia", title: "x", body: `linha\n${"a".repeat(300)}` }, HOJE);
  assertEquals(c.title.length, 180);
  assertEquals(c.title.endsWith("…"), true);
  assertEquals(c.title.startsWith("linha a"), true);
});

Deno.test("sem título nem texto não quebra", () => {
  assertEquals(conteudoDoCelular({ id: "a3", kind: "x", title: "", body: null }, HOJE).title, "AriTur");
});

Deno.test("aparelho morto só em 404/410", () => {
  assertEquals([404, 410, 400, 429, 500, 201].map(aparelhoMorto), [true, true, false, false, false, false]);
});
