// AVALIAÇÃO GRATUITA do Arion (substitui a avaliação paga): roda o atendente sobre o banco de casos (espelho local)
// com leituras guardadas e agentes Claude do plano (sem chave de API), na versão nova e na que está no ar, e diz se há
// erro novo. Diferença entre as versões é repetida 5x em cada uma antes de ser chamada de variação.
//   deno run -A scripts/simulador/avaliar.ts [--base origin/main] [--so id,id] [--max N] [--sem-base]
//   deno run -A scripts/simulador/avaliar.ts --rodada R [--base origin/main] [--triagem haiku] [--so ..] [--max N] [--relatorio]
//     rodada com estado em ~/.simulador/rodadas/R, lotes para subagentes e relatório com gate (docs/arion-evolucao/avaliacao-com-claude.md).
//     saída 0 = APROVADA, 1 = REPROVADA, 2 = faltam respostas (linhas "LOTE <manifesto> respondente <modelo> <n>"), 3 = INDICATIVA (gate parcial: não aprova),
//     4 = rodada em uso por outro processo, 5 = o HEAD/base mudou desde o início da rodada (--retomar-com-outro-sha para forçar).
//   deno run -A scripts/simulador/avaliar.ts --licao ~/.simulador/licoes/<id>.json [--so id,id] [--max N]   (replay de lição, ver docs/arion-evolucao/replay-de-licao.md)
// Pedidos sem resposta: imprime PENDENTE <arquivo> e sai com 2 (o Claude responde com subagentes e roda de novo; o que já
// foi respondido fica guardado). Sai com 1 se houver erro novo, 0 se não houver. Ver README.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { fromFileUrl, join } from "jsr:@std/path@1";
import { codigoDeSaida, decidirReplay, lerLicao } from "./replayPuro.ts";
import { diferentes, ehRuim, limites, type Linha, placar, veredito } from "./avaliarPura.ts";
import { resumoDasVariantes } from "./mutacoes.ts";
import { casosParaRodar, conferirSha, type Extras, montarRelatorio, relatorioMd, travaViva } from "./rodadaPura.ts";
import { montar as montarLotes } from "./lotes.ts";

const args = parseArgs(Deno.args, { string: ["base", "so", "max", "licao", "rodada", "triagem"], boolean: ["sem-base", "relatorio", "variantes", "controle", "retomar-com-outro-sha"] });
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
  // mesma régua nas duas versões: o harness (scripts/simulador) é o desta pasta, só o código do bot é o da base
  for await (const f of Deno.readDir(join(RAIZ, "scripts", "simulador"))) {
    if (f.isFile && /\.(ts|json)$/.test(f.name) && !f.name.endsWith(".test.ts")) await Deno.copyFile(join(RAIZ, "scripts", "simulador", f.name), join(dir, "scripts", "simulador", f.name));
  }
  return dir;
}

