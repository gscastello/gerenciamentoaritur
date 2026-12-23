import { assertEquals } from "jsr:@std/assert@1";
import { acessosProibidos, papelDoPrompt } from "./vazamentoPuro.ts";

const uso = (name: string, input: Record<string, unknown>) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const R = "C:\\Users\\X\\.simulador";

Deno.test("vazamento: respondente que lê só o que deve passa limpo (heredoc de saída não conta)", () => {
  const ls = [
    JSON.stringify({ type: "user", message: { content: "Você faz o papel do MODELO ... rodadas/r1/lotes/a.json" } }),
    uso("Read", { file_path: `${R}\\rodadas\\r1\\lotes\\a.json` }),
    uso("Read", { file_path: `${R}\\modelo\\instrucoes-abc.txt` }),
    uso("Bash", { command: `cat ${R}/modelo/k1.pedido.txt ${R}/modelo/k2.pedido.txt` }),
    uso("Bash", { command: `cat >> "${R}/rodadas/r1/lotes/a.saida.jsonl" <<'EOF'\n{"chave":"k1","content":[{"type":"text","text":"veja scripts/ e espelho"}]}\nEOF` }),
  ];
  assertEquals(acessosProibidos(ls), { papel: "respondente", acessos: [] });
});

Deno.test("vazamento: espelho, gabarito, scripts, outra pasta da rodada e programa de código são achados", () => {
  const ls = [
    JSON.stringify({ type: "user", message: { content: "Você faz o papel do MODELO ... rodadas/r1/" } }),
    uso("Read", { file_path: `${R}\\espelho\\bot_casos.json` }),
    uso("Grep", { pattern: "esperado", path: "C:/repo/scripts/simulador" }),
    uso("Glob", { pattern: `${R}/rodadas/r1/juiz/*.json` }),
    uso("Bash", { command: `cd ${R} && deno run -A x.ts` }),
    uso("WebFetch", { url: "https://x" }),
  ];
  const m = acessosProibidos(ls).acessos.map((a) => a.motivo);
  for (const e of ["espelho", "bot_casos", "scripts", "rodadas fora de lotes", "juiz", "programa_proibido:deno", "ferramenta_fora_do_papel"]) assertEquals(m.includes(e), true, e);
});

Deno.test("vazamento: o juiz não pode abrir pedidos do respondente e o papel vem do prompt", () => {
  assertEquals(papelDoPrompt("Você é o JUIZ de um simulador"), "juiz");
  assertEquals(papelDoPrompt("Você gera VARIANTES de conversas"), "gerador");
  const ls = [uso("Read", { file_path: `${R}/modelo/k1.pedido.txt` }), uso("Read", { file_path: `${R}/rodadas/r1/juiz/j-1.json` })];
  assertEquals(acessosProibidos(ls, "juiz").acessos.map((a) => a.motivo), ["modelo (pedidos do respondente)"]);
});
