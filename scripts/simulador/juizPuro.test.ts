import { assert, assertEquals } from "jsr:@std/assert@1";
import { compararComCodigo, conferirLinha, embaralhar, montarDossie, resumoParaOGate } from "./juizPuro.ts";

const E = {
  turnos: [{ em: "t1", cliente: ["Quero ir pra São Luís SEXTA"], resposta: "Qual o bairro?" }, { em: "t2", cliente: ["Bairro Fulano"], sintetico: true, resposta: "Reservado!" }],
  acoes: [{ tipo: "criar", trip_date: "2026-03-13", direction: "volta", quantity: 1, reservation_id: "segredo" }],
  esperado: [{ trip_date: "2026-03-13", direction: "volta", quantity: 1, unit_price: 25 }],
  marcaEm: "2026-03-12T14:20:00-03:00",
};

Deno.test("dossiê: cego (sem versão), id pelo conteúdo, sem ids de reserva", async () => {
  const d = await montarDossie(E);
  assertEquals(d.dossie, (await montarDossie(E)).dossie);
  assert(d.dossie !== (await montarDossie({ ...E, acoes: [] })).dossie);
  assertEquals(d.conversa.map((c) => c.autor), ["cliente", "atendente", "sintetico", "atendente"]);
  assert(!JSON.stringify(d).includes("segredo") && !JSON.stringify(d).includes("nova") && !JSON.stringify(d).includes("base"));
  assertEquals([d.dia_da_marca, d.hora_da_marca], ["2026-03-12", "14:20"]);
});

Deno.test("juiz: prova inventada é anulada; trecho literal (sem acento/caixa) vale; errado sem item de pé vira sem_prova", async () => {
  const d = await montarDossie(E);
  const ok = conferirLinha({ dossie: d.dossie, veredito: "certo", itens: { dia: { v: "ok", prova: "sao luis  sexta" }, preco: { v: "ok" } }, confianca: "alta" }, d);
  assert(typeof ok !== "string" && ok.itens.dia.v === "ok" && ok.anulados.length === 0);
  const inventada = conferirLinha({ dossie: d.dossie, veredito: "errado", itens: { dia: { v: "errado", prova: "quero ir sábado" } }, confianca: "alta" }, d);
  assert(typeof inventada !== "string");
  assertEquals([inventada.itens.dia.v, inventada.anulados, inventada.sem_prova], ["nao_se_aplica", ["dia"], true]);
  // item errado de pé força o veredito errado
  const forte = conferirLinha({ dossie: d.dossie, veredito: "certo", itens: { sentido: { v: "errado", prova: "Quero ir pra São Luís" } }, confianca: "alta" }, d);
  assert(typeof forte !== "string" && forte.veredito === "errado");
  // forma torta
  assertEquals(conferirLinha({ dossie: "x", veredito: "certo", itens: {} }, d), "dossie_fora_do_lote");
  assertEquals(conferirLinha({ dossie: d.dossie, veredito: "talvez", itens: {} }, d), "veredito_invalido");
  assertEquals(conferirLinha({ dossie: d.dossie, veredito: "certo", itens: { inventado: { v: "ok" } } }, d), "item_invalido:inventado");
});

Deno.test("embaralhar: mesma semente, mesma ordem; é permutação", () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8];
  assertEquals(embaralhar(xs), embaralhar(xs));
  assertEquals([...embaralhar(xs)].sort(), xs);
  assert(embaralhar(xs).join() !== xs.join());
});

Deno.test("juiz × código: concordância, κ, desacordos e resumo do gate", () => {
  const p = (dossie: string, codigo: string, juiz: string) => ({ dossie, caso: dossie, versao: "nova" as const, codigo, juiz: juiz as never });
  const c = compararComCodigo([p("a", "certo", "certo"), p("b", "certo", "certo"), p("c", "errado", "errado"), p("d", "certo", "errado"), p("e", "falha", "certo")]);
  assertEquals([c.n, c.concordancia, c.desacordos.map((x) => x.dossie)], [4, 0.75, ["d"]]);
  const r = resumoParaOGate(c, []);
  assertEquals([r.desacordosSemAdjudicar, r.fnSemTeste], [1, 0]);
  const r2 = resumoParaOGate(c, [{ dossie: "d", quem_tem_razao: "juiz", tipo: "FN" }]);
  assertEquals([r2.desacordosSemAdjudicar, r2.fnSemTeste, r2.fn], [0, 1, 1]);
});
