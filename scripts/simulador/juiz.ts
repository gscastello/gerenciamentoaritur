// Juiz (CLI): dossiês cegos para subagentes, validação da saída e resumo para o G5. Sem IA, sem rede.
//   deno run -A scripts/simulador/juiz.ts montar --rodada R [--modelo haiku|sonnet] [--lote 50]
//   deno run -A scripts/simulador/juiz.ts gravar <manifesto.json>
//   deno run -A scripts/simulador/juiz.ts resumo --rodada R      (lê juiz/adjudicacoes.json, se houver; grava extras.json)
// Os dossiês e o cache (juiz-cache/<hash>.json) ficam em ~/.simulador, fora do repositório.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { type Adjudicacao, compararComCodigo, conferirLinha, type Dossie, embaralhar, type Julgamento, montarDossie, type ParDeVeredito, resumoParaOGate } from "./juizPuro.ts";
import { idDoLote } from "./lotesPuro.ts";

const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const CACHE = join(CASA, ".simulador", "juiz-cache");
const lerJson = async <T>(f: string, padrao: T): Promise<T> => {
  try {
    return JSON.parse(await Deno.readTextFile(f));
  } catch {
    return padrao;
  }
};
type Dados = { base: Record<string, unknown>[]; nova: Record<string, unknown>[] };
type Mapa = { dossie: string; caso: string; versao: "base" | "nova"; codigo: string }[];

const a = parseArgs(Deno.args, { string: ["rodada", "modelo", "lote"] });
const [cmd, alvo] = a._ as string[];

