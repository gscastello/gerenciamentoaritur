import { assert, assertEquals } from "jsr:@std/assert@1";
import { ferramentasDasInstrucoes, idDoLote, irmaoDoPedido, montarLotes, validarSaida } from "./lotesPuro.ts";

const FERR = new Set(["criar_reserva", "responder"]);
const ctx = (jaExistem: string[] = []) => ({ chaves: new Set(["k1", "k2", "k3"]), ferramentas: FERR, jaExistem: new Set(jaExistem) });
const linha = (o: unknown) => JSON.stringify(o);

Deno.test("lote: o id não depende da ordem e muda com o conteúdo", async () => {
  assertEquals(await idDoLote(["b", "a"]), await idDoLote(["a", "b"]));
  assert((await idDoLote(["a"])).startsWith("r-") && (await idDoLote(["a"])) !== (await idDoLote(["a", "b"])));
});

Deno.test("lote: agrupa por instruções e modelo, parte no tamanho, sem modelo = sonnet, triagem força um modelo", async () => {
  const ps = [
    { chave: "a", modelo: "haiku" as const, instrucoes: "i1.txt" },
    { chave: "b", modelo: "sonnet" as const, instrucoes: "i1.txt" },
    { chave: "c", modelo: null, instrucoes: "i1.txt" },
    { chave: "d", modelo: "haiku" as const, instrucoes: "i2.txt" },
  ];
  const ls = await montarLotes(ps, { haiku: 40, sonnet: 25 });
  assertEquals(ls.map((l) => [l.modelo, l.instrucoes, l.chaves]), [["haiku", "i1.txt", ["a"]], ["haiku", "i2.txt", ["d"]], ["sonnet", "i1.txt", ["b", "c"]]]);
  assertEquals((await montarLotes(ps, { haiku: 40, sonnet: 25 })).map((l) => l.lote), ls.map((l) => l.lote)); // estável
  assertEquals((await montarLotes(ps, { haiku: 2, sonnet: 2 }, "haiku")).map((l) => l.chaves.length), [2, 1, 1]);
});

Deno.test("saída: valida a linha, descarta a torta, primeira resposta vence, parcial é aproveitada", () => {
  const texto = [
    linha({ chave: "k1", content: [{ type: "text", text: "oi" }] }),
    linha({ chave: "k1", content: [{ type: "text", text: "outra" }] }), // repetida: a primeira vence
    linha({ chave: "k2", content: [{ type: "tool_use", name: "criar_reserva", input: { a: 1 } }] }),
    linha({ chave: "zzz", content: [{ type: "text", text: "x" }] }), // fora do lote
    linha({ chave: "k3", content: [{ type: "tool_use", name: "inventada", input: {} }] }),
    linha({ chave: "k3", content: [] }),
    linha({ chave: "k3", content: [{ type: "text", text: "  " }] }),
    linha({ chave: "k3", content: [{ type: "tool_use", name: "responder", input: [] }] }),
    '{"chave":"k3","content":[{"type":"te', // cortada pelo limite
  ].join("\n");
  const r = validarSaida(texto, ctx());
  assertEquals(r.validas.map((v) => v.chave), ["k1", "k2"]);
  assertEquals((r.validas[0].content[0] as { text: string }).text, "oi");
  assertEquals(r.invalidas, ["chave_fora_do_lote", "ferramenta_desconhecida:inventada", "content_vazio", "texto_vazio", "input_nao_e_objeto", "json_invalido"]);
  assertEquals(r.jaTinham, 1);
});

Deno.test("saída: resposta que já existe em disco não é sobrescrita", () => {
  const r = validarSaida(linha({ chave: "k1", content: [{ type: "text", text: "nova" }] }), ctx(["k1"]));
  assertEquals([r.validas.length, r.jaTinham], [0, 1]);
});

Deno.test("ferramentas: lidas do arquivo de instruções", () => {
  const txt = `regras...\n\n=== FERRAMENTAS (JSON) ===\n[{"name":"criar_reserva","input_schema":{}},{"name":"responder"}]\n`;
  assertEquals([...ferramentasDasInstrucoes(txt)], ["criar_reserva", "responder"]);
  assertEquals(ferramentasDasInstrucoes("sem ferramentas").size, 0);
});

Deno.test("lote: repetições da mesma conversa (irmãs) nunca caem no mesmo lote", async () => {
  const corpo = (rep: number, c: string) => `MODELO: haiku\nREP: ${rep}\nINSTRUCOES FIXAS: instrucoes-x.txt (ler uma vez)\n\n${c}`;
  assertEquals(await irmaoDoPedido(corpo(1, "oi")), await irmaoDoPedido(corpo(51, "oi")));
  assert((await irmaoDoPedido(corpo(1, "oi"))) !== (await irmaoDoPedido(corpo(1, "tchau"))));
  const ps = [];
  for (const conversa of ["a", "b", "c"]) for (let rep = 0; rep < 5; rep++) ps.push({ chave: `${conversa}${rep}`.padEnd(32, "0"), modelo: "haiku" as const, instrucoes: "i", irmao: conversa });
  const ls = await montarLotes(ps, { haiku: 40, sonnet: 25 });
  assertEquals(ls.length, 5);
  for (const l of ls) assertEquals(new Set(l.chaves.map((c) => c[0])).size, l.chaves.length);
  assertEquals(ls.flatMap((l) => l.chaves).length, 15);
});