const pendentes: string[] = [];
let cadernoOk = true;
let comLicao = 0; // casos da última rodada com a lição no pedido ao modelo
async function rodar(raiz: string, rep: number, ids?: string[], env: Record<string, string> = {}, extra: string[] = []): Promise<Linha[]> {
  const a = ["run", "--no-check", "-A", "scripts/simulador/atender.ts", "--rep", String(rep), ...extra];
  if (ids) a.push("--so", ids.join(","));
  else if (args.so) a.push("--so", args.so);
  else if (args.max) a.push("--max", args.max);
  const r = await cmd("deno", a, raiz, { ...Deno.env.toObject(), SIM_MODELO: "arquivo", ...env });
  if (r.out.includes("CADERNO_INDISPONIVEL")) {
    cadernoOk = false;
    return [];
  }
  for (const m of r.out.matchAll(/^PENDENTE (.+)$/gm)) pendentes.push(m[1]);
  const arq = r.out.match(/relatório: (.+\.json)/)?.[1];
  if (!arq) throw new Error(`atender.ts não gerou relatório em ${raiz}:\n${r.out.slice(-800)}`);
  const rel = JSON.parse(await Deno.readTextFile(arq.trim()));
  comLicao = rel.casosComLicaoNoPedido ?? 0;
  return rel.casos as Linha[];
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

// REPLAY DE LIÇÃO: a MESMA árvore de código, sem a lição (base) e com ela (nova). Só `aprovado` libera (exit 0).
if (args.licao) {
  const licao = lerLicao(JSON.parse(await Deno.readTextFile(args.licao)));
  const extra = { SIM_LICOES_EXTRA: args.licao };
  const exige = { SIM_EXIGE_CADERNO: "1" };
  const baseSha = (await cmd("git", ["rev-parse", "--short", "HEAD"], RAIZ)).out.trim();
  const caminhos = ["supabase/functions", "scripts/simulador"];
  const mudancas = (await cmd("git", ["diff", "HEAD", "--", ...caminhos], RAIZ)).out + (await cmd("git", ["ls-files", "-o", "--exclude-standard", "--", ...caminhos], RAIZ)).out;
  const alteracoes = mudancas.trim() ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(mudancas)))].map((b) => b.toString(16).padStart(2, "0")).join("") : "";
  const base = await rodar(RAIZ, 0, undefined, exige);
  const nova = cadernoOk ? await rodar(RAIZ, 0, undefined, extra) : [];
  const vistos = comLicao;
  const dif = cadernoOk ? diferentes(nova, base) : [];
  const repN: Linha[][] = [], repB: Linha[][] = [];
  if (!pendentes.length && dif.length) {
    for (let rep = 1; rep <= 5; rep++) {
      repN.push(await rodar(RAIZ, rep, dif, extra));
      repB.push(await rodar(RAIZ, rep, dif, exige));
    }
  }
  tabela("BASE", base);
  tabela("COM LIÇÃO", nova);
  console.log(`lição no pedido em ${vistos} caso(s); diferentes: ${dif.length}`);
  const replay = await decidirReplay({ licao, baseSha, alteracoes, base, nova, repBase: repB, repNova: repN, casosComLicaoNoPedido: vistos, cadernoOk, pendentes: pendentes.length, em: new Date().toISOString() });
  if (replay.veredito === "incompleto" && pendentes.length) {
    console.log("\nFALTAM RESPOSTAS (o Claude responde com subagentes Haiku e roda este comando de novo; o já respondido não gasta de novo):");
    for (const p of new Set(pendentes)) console.log("PENDENTE", p);
  } else {
    const dir = join(CASA, ".simulador", "relatorios");
    await Deno.mkdir(dir, { recursive: true });
    const arq = join(dir, `licao-${licao.id.replace(/[^\w-]/g, "_")}.json`);
    await Deno.writeTextFile(arq, JSON.stringify(replay, null, 1));
    console.log(`veredito: ${replay.veredito}${replay.motivo ? ` (${replay.motivo})` : ""}  codigo: ${replay.codigo}\nrelatório: ${arq}`);
  }
  Deno.exit(codigoDeSaida(replay.veredito));
}

