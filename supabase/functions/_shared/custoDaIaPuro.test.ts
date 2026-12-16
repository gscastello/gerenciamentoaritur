import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { custoUsd } from "./assistentePuro.ts";
import { linhaBasica, linhaCompleta } from "./custoDaIaPuro.ts";

const uso = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 300 };
const MODELO = "claude-haiku-5-5";

Deno.test("custo igual ao de antes: custoUsd + pesquisas", () => {
  assertEquals(linhaBasica("agendado", MODELO, uso)?.custo_usd, custoUsd(MODELO, uso));
  const comPesquisa = { ...uso, server_tool_use: { web_search_requests: 3 } };
  assertEquals(linhaBasica("bairro", MODELO, comPesquisa)?.custo_usd, custoUsd(MODELO, comPesquisa) + 0.03);
});

Deno.test("sem uso ou custo zero: não grava", () => {
  assertEquals(linhaBasica("agendado", MODELO, null), null);
  assertEquals(linhaCompleta("agendado", MODELO, undefined), null);
  assertEquals(linhaCompleta("agendado", MODELO, {}), null);
});

Deno.test("grava os tokens do uso; extra é opcional", () => {
  const l = linhaCompleta("agendado", MODELO, uso)!;
  assertEquals([l.tokens_entrada, l.tokens_saida, l.tokens_cache_leitura, l.tokens_cache_escrita], [1000, 200, 500, 300]);
  assertEquals([l.pesquisas, l.chatwoot_conversation_id, l.operacao_id, l.latencia_ms, l.ferramentas], [null, null, null, null, null]);
  assertEquals(l.custo_usd, linhaBasica("agendado", MODELO, uso)!.custo_usd);
});

Deno.test("extra preenche os metadados", () => {
  const l = linhaCompleta("atendente", MODELO, { ...uso, server_tool_use: { web_search_requests: 2 } }, {
    conversationId: 42, operacaoId: "00000000-0000-0000-0000-000000000001", latenciaMs: 812.6, ferramentas: ["a", "b"],
  })!;
  assertEquals([l.pesquisas, l.chatwoot_conversation_id, l.latencia_ms, l.ferramentas], [2, 42, 813, ["a", "b"]]);
});
