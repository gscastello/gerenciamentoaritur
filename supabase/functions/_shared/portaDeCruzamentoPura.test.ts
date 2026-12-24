import { assertEquals } from "jsr:@std/assert";
import { type Evidencias, vereditoDaCidade } from "./portaDeCruzamentoPura.ts";

type Caso = { nome: string; escolhida: string; evid: Evidencias; prova: { cliente_disse?: boolean }; veredito: string; bot_pode_gravar: boolean };

// Mesmos casos do teste SQL: lidos do próprio arquivo, entre CASOS-INICIO e CASOS-FIM.
const sql = await Deno.readTextFile(new URL("../../../database/tests/53-porta-de-cruzamento.sql", import.meta.url));
const bloco = sql.split("-- CASOS-INICIO")[1]?.split("-- CASOS-FIM")[0] ?? "[]";
const casos = JSON.parse(bloco) as Caso[];

Deno.test("porta: os casos do SQL existem", () => {
  assertEquals(casos.length >= 15, true, `só ${casos.length} casos lidos`);
});

for (const c of casos) {
  Deno.test(`porta: ${c.nome}`, () => {
    const v = vereditoDaCidade(c.evid, c.escolhida, c.prova);
    assertEquals({ veredito: v.veredito, bot_pode_gravar: v.bot_pode_gravar }, { veredito: c.veredito, bot_pode_gravar: c.bot_pode_gravar });
  });
}
