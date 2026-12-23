// Lotes dos subagentes respondentes (CLI). Sem IA, sem rede, sem API.
//   deno run -A scripts/simulador/lotes.ts montar --rodada R [--triagem haiku|sonnet] [--pasta ~/.simulador/modelo]
//   deno run -A scripts/simulador/lotes.ts gravar <manifesto.json> [--pasta ...]
// `montar` imprime `LOTE <manifesto> respondente <modelo> <n>`; `gravar` valida a saída do subagente e cria <chave>.resposta.json.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { ferramentasDasInstrucoes, irmaoDoPedido, type Lote, montarLotes, type PedidoPendente, validarSaida } from "./lotesPuro.ts";
import { lerCabecalho, type Modelo } from "./pedidoPuro.ts";

const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
export const PASTA_MODELO = join(CASA, ".simulador", "modelo");
export const pastaDaRodada = (r: string) => join(CASA, ".simulador", "rodadas", r);

const existe = async (p: string) => !!(await Deno.stat(p).catch(() => null));

/** Pedidos do cache sem resposta (`<chave>.resposta.json` ou `<chave>.json` ausentes). Só chaves de 32 hex (o passageiro-agente tem outro nome). */
export async function pedidosPendentes(pasta = PASTA_MODELO): Promise<PedidoPendente[]> {
  const nomes = new Set<string>();
  for await (const f of Deno.readDir(pasta)) nomes.add(f.name);
  const out: PedidoPendente[] = [];
  for (const n of nomes) {
    const m = n.match(/^([0-9a-f]{32})\.pedido\.txt$/);
    if (!m || nomes.has(`${m[1]}.resposta.json`) || nomes.has(`${m[1]}.json`)) continue;
    const txt = await Deno.readTextFile(join(pasta, n));
    const h = lerCabecalho(txt);
    if (h.instrucoes) out.push({ chave: m[1], modelo: h.modelo, instrucoes: h.instrucoes, irmao: await irmaoDoPedido(txt) });
  }
  return out;
}

export type Manifesto = { lote: string; papel: "respondente"; modelo: Modelo; instrucoes: string; pedidos: string[]; saida: string };

export async function escreverManifestos(rodada: string, lotes: Lote[], pasta = PASTA_MODELO): Promise<string[]> {
  const dir = join(pastaDaRodada(rodada), "lotes");
  await Deno.mkdir(dir, { recursive: true });
  const caminhos: string[] = [];
  for (const l of lotes) {
    const man: Manifesto = {
      lote: l.lote, papel: "respondente", modelo: l.modelo, instrucoes: join(pasta, l.instrucoes),
      pedidos: l.chaves.map((c) => join(pasta, `${c}.pedido.txt`)), saida: join(dir, `${l.lote}.saida.jsonl`),
    };
    const caminho = join(dir, `${l.lote}.json`);
    await Deno.writeTextFile(caminho, JSON.stringify(man, null, 1));
    caminhos.push(caminho);
  }
  return caminhos;
}

/** Valida a saída do lote e cria as respostas (formato do atender.ts: { content }). Não sobrescreve resposta existente. */
export async function gravarManifesto(caminho: string, pasta = PASTA_MODELO): Promise<{ gravadas: number; invalidas: Record<string, number>; jaTinham: number }> {
  const man = JSON.parse(await Deno.readTextFile(caminho)) as Manifesto;
  const chaves = new Set(man.pedidos.map((p) => p.replace(/\\/g, "/").split("/").pop()!.replace(".pedido.txt", "")));
  const texto = await Deno.readTextFile(man.saida).catch(() => "");
  const jaExistem = new Set<string>();
  for (const c of chaves) if ((await existe(join(pasta, `${c}.resposta.json`))) || (await existe(join(pasta, `${c}.json`)))) jaExistem.add(c);
  const r = validarSaida(texto, { chaves, ferramentas: ferramentasDasInstrucoes(await Deno.readTextFile(man.instrucoes)), jaExistem });
  for (const v of r.validas) await Deno.writeTextFile(join(pasta, `${v.chave}.resposta.json`), JSON.stringify({ content: v.content }));
  const invalidas: Record<string, number> = {};
  for (const m of r.invalidas) invalidas[m] = (invalidas[m] ?? 0) + 1;
  return { gravadas: r.validas.length, invalidas, jaTinham: r.jaTinham };
}

/** `so` = só estas chaves (os pendentes DESTA rodada; sem ele, tudo que está sem resposta no cache, inclusive sobras de rodadas antigas). Grava o que já veio de manifestos anteriores da rodada e monta lotes só com o que falta. */
export async function montar(rodada: string, o: { pasta?: string; triagem?: Modelo; so?: Set<string> } = {}): Promise<{ caminho: string; lote: Lote }[]> {
  const pasta = o.pasta ?? PASTA_MODELO;
  const dir = join(pastaDaRodada(rodada), "lotes");
  try {
    for await (const f of Deno.readDir(dir)) if (/^r-[0-9a-f]{12}\.json$/.test(f.name)) await gravarManifesto(join(dir, f.name), pasta);
  } catch { /* primeira vez */ }
  const lotes = await montarLotes((await pedidosPendentes(pasta)).filter((p) => !o.so || o.so.has(p.chave)), undefined, o.triagem);
  const caminhos = await escreverManifestos(rodada, lotes, pasta);
  return lotes.map((lote, i) => ({ caminho: caminhos[i], lote }));
}

if (import.meta.main) {
  const a = parseArgs(Deno.args, { string: ["rodada", "triagem", "pasta"] });
  const [cmd, alvo] = a._ as string[];
  if (cmd === "montar") {
    if (!a.rodada) throw new Error("--rodada obrigatório");
    const r = await montar(a.rodada, { pasta: a.pasta, triagem: a.triagem as Modelo | undefined });
    for (const x of r) console.log(`LOTE ${x.caminho} respondente ${x.lote.modelo} ${x.lote.chaves.length}`);
    if (!r.length) console.log("nenhum pedido pendente");
  } else if (cmd === "gravar" && alvo) {
    const r = await gravarManifesto(alvo, a.pasta);
    console.log(`gravadas=${r.gravadas} invalidas=${Object.values(r.invalidas).reduce((s, x) => s + x, 0)} ${JSON.stringify(r.invalidas)} jaTinham=${r.jaTinham}`);
  } else {
    console.log("uso: lotes.ts montar --rodada R | lotes.ts gravar <manifesto.json>");
    Deno.exit(64);
  }
}
