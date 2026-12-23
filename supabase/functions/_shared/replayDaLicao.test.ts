import { assertEquals } from "jsr:@std/assert";
import { lerPedidoDeReplay, registrarReplay, TAMANHO_MAXIMO } from "./replayDaLicao.ts";

const ID = "11111111-2222-3333-4444-555555555555";
const OK = { veredito: "aprovado", base_sha: "abc1234", rodada: "replay-aaaaaaaaaaaa", casos: 12, erros_base: 2, erros_nova: 1, rep: 5, em: "2026-12-23T10:00:00Z", codigo: "a".repeat(64) };
const ler = (r: unknown, id: unknown = ID) => lerPedidoDeReplay({ licao_id: id, relatorio: r });

Deno.test("aceita o relatório do simulador e devolve só os campos conhecidos; ator nunca vem do corpo", () => {
  const r = lerPedidoDeReplay({ licao_id: ` ${ID} `, relatorio: OK, p_actor: "x" });
  assertEquals(r, { ok: true, licaoId: ID, relatorio: OK });
  const m = ler({ ...OK, veredito: "sem_efeito_no_simulador", motivo: "caderno_indisponivel" });
  assertEquals(m.ok && m.relatorio.motivo, "caderno_indisponivel");
  assertEquals(ler({ ...OK, motivo: null }).ok, true);
});

Deno.test("rejeita lixo, campos faltando, tipos errados e valores fora da faixa", () => {
  const ruins: unknown[] = [null, "texto", [], 5, {}, { ...OK, extra: 1 }, { ...OK, veredito: "ok" }, { ...OK, casos: "12" }, { ...OK, casos: 1.5 },
    { ...OK, erros_base: -1 }, { ...OK, rep: 6 }, { ...OK, rep: -1 }, { ...OK, codigo: "A".repeat(64) }, { ...OK, codigo: "a".repeat(63) },
    { ...OK, em: "" }, { ...OK, base_sha: 7 }, { ...OK, motivo: 3 }, { ...OK, rodada: "x".repeat(201) }];
  for (const r of ruins) assertEquals(ler(r).ok, false, JSON.stringify(r));
  for (const k of Object.keys(OK)) {
    const { [k as keyof typeof OK]: _, ...sem } = OK;
    assertEquals(ler(sem).ok, false, `sem ${k}`);
    assertEquals(ler({ ...OK, [k]: null }).ok, false, `${k} nulo`);
  }
  for (const id of ["abc", "", null, 3]) assertEquals(ler(OK, id).ok, false);
  assertEquals(lerPedidoDeReplay(null).ok, false);
});

Deno.test("limite de 256 KB: acima vira 413", () => {
  const grande = { ...OK, motivo: "m".repeat(TAMANHO_MAXIMO) };
  const r = ler(grande);
  assertEquals(!r.ok && r.status, 413);
});

const banco = (data: unknown, error: { message: string } | null = null) => (rpc: string, args: Record<string, unknown>) => {
  assertEquals(rpc, "fn_licao_registrar_replay");
  assertEquals(args.p_licao, ID);
  return Promise.resolve({ data, error });
};

Deno.test("grava e devolve o veredito do BANCO; só aprovado libera", async () => {
  const a = await registrarReplay(banco({ success: true, veredito: "aprovado" }), ID, OK);
  assertEquals([a.success, a.veredito, a.liberado], [true, "aprovado", true]);
  const n = await registrarReplay(banco({ success: true, veredito: "erro_novo" }), ID, { ...OK, veredito: "aprovado" });
  assertEquals([n.veredito, n.liberado], ["erro_novo", false]); // vale o que o banco gravou, não o do navegador
});

Deno.test("erros do banco viram português; caderno indisponível é explicado", async () => {
  const inv = await registrarReplay(banco({ success: false, codigo: "REPLAY_INVALIDO", message: "Aprovado exige casos e nenhum erro novo." }), ID, OK);
  assertEquals([inv.success, inv.codigo, inv.message], [false, "REPLAY_INVALIDO", "O banco recusou o relatório: Aprovado exige casos e nenhum erro novo."]);
  const nao = await registrarReplay(banco({ success: false, codigo: "LICAO_NAO_ENCONTRADA", message: "x" }), ID, OK);
  assertEquals(nao.message, "Lição não encontrada.");
  const cad = await registrarReplay(banco({ success: true, veredito: "sem_efeito_no_simulador" }), ID, { ...OK, veredito: "sem_efeito_no_simulador", motivo: "caderno_indisponivel" });
  assertEquals(cad.motivo_texto?.startsWith("CADERNO_INDISPONIVEL"), true);
  assertEquals(cad.liberado, false);
});

Deno.test("falha de rede, erro de RPC e exceção nunca viram sucesso", async () => {
  for (const f of [banco(null, { message: "boom" }), banco(null), () => Promise.reject(new Error("rede"))]) {
    const r = await registrarReplay(f as never, ID, OK);
    assertEquals([r.success, r.liberado, r.codigo], [false, false, "FALHOU"]);
  }
});