// RODADA (substitui a avaliação paga): estado, trava, lotes para subagentes respondentes, repetições por assinatura e relatório com gate.
if (args.rodada) {
  const dirR = join(CASA, ".simulador", "rodadas", args.rodada);
  await Deno.mkdir(dirR, { recursive: true });
  const lerJson = async <T>(f: string, padrao: T): Promise<T> => {
    try {
      return JSON.parse(await Deno.readTextFile(join(dirR, f)));
    } catch {
      return padrao;
    }
  };
  const estado = await lerJson<Record<string, unknown>>("estado.json", {});
  const gravarEstado = (o: Record<string, unknown>) => Deno.writeTextFile(join(dirR, "estado.json"), JSON.stringify(o, null, 1));
  const sha = async (r: string) => (await cmd("git", ["rev-parse", "--short", r], RAIZ)).out.trim();
  const caminhos = ["supabase/functions", "scripts/simulador"];
  const mudancas = (await cmd("git", ["diff", "HEAD", "--", ...caminhos], RAIZ)).out + (await cmd("git", ["ls-files", "-o", "--exclude-standard", "--", ...caminhos], RAIZ)).out;
  const alteracoes = mudancas.trim() ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(mudancas)))].map((b) => b.toString(16).padStart(2, "0")).join("") : "";
  const baseRef = args.base ?? (estado.base_ref as string | undefined) ?? "origin/main";
  // --controle (A/A, P13): a "nova" é a própria base com outra amostra do modelo (rep 50+). O que divergir é o piso de ruído do gate.
  const controle = args.controle === true;
  const baseSha = await sha(baseRef), novaSha = controle ? await sha(baseRef) : await sha("HEAD");
  const espelho = join(CASA, ".simulador", "espelho", "bot_casos.json");
  const casosAtivos = casosParaRodar(JSON.parse(await Deno.readTextFile(espelho).catch(() => "[]")), args.so, args.max).length;
  let extras = await lerJson<Extras>("extras.json", {});
  const fechar = async (codigo: number): Promise<never> => {
    await gravarEstado({ ...(await lerJson<Record<string, unknown>>("estado.json", estado)), em_uso: null });
    Deno.exit(codigo);
  };
  const relatar = async (base: Linha[], nova: Linha[], repB: Linha[][], repN: Linha[][], pend: number) => {
    const rel = await montarRelatorio({ rodada: args.rodada!, baseSha, novaSha, alteracoes, casosAtivos, base, nova, repBase: repB, repNova: repN, pendentes: pend, extras, em: new Date().toISOString(), lim: limites });
    await Deno.writeTextFile(join(dirR, "relatorio.json"), JSON.stringify(rel, null, 1));
    await Deno.writeTextFile(join(dirR, "relatorio.md"), relatorioMd(rel));
    console.log(rel.linha_pr);
    if (rel.gate.itens.G7.ok === null) console.log(`G7 NÃO MEDIDO: rode "deno run -A scripts/simulador/calibrar.ts --rodada ${args.rodada}" e depois "avaliar.ts --rodada ${args.rodada} --relatorio". Sem G7 o veredito é no máximo INDICATIVA.`);
    if (controle) console.log(`CONTROLE A/A: ${rel.divergentes.length} divergente(s) = piso de ruído; erro_novo esperado 0, obtido ${rel.erro_novo.length}${rel.erro_novo.length ? " (FALSO ALARME: o gate precisa de mais repetições)" : ""}`);
    console.log(`relatório: ${join(dirR, "relatorio.md")}`);
    return rel.gate.status === "aprovada" ? 0 : rel.gate.status === "reprovada" ? 1 : 3;
  };
  if (args.relatorio) {
    const d = await lerJson<{ base: Linha[]; nova: Linha[]; repBase: Linha[][]; repNova: Linha[][] } | null>("dados.json", null);
    if (!d) {
      console.log("sem dados.json: rode a rodada antes");
      Deno.exit(2);
    }
    Deno.exit(await relatar(d.base, d.nova, d.repBase, d.repNova, 0));
  }
  if (travaViva(estado.em_uso as never, new Date())) {
    console.log(`rodada ${args.rodada} em uso desde ${(estado.em_uso as { em: string }).em}`);
    Deno.exit(4);
  }
  const recusa = conferirSha(estado, { novaSha, baseSha }, args["retomar-com-outro-sha"] === true);
  if (recusa) {
    console.log(`RECUSADO: ${recusa}`);
    Deno.exit(5);
  }
  // nova_sha e base_sha só são gravados na 1ª vez (início da rodada); com a flag explícita passam a valer os de agora
  await gravarEstado({ ...estado, rodada: args.rodada, base_ref: baseRef, base_sha: args["retomar-com-outro-sha"] ? baseSha : (estado.base_sha ?? baseSha), nova_sha: args["retomar-com-outro-sha"] ? novaSha : (estado.nova_sha ?? novaSha), alteracoes, criado_em: estado.criado_em ?? new Date().toISOString(), fase: "rodando", em_uso: { em: new Date().toISOString(), pid: Deno.pid } });
  const faltam = async (): Promise<never> => {
    const so = new Set(pendentes.map((p) => p.replace(/\\/g, "/").split("/").pop()!.replace(".pedido.txt", "")));
    const r = await montarLotes(args.rodada!, { triagem: args.triagem as "haiku" | "sonnet" | undefined, so });
    console.log(`\nFALTAM RESPOSTAS: ${r.length} lote(s). Despache um subagente respondente por LOTE (brief em docs/arion-evolucao/avaliacao-com-claude.md §4.1), depois "lotes.ts gravar <manifesto>" e rode de novo.`);
    for (const x of r) console.log(`LOTE ${x.caminho} respondente ${x.lote.modelo} ${x.lote.chaves.length}`);
    return fechar(2);
  };
  const baseRaiz = await raizDaBase(baseRef);
  const rodarNova = (rep: number, ids?: string[], env: Record<string, string> = {}, extra: string[] = []) => rodar(controle ? baseRaiz : RAIZ, rep + (controle ? 50 : 0), ids, env, extra);
  const nova0 = await rodarNova(0);
  const base0 = await rodar(baseRaiz, 0);
  if (pendentes.length) await faltam();
  const dif = diferentes(nova0, base0);
  const repN: Linha[][] = [], repB: Linha[][] = [];
  for (let rep = 1; dif.length && rep <= limites.repeticoes; rep++) {
    repN.push(await rodarNova(rep, dif));
    repB.push(await rodar(baseRaiz, rep, dif));
  }
  if (pendentes.length) await faltam();
  await Deno.writeTextFile(join(dirR, "dados.json"), JSON.stringify({ base: base0, nova: nova0, repBase: repB, repNova: repN }));
  if (args.variantes) {
    // G4: variantes determinísticas (mutacoes.ts) em base e nova; erro novo é conferido em repetições, como nos casos reais
    const mut = ["--mut", "todas"];
    const vN = await rodarNova(0, undefined, {}, mut), vB = await rodar(baseRaiz, 0, undefined, {}, mut);
    if (pendentes.length) await faltam();
    const erra = (ls: Linha[]) => new Set(ls.filter((l) => l.resultado === "errado").map((l) => l.caso));
    const eB = erra(vB);
    const novasErradas = [...erra(vN)].filter((c) => !eB.has(c));
    const origens = [...new Set(novasErradas.map((c) => c.split(":")[1]))];
    const vRepN: Linha[][] = [], vRepB: Linha[][] = [];
    for (let rep = 1; origens.length && rep <= limites.repeticoes; rep++) {
      vRepN.push(await rodarNova(rep, origens, {}, mut));
      vRepB.push(await rodar(baseRaiz, rep, origens, {}, mut));
    }
    if (pendentes.length) await faltam();
    const metam = new Set(vN.map((l) => l.caso).filter((c) => /:mut_(picada|audio_det)$/.test(c)));
    const rv = resumoDasVariantes(vB, vN, nova0, vRepB, vRepN, metam);
    extras = { ...extras, variantes: { criticaBase: rv.criticaBase, criticaNova: rv.criticaNova, criticaNovaRepetida: rv.criticaNovaRepetida, metamorficasQuebradas: rv.metamorficasQuebradas } };
    await Deno.writeTextFile(join(dirR, "extras.json"), JSON.stringify(extras, null, 1));
    await Deno.writeTextFile(join(dirR, "variantes.json"), JSON.stringify({ base: vB, nova: vN, novasErradas, repBase: vRepB, repNova: vRepN }));
    console.log(`variantes: ${vN.length} (crítica base ${rv.criticaBase} nova ${rv.criticaNova}, nova repetida ${rv.criticaNovaRepetida}, metamórficas quebradas ${rv.metamorficasQuebradas})`);
  }
  await fechar(await relatar(base0, nova0, repB, repN, 0));
}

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
for (let rep = 1; rep <= limites.repeticoes; rep++) {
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
