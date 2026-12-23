import { assert, assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import { assinatura, bootstrapDif, diferentes, gate, type EntradaDoGate, kappa, mcnemarExato, paresAutonomia, paresRuim, wilson } from "./avaliarPura.ts";

Deno.test("assinatura: errado de preço e errado de sentido são diferentes (D4)", () => {
  const base = [{ caso: "a", resultado: "errado", diferencas: ["preço 25 ≠ 30"] }, { caso: "b", resultado: "certo" }];
  const nova = [{ caso: "a", resultado: "errado", diferencas: ["sentido ida ≠ volta"] }, { caso: "b", resultado: "certo", diferencas: [] }];
  assertEquals(diferentes(nova, base), ["a"]);
  // número de reserva não conta; a ordem das diferenças também não
  const x = { caso: "c", resultado: "errado", diferencas: ["b", "a 123456789"] };
  const y = { caso: "c", resultado: "errado", diferencas: ["a 987654321", "b"] };
  assertEquals(assinatura(x), assinatura(y));
});

Deno.test("wilson: 0 de 1469 tem teto perto de 0,26%", () => {
  const w = wilson(0, 1469);
  assertEquals(w.baixo, 0);
  assertAlmostEquals(w.alto, 0.0026, 0.0002);
  assertEquals(wilson(0, 0).alto, 1);
});

Deno.test("mcnemar exato: números de livro", () => {
  assertEquals(mcnemarExato(0, 5), 1);
  assertEquals(mcnemarExato(5, 0), 0.03125);
  assertEquals(mcnemarExato(0, 0), 1);
  assertAlmostEquals(mcnemarExato(3, 7), 0.9453125, 1e-9);
});

Deno.test("pares: ruim e autonomia, pareados por caso", () => {
  const base = [{ caso: "a", resultado: "certo" }, { caso: "b", resultado: "errado" }, { caso: "c", resultado: "certo" }, { caso: "d", resultado: "pendente" }];
  const nova = [{ caso: "a", resultado: "errado" }, { caso: "b", resultado: "certo" }, { caso: "c", resultado: "pendente" }, { caso: "d", resultado: "certo" }, { caso: "e", resultado: "errado" }];
  assertEquals(paresRuim(base, nova), { b: 1, c: 1, n: 4 });
  assertEquals(paresAutonomia(base, nova), { b: 1, c: 1 });
});

Deno.test("bootstrap: mesmo dado, mesmo número; sem diferença o IC cobre 0", () => {
  const p = [...Array(50)].map((_, i) => ({ base: i < 5, nova: i < 5 }));
  assertEquals(bootstrapDif(p), bootstrapDif(p));
  const r = bootstrapDif(p);
  assert(r.baixo <= 0 && r.alto >= 0 && r.dif === 0);
  const pior = [...Array(100)].map((_, i) => ({ base: false, nova: i < 30 }));
  assert(bootstrapDif(pior).baixo > 0);
});

Deno.test("kappa: acordo total, acaso e caso degenerado", () => {
  assertEquals(kappa([["a", "a"], ["b", "b"]]).kappa, 1);
  assertEquals(kappa([["a", "a"], ["a", "a"]]).kappa, 1);
  const k = kappa([["a", "a"], ["a", "b"], ["b", "a"], ["b", "b"]]);
  assertEquals([k.concordancia, k.kappa], [0.5, 0]);
});

const BOA: EntradaDoGate = {
  casosAtivos: 10, casosBase: 10, casosNova: 10, pendentes: 0, falhasBase: [], falhasNova: [], ruimBase: 1, ruimNova: 1,
  mcnemar: { b: 0, c: 0 }, erroNovo: [], autonomia: { b: 0, c: 0 },
  variantes: { criticaBase: 0, criticaNova: 0, criticaNovaRepetida: 0, metamorficasQuebradas: 0 },
  juiz: { concordancia: 0.97, fnSemTeste: 0, desacordosSemAdjudicar: 0 }, vazamento: 0, calibracao: { concordancia: 0.9, kappa: 0.7 },
};

Deno.test("gate: aprovada só com tudo medido e ok; sem G4–G7 é indicativa; erro novo reprova", () => {
  assertEquals(gate(BOA).status, "aprovada");
  assertEquals(gate({ ...BOA, variantes: null, juiz: null, vazamento: null, calibracao: null }).status, "indicativa");
  assertEquals(gate({ ...BOA, variantes: null, juiz: null, vazamento: null, calibracao: null }).naoMedidos, ["G4", "G5", "G6", "G7"]);
  assertEquals(gate({ ...BOA, calibracao: { concordancia: 0.7, kappa: 0.8 } }).status, "indicativa");
  assertEquals(gate({ ...BOA, erroNovo: ["a"] }).status, "reprovada");
  assertEquals(gate({ ...BOA, pendentes: 2 }).itens.G1.ok, false);
  assertEquals(gate({ ...BOA, casosNova: 9 }).itens.G1.ok, false);
  // falha de encanamento: mesma lista nas duas versões passa; só na nova não
  assertEquals(gate({ ...BOA, falhasBase: ["x"], falhasNova: ["x"] }).itens.G1.ok, true);
  assertEquals(gate({ ...BOA, falhasNova: ["x"] }).itens.G1.ok, false);
  // G3: piorou, mas o McNemar não distingue de variação
  assertEquals(gate({ ...BOA, ruimNova: 3, mcnemar: { b: 2, c: 1 } }).itens.G3.ok, true);
  assertEquals(gate({ ...BOA, ruimNova: 9, ruimBase: 1, mcnemar: { b: 8, c: 0 } }).itens.G3.ok, false);
  assert(gate({ ...BOA, autonomia: { b: 9, c: 0 } }).aviso);
  assertEquals(gate(BOA).limites.g7.concordancia, 0.85);
});
