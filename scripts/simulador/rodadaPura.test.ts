import { assert, assertEquals } from "jsr:@std/assert@1";
import { casosParaRodar, codigoDaRodada, conferirSha, montarRelatorio, relatorioMd, travaViva } from "./rodadaPura.ts";

const L = (caso: string, resultado: string, diferencas?: string[]) => ({ caso, resultado, diferencas });

Deno.test("casos: só ativos com conversa e mensagem; --so e --max por cima", () => {
  const cs = [
    { id: "aaaa1", chatwoot_conversation_id: 1, mensagem_id: 1 },
    { id: "bbbb2", chatwoot_conversation_id: 1, mensagem_id: 1, ativo: false },
    { id: "cccc3", chatwoot_conversation_id: null, mensagem_id: 1 },
    { id: "aaaa4", chatwoot_conversation_id: 2, mensagem_id: 2 },
  ];
  assertEquals(casosParaRodar(cs).map((c) => c.id), ["aaaa1", "aaaa4"]);
  assertEquals(casosParaRodar(cs, "aaaa4").map((c) => c.id), ["aaaa4"]);
  assertEquals(casosParaRodar(cs, undefined, "1").length, 1);
});

Deno.test("trava: viva por 2 h", () => {
  const agora = new Date("2026-12-23T12:00:00Z");
  assert(travaViva({ em: "2026-12-23T10:30:00Z", pid: 1 }, agora));
  assert(!travaViva({ em: "2026-12-23T09:00:00Z", pid: 1 }, agora));
  assert(!travaViva(null, agora));
});

Deno.test("código: mesmo conjunto, mesmo código; muda com a versão", async () => {
  const e = { rodada: "r", casos: ["b", "a"], baseSha: "x", novaSha: "y", alteracoes: "" };
  assertEquals(await codigoDaRodada(e), await codigoDaRodada({ ...e, casos: ["a", "b", "a"] }));
  assert((await codigoDaRodada(e)) !== (await codigoDaRodada({ ...e, novaSha: "z" })));
});

Deno.test("relatório: erro novo só aparece nas repetições; sem repetição a rodada não fecha; limites registrados", async () => {
  const base = [L("a", "certo"), L("b", "errado", ["preço"]), L("c", "certo")];
  const nova = [L("a", "certo"), L("b", "errado", ["sentido"]), L("c", "errado", ["dia"])];
  const base0 = { rodada: "r1", baseSha: "b1", novaSha: "n1", alteracoes: "", casosAtivos: 3, base, nova, pendentes: 0, em: "2026-12-23T00:00:00Z" };
  const rep = (...rs: string[]) => rs.map((r) => [L("b", r), L("c", r)]);
  const sem = await montarRelatorio({ ...base0, repBase: [], repNova: [] });
  assertEquals(sem.divergentes.map((d) => d.caso), ["b", "c"]); // b: só a assinatura mudou (D4)
  assertEquals(sem.gate.itens.G2.ok, false);
  const com = await montarRelatorio({ ...base0, repBase: rep("certo", "certo", "certo", "certo", "certo"), repNova: rep("errado", "certo", "errado", "certo", "certo") });
  assertEquals(com.erro_novo, ["b", "c"]);
  assertEquals(com.gate.status, "reprovada");
  assertEquals(com.limites.repeticoes, 5);
  assert(com.linha_pr.includes("GATE: REPROVADA") && relatorioMd(com).includes("Limites usados"));
  const ok = await montarRelatorio({ ...base0, nova: base, repBase: [], repNova: [] });
  assertEquals(ok.gate.itens.G2.ok, true);
  assertEquals(ok.gate.status, "indicativa"); // G4–G7 ainda não medidos
});

Deno.test("conferirSha: recusa retomar com outro SHA, a menos que a flag diga", () => {
  const est = { nova_sha: "aaa1111", base_sha: "bbb2222" };
  assertEquals(conferirSha(est, { novaSha: "aaa1111", baseSha: "bbb2222" }), null);
  assertEquals(conferirSha({}, { novaSha: "x", baseSha: "y" }), null); // rodada nova: nada gravado
  assert(conferirSha(est, { novaSha: "ccc3333", baseSha: "bbb2222" })!.includes("nova aaa1111 -> ccc3333"));
  assert(conferirSha(est, { novaSha: "aaa1111", baseSha: "ddd4444" })!.includes("base"));
  assertEquals(conferirSha(est, { novaSha: "ccc3333", baseSha: "ddd4444" }, true), null);
});
