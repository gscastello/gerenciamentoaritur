import { assertEquals } from "jsr:@std/assert";
import { montarDossie } from "./dossiePuro.ts";

Deno.test("dossiê: ordem de prioridade, ids e limites por fonte", () => {
  const d = montarDossie({
    campo_principal: "cidade_volta",
    falasCliente: Array.from({ length: 7 }, (_, i) => ({ msg: `m${i}`, texto: "x".repeat(200) })),
    falasEquipe: Array.from({ length: 4 }, (_, i) => ({ msg: `e${i}`, texto: "na rua sintetica" })),
    cadastro: { volta: "pirapemas", desde: "2099-01" },
    historico: { volta: { pirapemas: 4, cantanhede: 0 }, ida_destino: {} },
    lugares: [
      { nome: "Povoado Sintetico", tipo: "povoado", reservas: { pirapemas: 1 } },
      { nome: "Rua Sintetica", tipo: "rua", reservas: { pirapemas: 23, cantanhede: 0 }, mapa: ["pirapemas", "cantanhede"] },
    ],
    licoes: Array.from({ length: 5 }, () => ({ texto: "y".repeat(300) })),
    geral: { lugar: "Bairro", reservas: { pirapemas: 9 } },
  });
  assertEquals(d.itens.map((i) => i.id), ["F1", "F2", "F3", "F4", "F5", "E1", "E2", "E3", "K1", "H1", "L1", "L2", "B1", "B2", "B3"]);
  assertEquals((d.itens[0].trecho as string).length, 120);
  assertEquals(d.itens[10].nome, "Rua Sintetica"); // a rua vem primeiro
  assertEquals((d.itens[12].texto as string).length, 200);
  assertEquals(d.cortado, 0);
  assertEquals(d.itens.some((i) => i.fonte === "historico_geral"), false); // geral só com o resto vazio
});

Deno.test("dossiê: passou do teto, corta de baixo para cima e conta", () => {
  const d = montarDossie(
    { campo_principal: "cidade_volta", falasCliente: [{ msg: "m1", texto: "fico em cantanhede" }], licoes: [{ texto: "z".repeat(200) }, { texto: "w".repeat(200) }] },
    400,
  );
  assertEquals(JSON.stringify(d).length <= 400, true);
  assertEquals(d.itens[0].id, "F1");
  assertEquals(d.cortado > 0, true);
  assertEquals(d.itens.length + d.cortado, 3);
});

Deno.test("dossiê: histórico geral só quando não há nada mais; vazio fica vazio", () => {
  assertEquals(montarDossie({ campo_principal: "cidade_volta", geral: { lugar: "B", reservas: { cantanhede: 2 } } }).itens.map((i) => i.id), ["G1"]);
  assertEquals(montarDossie({ campo_principal: "cidade_volta", historico: { volta: { pirapemas: 0 } } }).itens, []);
});
