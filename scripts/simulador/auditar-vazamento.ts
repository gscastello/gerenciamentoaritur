// G6: audita os transcripts dos subagentes de uma rodada (só leitura). Sai com 1 se houver acesso proibido.
//   deno run -A scripts/simulador/auditar-vazamento.ts --rodada R [--desde ISO] [--pasta ~/.claude/projects]
// Entra no escopo só o subagente cujo prompt cita a pasta da rodada (rodadas/<R>/). O resultado vai para
// ~/.simulador/rodadas/<R>/extras.json (campo `vazamento`), que o avaliar.ts --relatorio lê.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { type Acesso, acessosProibidos, papelDoPrompt } from "./vazamentoPuro.ts";

const a = parseArgs(Deno.args, { string: ["rodada", "desde", "pasta"] });
if (!a.rodada) throw new Error("--rodada obrigatório");
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const dirR = join(CASA, ".simulador", "rodadas", a.rodada);
const estado = JSON.parse(await Deno.readTextFile(join(dirR, "estado.json")).catch(() => "{}"));
const desde = Date.parse(a.desde ?? estado.criado_em ?? "1970-01-01");
const raiz = a.pasta ?? join(CASA, ".claude", "projects");
const marca = `rodadas/${a.rodada}/`;

// chaves dos pedidos do lote, lidas do manifesto citado no prompt (sem manifesto legível, só valem as outras travas)
async function chavesDoManifesto(prompt: string): Promise<Set<string> | undefined> {
  const m = prompt.replace(/\\/g, "/").match(/[^\s"'`]*rodadas\/[^\s"'`/]+\/lotes\/r-[0-9a-f]+\.json/);
  if (!m) return undefined;
  try {
    const man = JSON.parse(await Deno.readTextFile(m[0].replace(/^~/, CASA)));
    return new Set((man.pedidos as string[]).map((p) => p.replace(/\\/g, "/").split("/").pop()!.replace(".pedido.txt", "").toLowerCase()));
  } catch {
    return undefined;
  }
}

const achados: { agente: string; papel: string; acessos: Acesso[] }[] = [];
let auditados = 0;
async function varrer(dir: string, noSubagents = false) {
  for await (const f of Deno.readDir(dir)) {
    const p = join(dir, f.name);
    if (f.isDirectory) await varrer(p, noSubagents || f.name === "subagents");
    else if (noSubagents && /^agent-.*\.jsonl$/.test(f.name) && (await Deno.stat(p)).mtime!.getTime() >= desde) {
      const linhas = (await Deno.readTextFile(p)).split("\n").filter(Boolean);
      const primeiro = JSON.parse(linhas[0] ?? "{}")?.message?.content;
      if (typeof primeiro !== "string" || !primeiro.replace(/\\/g, "/").includes(marca)) continue;
      auditados++;
      const r = acessosProibidos(linhas, papelDoPrompt(primeiro), await chavesDoManifesto(primeiro));
      if (r.acessos.length) achados.push({ agente: f.name, papel: r.papel, acessos: r.acessos });
    }
  }
}
await varrer(raiz);
const total = achados.reduce((s, x) => s + x.acessos.length, 0);
for (const x of achados) for (const ac of x.acessos) console.log(`${x.agente} (${x.papel}) ${ac.motivo}: ${ac.ferramenta} ${ac.alvo}`);
console.log(`subagentes auditados=${auditados} acessos proibidos=${total}`);
if (auditados) {
  const extras = JSON.parse(await Deno.readTextFile(join(dirR, "extras.json")).catch(() => "{}"));
  await Deno.writeTextFile(join(dirR, "extras.json"), JSON.stringify({ ...extras, vazamento: total }, null, 1));
} else console.log("nenhum transcript da rodada achado: G6 fica 'não medido'");
Deno.exit(total ? 1 : 0);
