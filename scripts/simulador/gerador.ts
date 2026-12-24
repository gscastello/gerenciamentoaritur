// Gerador de variantes (CLI): lotes para subagentes (paráfrase e áudio) e conferência dos fatos pelo código. Sem IA, sem rede.
//   deno run -A scripts/simulador/gerador.ts montar --rodada R [--n 300] [--lote 15]
//   deno run -A scripts/simulador/gerador.ts gravar <manifesto.json>
// Aceitas ficam em ~/.simulador/rodadas/R/variantes/aceitas.json; o atender.ts as lê com SIM_VARIANTES=<esse arquivo> --mut.
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { amostraEstratificada, conferirGerada, estratoDoCaso, type Gerada } from "./geradorPuro.ts";
import { casosParaRodar } from "./rodadaPura.ts";
import { idDoLote } from "./lotesPuro.ts";

const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const lerJson = async <T>(f: string, padrao: T): Promise<T> => {
  try {
    return JSON.parse(await Deno.readTextFile(f));
  } catch {
    return padrao;
  }
};
const a = parseArgs(Deno.args, { string: ["rodada", "n", "lote"] });
const [cmd, alvo] = a._ as string[];
const esp = (t: string) => join(CASA, ".simulador", "espelho", `${t}.json`);

async function lugares(): Promise<string[]> {
  const r = (await lerJson<{ name?: string }[]>(esp("route_points"), [])).map((x) => x.name);
  const b = (await lerJson<{ neighborhood?: string }[]>(esp("neighborhood_pricing"), [])).map((x) => x.neighborhood);
  const p = (await lerJson<{ apelido?: string }[]>(esp("bairro_aliases"), [])).map((x) => x.apelido);
  return [...new Set([...r, ...b, ...p].filter((x): x is string => !!x))];
}

if (cmd === "montar") {
  if (!a.rodada) throw new Error("--rodada obrigatório");
  const dir = join(CASA, ".simulador", "rodadas", a.rodada, "variantes");
  await Deno.mkdir(dir, { recursive: true });
  const casos = casosParaRodar(await lerJson<Record<string, unknown>[]>(esp("bot_casos"), []));
  const obs = await lerJson<Record<string, unknown>[]>(esp("bot_observations"), []);
  const msgs = (c: Record<string, unknown>) =>
    obs.filter((o) => String(o.chatwoot_conversation_id) === String(c.chatwoot_conversation_id) && o.author === "cliente" && Date.parse(String(o.created_at)) < Date.parse(String(c.marca_em)))
      .sort((x, y) => Date.parse(String(x.created_at)) - Date.parse(String(y.created_at))).map((o) => String(o.content ?? ""));
  const com = casos.filter((c) => msgs(c).length > 0);
  const ids = amostraEstratificada(com.map((c) => ({ id: String(c.id).slice(0, 8), estrato: estratoDoCaso((c.esperado ?? []) as never, String(c.marca_em)) })), Number(a.n ?? 300));
  const sorteados = new Set(ids);
  const itens = com.filter((c) => sorteados.has(String(c.id).slice(0, 8))).map((c) => ({ caso: String(c.id).slice(0, 8), mensagens: msgs(c) }));
  const L = await lugares();
  const tam = Number(a.lote ?? 15);
  for (let i = 0; i < itens.length; i += tam) {
    const parte = itens.slice(i, i + tam).map((it) => ({ ...it, tipo: ["parafrase", "audio"] }));
    const lote = await idDoLote(parte.map((p) => p.caso));
    const man = { lote, papel: "gerador", modelo: "sonnet", itens: parte, saida: join(dir, `${lote}.saida.jsonl`) };
    const caminho = join(dir, `${lote}.json`);
    await Deno.writeTextFile(caminho, JSON.stringify(man, null, 1));
    console.log(`LOTE ${caminho} gerador sonnet ${parte.length}`);
  }
  await Deno.writeTextFile(join(dir, "amostra.json"), JSON.stringify({ n: itens.length, ids, lugares: L.length }));
  console.log(`amostra de ${itens.length} casos (de ${com.length})`);
} else if (cmd === "gravar" && alvo) {
  const man = await lerJson<{ itens: { caso: string; mensagens: string[] }[]; saida: string }>(alvo, { itens: [], saida: "" });
  const dir = join(alvo, "..");
  const itens = new Map(man.itens.map((i) => [i.caso, i]));
  const aceitas = await lerJson<Gerada[]>(join(dir, "aceitas.json"), []);
  const chaves = new Set(aceitas.map((g) => `${g.caso}|${g.tipo}|${g.n}`));
  const descartes = await lerJson<Record<string, number>>(join(dir, "descartadas.json"), {});
  const L = await lugares();
  let novas = 0;
  for (const linha of (await Deno.readTextFile(man.saida).catch(() => "")).split(/\r?\n/).filter((l) => l.trim())) {
    let o: unknown;
    try {
      o = JSON.parse(linha);
    } catch {
      descartes.json_invalido = (descartes.json_invalido ?? 0) + 1;
      continue;
    }
    const r = conferirGerada(o, itens, L);
    if (!r.ok) {
      descartes[r.motivo] = (descartes[r.motivo] ?? 0) + 1;
      continue;
    }
    const k = `${r.v.caso}|${r.v.tipo}|${r.v.n}`;
    if (chaves.has(k)) continue; // primeira vence
    chaves.add(k);
    aceitas.push(r.v);
    novas++;
  }
  await Deno.writeTextFile(join(dir, "aceitas.json"), JSON.stringify(aceitas));
  await Deno.writeTextFile(join(dir, "descartadas.json"), JSON.stringify(descartes));
  console.log(`aceitas=${novas} (total ${aceitas.length}) descartadas=${JSON.stringify(descartes)}`);
} else {
  console.log("uso: gerador.ts montar --rodada R [--n 300] | gravar <manifesto>");
  Deno.exit(64);
}
