// Testes do replay de lição (parte pura). Só dados INVENTADOS. Rodar: deno test scripts/simulador
import { assert, assertEquals, assertNotEquals, assertRejects, assertThrows } from "jsr:@std/assert@1";
import { cadernoComLicao, cadernoUsavel, codigoDeSaida, codigoDoRelatorio, decidirReplay, type EntradaDoReplay, lerLicao, licaoNoPedido } from "./replayPuro.ts";
import { chaveRpc } from "./postgrest.ts";
import { sqlDasRpcs } from "./atualizar-espelho.ts";

const LICAO = { id: "l1", kind: "estilo_atendente", title: "Tom", content: "Responda sempre com bom dia." };
const l = (caso: string, resultado: string) => ({ caso, resultado });
const entrada = (o: Partial<EntradaDoReplay> = {}): EntradaDoReplay => ({
  licao: LICAO, baseSha: "abc1234", alteracoes: "", cadernoOk: true, pendentes: 0, em: "2026-12-22T00:00:00Z",
  base: [l("a", "certo"), l("b", "certo")], nova: [l("a", "certo"), l("b", "certo")], repBase: [], repNova: [], casosComLicaoNoPedido: 2, ...o,
});
const cinco = (r: string) => Array.from({ length: 5 }, () => [l("b", r)]);

Deno.test("lerLicao: exige os quatro campos", () => {
  assertEquals(lerLicao({ ...LICAO, title: "  Tom " }).title, "Tom");
  assertThrows(() => lerLicao({ ...LICAO, content: "" }), Error, "content");
  assertThrows(() => lerLicao(null));
});

Deno.test("caderno: usável só com success e lista; a lição extra entra no fim, sem duplicar", () => {
  assert(!cadernoUsavel(null) && !cadernoUsavel({ success: false, licoes: [] }) && !cadernoUsavel({ success: true }));
  const c = { success: true as const, itens: [], licoes: [{ id: "x", tipo: "fato", titulo: "A", texto: "b" }, { id: "l1", tipo: "velho", titulo: "T", texto: "t" }] };
  assert(cadernoUsavel(c));
  const n = cadernoComLicao(c, LICAO) as unknown as { licoes: { id: string; tipo: string; titulo: string; texto: string }[] };
  assertEquals(n.licoes.map((x) => x.id), ["x", "l1"]);
  assertEquals(n.licoes[1], { id: "l1", tipo: "estilo_atendente", titulo: "Tom", texto: "Responda sempre com bom dia." });
  assertEquals(c.licoes.length, 2); // não muda o original
});

Deno.test("licaoNoPedido: acha a linha do caderno dentro do JSON do pedido", () => {
  const pedido = { system: [{ text: `LIÇÕES DO CADERNO:\n- ${LICAO.title}: ${LICAO.content}` }], messages: [] };
  assert(licaoNoPedido(pedido, LICAO));
  assert(!licaoNoPedido({ system: [{ text: "nada" }], messages: [] }, LICAO));
});

Deno.test("sqlDasRpcs: --caderno pede o caderno mesmo sem falta no relatório", () => {
  assertEquals(sqlDasRpcs([]).length, 0);
  const [sql] = sqlDasRpcs([], 150, true);
  assert(sql.includes("rpc_caderno_do_atendente"));
  assertEquals(chaveRpc("rpc_caderno_do_atendente", {}), "rpc_caderno_do_atendente|{}");
});

Deno.test("replay: sem diferença e lição vista = aprovado (único que libera)", async () => {
  const r = await decidirReplay(entrada());
  assertEquals(r.veredito, "aprovado");
  assertEquals(codigoDeSaida(r.veredito), 0);
  assertEquals([r.casos, r.erros_base, r.erros_nova, r.base_sha], [2, 0, 0, "abc1234"]);
});

Deno.test("replay: lição que não chegou ao pedido = sem efeito (não libera)", async () => {
  const r = await decidirReplay(entrada({ casosComLicaoNoPedido: 0 }));
  assertEquals([r.veredito, r.motivo, codigoDeSaida(r.veredito)], ["sem_efeito_no_simulador", "licao_nao_chegou_ao_pedido", 3]);
});

Deno.test("replay: caderno indisponível ou nenhum caso = sem efeito, nunca aprovado", async () => {
  assertEquals((await decidirReplay(entrada({ cadernoOk: false, base: [], nova: [] }))).motivo, "caderno_indisponivel");
  assertEquals((await decidirReplay(entrada({ base: [], nova: [] }))).veredito, "sem_efeito_no_simulador");
});

Deno.test("replay: falta resposta ou repetição = incompleto", async () => {
  assertEquals((await decidirReplay(entrada({ pendentes: 2 }))).veredito, "incompleto");
  const dif = entrada({ nova: [l("a", "certo"), l("b", "errado")] });
  assertEquals((await decidirReplay(dif)).motivo, "faltam_repeticoes");
});

Deno.test("replay: nova erra mais que a base num caso = erro_novo; variação do modelo = aprovado", async () => {
  const nova = [l("a", "certo"), l("b", "errado")];
  const ruim = await decidirReplay(entrada({ nova, repNova: cinco("errado"), repBase: cinco("certo") }));
  assertEquals([ruim.veredito, ruim.erros_nova, ruim.rep, codigoDeSaida(ruim.veredito)], ["erro_novo", 1, 5, 1]);
  const variacao = await decidirReplay(entrada({ nova, repNova: cinco("errado"), repBase: cinco("errado") }));
  assertEquals(variacao.veredito, "aprovado");
});

Deno.test("código do relatório: estável, ignora ordem/duplicata dos casos e muda com lição, casos ou versão", async () => {
  const e = { licao: LICAO, casos: ["b", "a", "a"], baseSha: "abc1234", alteracoes: "" };
  const c = await codigoDoRelatorio(e);
  assertEquals(c.length, 64);
  assertEquals(c, await codigoDoRelatorio({ ...e, casos: ["a", "b"] }));
  for (const outro of [{ ...e, licao: { ...LICAO, content: "outro" } }, { ...e, casos: ["a"] }, { ...e, baseSha: "def" }, { ...e, alteracoes: "x" }]) {
    assertNotEquals(c, await codigoDoRelatorio(outro));
  }
  assertEquals((await decidirReplay(entrada())).codigo, await codigoDoRelatorio({ ...e, casos: ["a", "b"] }));
});

Deno.test("lerLicao: arquivo torto derruba o replay", async () => {
  await assertRejects(async () => await Promise.resolve(lerLicao({})), Error);
});
