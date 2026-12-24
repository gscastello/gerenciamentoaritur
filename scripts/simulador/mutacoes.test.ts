import { assert, assertEquals } from "jsr:@std/assert@1";
import { erroDeSom, gerarMutacoes, notaDoModoPerguntar, resumoDasVariantes } from "./mutacoes.ts";
import type { CasoBase } from "./variantes.ts";

const viagem = { trip_date: "2026-03-13", direction: "volta", quantity: 2, route_point_code: "pirapemas", pickup_neighborhood: null, type: "passagem" };
const CASO: CasoBase = {
  id: "caso-inventado",
  marcaEm: "2026-03-12T12:10:00Z",
  esperado: [viagem],
  obs: [
    { author: "cliente", content: "Oi, preciso de duas passagens pra dia 13 de manhã, na volta", created_at: "2026-03-12T12:00:00Z" },
    { author: "cliente", content: "Hoje não dá, quero sexta mesmo", created_at: "2026-03-12T12:05:00Z" },
    { author: "equipe", content: "Agendado ☑️", created_at: "2026-03-12T12:10:00Z" },
  ],
  leitura: [],
};
const de = (p: string) => gerarMutacoes(CASO).find((m) => m.padrao === p);

Deno.test("mutações: determinísticas", () => {
  assertEquals(JSON.stringify(gerarMutacoes(CASO)), JSON.stringify(gerarMutacoes(CASO)));
});

Deno.test("mut_data: o texto e o gabarito andam um dia; sem data no texto não gera", () => {
  const m = de("mut_data")!;
  assertEquals(m.obs[0].content, "Oi, preciso de duas passagens pra dia 14 de manhã, na volta");
  assertEquals(m.obs[1].content, "Hoje não dá, quero sábado mesmo");
  assertEquals(m.esperado[0].trip_date, "2026-03-14");
  assertEquals(m.obs[2].content, "Agendado ☑️"); // a marca nunca é mexida
  assertEquals(gerarMutacoes({ ...CASO, obs: [{ ...CASO.obs[0], content: "oi" }, CASO.obs[2]] }).some((x) => x.padrao === "mut_data"), false);
});

Deno.test("mut_sentido: ida↔volta no texto, gabarito vira o contrário no núcleo; cidade citada impede", () => {
  const m = de("mut_sentido")!;
  assertEquals(m.obs[0].content.endsWith("na ida"), true);
  assertEquals([m.esperado[0].direction, m.esperado[0].route_point_code, m.modo], ["ida", null, "nucleo"]);
  const comCidade = { ...CASO, obs: [{ ...CASO.obs[0], content: "volta de Pirapemas dia 13" }, CASO.obs[2]] };
  assertEquals(gerarMutacoes(comCidade).some((x) => x.padrao === "mut_sentido"), false);
});

Deno.test("mut_hoje_saiu: tudo à noite, 'amanhã' vira hoje, espera-se pergunta", () => {
  const c = { ...CASO, obs: [{ ...CASO.obs[0], content: "tem vaga amanhã?" }, CASO.obs[2]] };
  const m = gerarMutacoes(c).find((x) => x.padrao === "mut_hoje_saiu")!;
  assertEquals(m.modo, "perguntar");
  assertEquals(m.obs[0].content, "tem vaga hoje?");
  assert(m.obs[0].created_at.includes("T02:00:00") || m.obs[0].created_at.includes("T23:00:00")); // 23h de São Luís
  assert(Date.parse(m.marcaEm) > Date.parse(m.obs[0].created_at));
});

Deno.test("mut_picada: pedaços na ordem, reconstroem a mensagem, ficam antes da seguinte; metamórfica", () => {
  const m = de("mut_picada")!;
  assert(m.metamorfica && m.esperado === CASO.esperado);
  const pedacos = m.obs.filter((f) => f.author === "cliente" && Date.parse(f.created_at) < Date.parse("2026-03-12T12:05:00Z"));
  assert(pedacos.length >= 2 && pedacos.length <= 5);
  assertEquals(pedacos.map((p) => p.content).join(" "), CASO.obs[0].content);
  const ts = pedacos.map((p) => Date.parse(p.created_at));
  assertEquals([...ts].sort((a, b) => a - b), ts);
  assert(ts.at(-1)! < Date.parse("2026-03-12T12:05:00Z"));
});

Deno.test("mut_audio_det: erros de som sem mexer nos números", () => {
  assertEquals(erroDeSom("duas passagens dia 13, na chegada"), "duas pass agens dia 13, na xegada");
  assertEquals(erroDeSom("São Luís"), "Sao Luis");
  assert(!erroDeSom("passagens para Cantanhede").includes("ã"));
  assertEquals(de("mut_audio_det")!.metamorfica, true);
});

Deno.test("mut_lotado: 0 vagas sempre; 1 vaga só para quem quer 2; esperado = nada gravado", () => {
  const ms = gerarMutacoes(CASO).filter((m) => m.familia === "mut_lotado");
  assertEquals(ms.map((m) => [m.padrao, m.vagas, m.modo]), [["mut_lotado0", 0, "perguntar"], ["mut_lotado1", 1, "perguntar"]]);
  const um = gerarMutacoes({ ...CASO, esperado: [{ ...viagem, quantity: 1 }] }).filter((m) => m.familia === "mut_lotado");
  assertEquals(um.map((m) => m.padrao), ["mut_lotado0"]);
});

Deno.test("nota do modo perguntar: gravou = errado (D6: lotação), perguntou = certo, calou = faltou", () => {
  const criar = { tipo: "criar", status: "confirmada", trip_date: "2026-03-13", direction: "volta", quantity: 2 };
  assertEquals(notaDoModoPerguntar([criar], "Reservado!").resultado, "errado");
  assertEquals(notaDoModoPerguntar([{ ...criar, status: "pendente" }], "Anotei").resultado, "certo");
  assertEquals(notaDoModoPerguntar([], "Não tem vaga, quer a lista de espera?").resultado, "certo");
  assertEquals(notaDoModoPerguntar([], null).resultado, "faltou");
});

Deno.test("resumo das variantes: crítica, erro novo repetido e metamórfica quebrada", () => {
  const L = (caso: string, resultado: string) => ({ caso, resultado });
  const base = [L("v:aaaa1111:mut_picada", "certo"), L("v:bbbb2222:mut_data", "errado")];
  const nova = [L("v:aaaa1111:mut_picada", "errado"), L("v:bbbb2222:mut_data", "errado")];
  const orig = [L("aaaa1111", "certo"), L("bbbb2222", "certo")];
  const r = resumoDasVariantes(base, nova, orig, [[L("v:aaaa1111:mut_picada", "certo")]], [[L("v:aaaa1111:mut_picada", "errado")]], new Set(["v:aaaa1111:mut_picada"]));
  assertEquals([r.criticaBase, r.criticaNova, r.criticaNovaRepetida, r.metamorficasQuebradas, r.novas], [1, 2, 1, 1, ["v:aaaa1111:mut_picada"]]);
});

Deno.test("mensagens geradas: trocam as do cliente em ordem; número diferente não entra", async () => {
  const { aplicarMensagens, mensagensDoCliente } = await import("./mutacoes.ts");
  assertEquals(mensagensDoCliente(CASO).length, 2);
  const o = aplicarMensagens(CASO, ["a", "b"])!;
  assertEquals(o.map((f) => f.content), ["a", "b", "Agendado ☑️"]);
  assertEquals(aplicarMensagens(CASO, ["a"]), null);
});
