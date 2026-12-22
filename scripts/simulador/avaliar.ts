// AVALIAÇÃO GRATUITA do Arion (substitui a avaliação paga): roda o atendente sobre o banco de casos (espelho local)
// com leituras guardadas e agentes Claude do plano (sem chave de API), na versão nova e na que está no ar, e diz se há
// erro novo. Diferença entre as versões é repetida 5x em cada uma antes de ser chamada de variação.
//   deno run -A scripts/simulador/avaliar.ts [--base origin/main] [--so id,id] [--max N] [--sem-base]
// Pedidos sem resposta: imprime PENDENTE <arquivo> e sai com 2 (o Claude responde com subagentes e roda de novo; o que já
// foi respondido fica guardado). Sai com 1 se houver erro novo, 0 se não houver. Ver README.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { fromFileUrl, join } from "jsr:@std/path@1";
import { diferentes, ehRuim, type Linha, placar, veredito } from "./avaliarPura.ts";

const args = parseArgs(Deno.args, { string: ["base", "so", "max"], boolean: ["sem-base"] });
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const RAIZ = fromFileUrl(new URL("../..", import.meta.url));
const cmd = async (c: string, a: string[], cwd: string, env: Record<string, string> = {}) => {
  const r = await new Deno.Command(c, { args: a, cwd, env, stdout: "piped", stderr: "piped" }).output();
  return { ok: r.success, out: new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr) };
};

// raiz da versão no ar: worktree solta em ~/.simulador/base-<sha> (criada uma vez)
async function raizDaBase(ref: string): Promise<string> {
  const sha = (await cmd("git", ["rev-parse", "--short", ref], RAIZ)).out.trim();
  if (!sha) throw new Error(`referência desconhecida: ${ref}`);
  const dir = join(CASA, ".simulador", `base-${sha}`);
  try {
    await Deno.stat(dir);
  } catch {
    const r = await cmd("git", ["worktree", "add", "--detach", dir, sha], RAIZ);
    if (!r.ok) throw new Error(r.out);
  }
  return dir;
}

const pendentes: string[] = [];
async function rodar(raiz: string, rep: number, ids?: string[]): Promise<Linha[]> {
  const a = ["run", "--no-check", "-A", "scripts/simulador/atender.ts", "--rep", String(rep)];
  if (ids) a.push("--so", ids.join(","));
  else if (args.so) a.push("--so", args.so);
  else if (args.max) a.push("--max", args.max);
  const r = await cmd("deno", a, raiz, { ...Deno.env.toObject(), SIM_MODELO: "arquivo" });
  for (const m of r.out.matchAll(/^PENDENTE (.+)$/gm)) pendentes.push(m[1]);
  const arq = r.out.match(/relatório: (.+\.json)/)?.[1];
  if (!arq) throw new Error(`atender.ts não gerou relatório em ${raiz}:\n${r.out.slice(-800)}`);
  return JSON.parse(await Deno.readTextFile(arq.trim())).casos as Linha[];
}
const sair = (msg?: string): never => {
  if (pendentes.length) {
    console.log("\nFALTAM RESPOSTAS (o Claude responde com subagentes Haiku e roda este comando de novo; o já respondido não gasta de novo):");
    for (const p of new Set(pendentes)) console.log("PENDENTE", p);
    Deno.exit(2);
  }
  if (msg) console.log(msg);
  Deno.exit(0);
};
const tabela = (nome: string, ls: Linha[]) => console.log(`${nome.padEnd(8)} ${ls.length} casos  ${JSON.stringify(placar(ls))}`);

const sem = args["sem-base"] === true;
const baseRaiz = sem ? null : await raizDaBase(args.base ?? "origin/main");
const novo = await rodar(RAIZ, 0);
const base = baseRaiz ? await rodar(baseRaiz, 0) : [];
if (pendentes.length) sair();
tabela("NOVA", novo);
if (baseRaiz) tabela("NO AR", base);
const ruinsNovos = novo.filter((l) => ehRuim(l.resultado));
if (!baseRaiz) {
  for (const l of ruinsNovos) console.log(`  ${l.caso} ${l.resultado}`);
  Deno.exit(ruinsNovos.length ? 1 : 0);
}

const dif = diferentes(novo, base);
console.log(`diferentes da versão no ar: ${dif.length}`);
if (!dif.length) sair("sem diferença: nenhum erro novo.");
const repN: Linha[][] = [], repB: Linha[][] = [];
for (let rep = 1; rep <= 5; rep++) {
  repN.push(await rodar(RAIZ, rep, dif));
  repB.push(await rodar(baseRaiz!, rep, dif));
}
if (pendentes.length) sair();
let novos = 0;
for (const c of dif) {
  const v = veredito(repN, repB, c);
  if (v === "erro_novo") novos++;
  const f = (rs: Linha[][]) => rs.map((r) => r.find((l) => l.caso === c)?.resultado ?? "-").join(",");
  console.log(`  ${c} ${v === "erro_novo" ? "ERRO NOVO" : "variação"}  nova[${f(repN)}]  no ar[${f(repB)}]`);
}
console.log(novos ? `\nREPROVADA: ${novos} erro(s) novo(s).` : "\nAPROVADA: nenhum erro novo (diferenças são variação do modelo).");
Deno.exit(novos ? 1 : 0);
