import { assert, assertEquals } from "jsr:@std/assert";
import { avaliarRetomada, type PropostaQueFalhou, resumoDaRetomada, sessaoDaRetomada } from "./retomadaPura.ts";

const p = (o: Partial<PropostaQueFalhou> = {}): PropostaQueFalhou => ({
  id: "11111111-2222-3333-4444-555555555555", user_id: "u1", tipo: "criar", estado: "falhou", resumo: "Passageiro: A\nViagem: ida",
  args: { p_x: 1 }, reserva_id: null, alvo_id: null, preco_oficial: 10, valor_solicitado: null, ...o,
});
const u = { id: "u1", papel: "atendente" };
const ok = (o: Parameters<typeof avaliarRetomada>[0]) => avaliarRetomada(o);

Deno.test("retoma proposta que falhou, com operação falhou/interrompida; parcial leva aviso", () => {
  assertEquals(ok({ proposta: p(), operacao: "falhou", usuario: u, jaRetomada: false }), { ok: true, aviso: null });
  assertEquals(ok({ proposta: p(), operacao: "interrompida", usuario: u, jaRetomada: false }), { ok: true, aviso: null });
  const r = ok({ proposta: p(), operacao: "parcialmente_concluida", usuario: u, jaRetomada: false });
  assert(r.ok && r.aviso?.includes("Agenda"));
});
Deno.test("recusa: inexistente, de outro, memória, estado errado, operação concluída/sem registro, já retomada", () => {
  const nao = (o: Parameters<typeof avaliarRetomada>[0]) => assertEquals(avaliarRetomada(o).ok, false);
  nao({ proposta: null, operacao: "falhou", usuario: u, jaRetomada: false });
  nao({ proposta: p({ user_id: "u2" }), operacao: "falhou", usuario: u, jaRetomada: false });
  nao({ proposta: p({ tipo: "memoria_salvar" }), operacao: "falhou", usuario: u, jaRetomada: false });
  nao({ proposta: p({ estado: "concluida" }), operacao: "falhou", usuario: u, jaRetomada: false });
  nao({ proposta: p({ estado: "aguardando" }), operacao: null, usuario: u, jaRetomada: false });
  nao({ proposta: p(), operacao: "concluida", usuario: u, jaRetomada: false });
  nao({ proposta: p(), operacao: "em_execucao", usuario: u, jaRetomada: false });
  nao({ proposta: p(), operacao: null, usuario: u, jaRetomada: false });
  nao({ proposta: p({ args: null }), operacao: "falhou", usuario: u, jaRetomada: false });
  nao({ proposta: p(), operacao: "falhou", usuario: u, jaRetomada: true });
});
Deno.test("admin retoma proposta de outro; atendente não", () => {
  assertEquals(ok({ proposta: p({ user_id: "u2" }), operacao: "falhou", usuario: { id: "adm", papel: "admin" }, jaRetomada: false }).ok, true);
  assertEquals(ok({ proposta: p({ user_id: "u2" }), operacao: "falhou", usuario: u, jaRetomada: false }).ok, false);
});
Deno.test("sessão e resumo da retomada", () => {
  assertEquals(sessaoDaRetomada("abc"), "retomada:abc");
  assertEquals(resumoDaRetomada(p(), null).split("\n"), ["Retomada: da proposta 11111111 que não terminou", "Passageiro: A", "Viagem: ida"]);
  assertEquals(resumoDaRetomada(p(), "x").split("\n")[1], "Aviso: x");
});
