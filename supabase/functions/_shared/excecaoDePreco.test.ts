import { assertEquals } from "jsr:@std/assert";
import { decidirExcecao, lerPedidoDeExcecao, montarListaDeExcecoes } from "./excecaoDePreco.ts";

const ID = "11111111-2222-3333-4444-555555555555";

Deno.test("lê o pedido: id uuid e aprovar booleano; ator nunca vem do corpo", () => {
  assertEquals(lerPedidoDeExcecao({ excecao_id: ID, aprovar: false, p_actor: "x" }), { ok: true, id: ID, aprovar: false });
  assertEquals(lerPedidoDeExcecao({ excecao_id: "abc", aprovar: true }).ok, false);
  assertEquals(lerPedidoDeExcecao({ excecao_id: ID, aprovar: "sim" }).ok, false);
  assertEquals(lerPedidoDeExcecao(null).ok, false);
});

Deno.test("lista: pendentes todas, decididas só as 5 mais novas, nomes de quem pediu e decidiu", () => {
  const base = { id: ID, valor_oficial: "100.00", valor_solicitado: "80", justificativa: "cliente antigo", created_by: "u1" };
  const linhas = [
    { ...base, id: "p1", estado: "pendente", created_at: "2026-12-01T10:00:00Z", decidida_por: null },
    { ...base, id: "p2", estado: "pendente", created_at: "2026-12-02T10:00:00Z", valor_oficial: null, decidida_por: null },
    ...Array.from({ length: 7 }, (_, i) => ({ ...base, id: `d${i}`, estado: i % 2 ? "recusada" : "aprovada", created_at: `2026-11-0${i + 1}T10:00:00Z`, decidida_por: "u2", decidida_em: "2026-12-03T00:00:00Z" })),
  ];
  const r = montarListaDeExcecoes(linhas, { u1: "Ana", u2: "Beto" });
  assertEquals(r.pendentes.map((x) => x.id), ["p2", "p1"]);
  assertEquals(r.pendentes[0].valor_oficial, null); // sem preço na tabela não vira 0
  assertEquals(r.pendentes[1], { id: "p1", estado: "pendente", valor_oficial: 100, valor_solicitado: 80, justificativa: "cliente antigo", pediu: "Ana", decidiu: null, criada_em: "2026-12-01T10:00:00Z", decidida_em: null });
  assertEquals(r.decididas.length, 5);
  assertEquals(r.decididas[0].id, "d6");
  assertEquals(r.decididas[0].decidiu, "Beto");
  assertEquals(montarListaDeExcecoes([{ ...base, estado: "pendente", created_at: "x" }], {}).pendentes[0].pediu, null);
});

Deno.test("decidir: ator verificado em p_actor; recusa da RPC, erro e exceção viram success=false", async () => {
  const vistas: Record<string, unknown>[] = [];
  const ok = await decidirExcecao((_r, a) => { vistas.push(a); return Promise.resolve({ data: { success: true, codigo: "APROVADA", estado: "aprovada", replay: false }, error: null }); }, "admin-1", { id: ID, aprovar: true });
  assertEquals(vistas[0], { p_id: ID, p_aprovar: true, p_actor: "admin-1" });
  assertEquals(ok, { success: true, codigo: "APROVADA", estado: "aprovada", replay: false, message: "" });
  const nega = await decidirExcecao(() => Promise.resolve({ data: { success: false, codigo: "PROPOSTA_ENCERRADA", mensagem: "A proposta não está mais aguardando." }, error: null }), "a", { id: ID, aprovar: true });
  assertEquals([nega.success, nega.codigo, nega.message], [false, "PROPOSTA_ENCERRADA", "A proposta não está mais aguardando."]);
  const erro = await decidirExcecao(() => Promise.resolve({ data: null, error: { message: "boom" } }), "a", { id: ID, aprovar: false });
  assertEquals([erro.success, erro.message], [false, "boom"]);
  const lanca = await decidirExcecao(() => { throw new Error("rede"); }, "a", { id: ID, aprovar: false });
  assertEquals(lanca.success, false);
});