if (cmd === "montar") {
  if (!a.rodada) throw new Error("--rodada obrigatório");
  const dirR = join(CASA, ".simulador", "rodadas", a.rodada), dirJ = join(dirR, "juiz");
  await Deno.mkdir(dirJ, { recursive: true });
  await Deno.mkdir(CACHE, { recursive: true });
  const dados = await lerJson<Dados | null>(join(dirR, "dados.json"), null);
  if (!dados) throw new Error("sem dados.json: a rodada ainda não terminou");
  const casos = new Map((await lerJson<Record<string, unknown>[]>(join(CASA, ".simulador", "espelho", "bot_casos.json"), [])).map((c) => [String(c.id).slice(0, 8), c]));
  const mapa: Mapa = [];
  const dossies = new Map<string, Dossie>();
  for (const versao of ["base", "nova"] as const) {
    for (const l of dados[versao]) {
      const c = casos.get(String(l.caso));
      if (!c || !Array.isArray(l.turnos) || !["certo", "pendente", "faltou", "errado"].includes(String(l.resultado))) continue;
      const d = await montarDossie({ turnos: l.turnos as never, acoes: (l.acoes ?? []) as never, esperado: (c.esperado ?? []) as never, marcaEm: (c.marca_em as string) ?? null });
      mapa.push({ dossie: d.dossie, caso: String(l.caso), versao, codigo: String(l.resultado) });
      dossies.set(d.dossie, d);
    }
  }
  await Deno.writeTextFile(join(dirJ, "mapa.json"), JSON.stringify(mapa));
  const faltam: string[] = [];
  for (const id of dossies.keys()) if (!(await Deno.stat(join(CACHE, `${id}.json`)).catch(() => null))) faltam.push(id);
  const ordem = embaralhar(faltam);
  const tam = Number(a.lote ?? 50);
  for (let i = 0; i < ordem.length; i += tam) {
    const parte = ordem.slice(i, i + tam);
    for (const id of parte) await Deno.writeTextFile(join(dirJ, `${id}.json`), JSON.stringify(dossies.get(id), null, 1));
    const lote = await idDoLote(parte);
    const man = { lote, papel: "juiz", modelo: a.modelo ?? "haiku", dossies: parte.map((id) => join(dirJ, `${id}.json`)), saida: join(dirJ, `${lote}.saida.jsonl`) };
    const caminho = join(dirJ, `${lote}.json`);
    await Deno.writeTextFile(caminho, JSON.stringify(man, null, 1));
    console.log(`LOTE ${caminho} juiz ${man.modelo} ${parte.length}`);
  }
  console.log(`dossiês ${dossies.size}, já julgados ${dossies.size - faltam.length}, a julgar ${faltam.length}`);
} else if (cmd === "gravar" && alvo) {
  const man = await lerJson<{ dossies: string[]; saida: string }>(alvo, { dossies: [], saida: "" });
  const dossies = new Map<string, Dossie>();
  for (const p of man.dossies) {
    const d = await lerJson<Dossie | null>(p, null);
    if (d) dossies.set(d.dossie, d);
  }
  await Deno.mkdir(CACHE, { recursive: true });
  let gravados = 0, anulados = 0;
  const invalidos: Record<string, number> = {};
  for (const linha of (await Deno.readTextFile(man.saida).catch(() => "")).split(/\r?\n/).filter((l) => l.trim())) {
    let o: { dossie?: string };
    try {
      o = JSON.parse(linha);
    } catch {
      invalidos.json_invalido = (invalidos.json_invalido ?? 0) + 1;
      continue;
    }
    const d = dossies.get(String(o.dossie));
    const r = d ? conferirLinha(o, d) : "dossie_fora_do_lote";
    if (typeof r === "string") {
      invalidos[r] = (invalidos[r] ?? 0) + 1;
      continue;
    }
    if (await Deno.stat(join(CACHE, `${r.dossie}.json`)).catch(() => null)) continue; // primeira leitura vence
    await Deno.writeTextFile(join(CACHE, `${r.dossie}.json`), JSON.stringify(r));
    gravados++;
    anulados += r.anulados.length;
  }
  console.log(`julgados=${gravados} itens_anulados_por_prova_falsa=${anulados} invalidos=${JSON.stringify(invalidos)}`);
} else if (cmd === "resumo") {
  if (!a.rodada) throw new Error("--rodada obrigatório");
  const dirR = join(CASA, ".simulador", "rodadas", a.rodada), dirJ = join(dirR, "juiz");
  const mapa = await lerJson<Mapa>(join(dirJ, "mapa.json"), []);
  const pares: ParDeVeredito[] = [];
  let semJulgamento = 0;
  for (const m of mapa) {
    const j = await lerJson<Julgamento | null>(join(CACHE, `${m.dossie}.json`), null);
    if (!j) {
      semJulgamento++;
      continue;
    }
    if (m.versao === "nova") pares.push({ ...m, juiz: j.sem_prova ? "sem_prova" : j.veredito });
  }
  const adj = await lerJson<Adjudicacao[]>(join(dirJ, "adjudicacoes.json"), []);
  const c = compararComCodigo(pares);
  const r = resumoParaOGate(c, adj);
  console.log(`juiz×código (nova): n=${c.n} concordância=${(c.concordancia * 100).toFixed(1)}% κ=${c.kappa.toFixed(2)} desacordos=${c.desacordos.length} sem adjudicar=${r.desacordosSemAdjudicar} FP=${r.fp} FN=${r.fn} FN sem teste=${r.fnSemTeste} sem julgamento=${semJulgamento}`);
  for (const d of c.desacordos) console.log(`  DESACORDO ${d.dossie} caso=${d.caso} código=${d.codigo} juiz=${d.juiz}`);
  if (semJulgamento) console.log("faltam julgamentos: G5 não é gravado");
  else {
    const extras = await lerJson<Record<string, unknown>>(join(dirR, "extras.json"), {});
    await Deno.writeTextFile(join(dirR, "extras.json"), JSON.stringify({ ...extras, juiz: { concordancia: r.concordancia, fnSemTeste: r.fnSemTeste, desacordosSemAdjudicar: r.desacordosSemAdjudicar } }, null, 1));
  }
} else {
  console.log("uso: juiz.ts montar --rodada R | gravar <manifesto> | resumo --rodada R");
  Deno.exit(64);
}
