// G7: compara a rodada (nova, rep 0) com as rodadas pagas antigas `atendente-*` guardadas em bot_avaliacoes (espelho local).
//   deno run -A scripts/simulador/calibrar.ts --rodada R
// Usa ~/.simulador/rodadas/R/dados.json (a rodada precisa ter rodado os casos da produção; senão imprime o comando exato)
// e grava `calibracao` em extras.json. Sem rede, sem API. Se bot_avaliacoes.json não existe no espelho, G7 fica "não medido":
//   deno run -A scripts/simulador/atualizar-espelho.ts plano   (gera o SQL de bot_avaliacoes) -> execute_sql (só select) -> importar
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { calibrar, producaoMaisRecente } from "./calibrarPura.ts";

const a = parseArgs(Deno.args, { string: ["rodada"] });
if (!a.rodada) throw new Error("--rodada obrigatório");
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const dirR = join(CASA, ".simulador", "rodadas", a.rodada);
const lerJson = async <T>(f: string, p: T): Promise<T> => {
  try {
    return JSON.parse(await Deno.readTextFile(f));
  } catch {
    return p;
  }
};
const avs = await lerJson<never[]>(join(CASA, ".simulador", "espelho", "bot_avaliacoes.json"), []);
const prod = producaoMaisRecente(avs);
if (!prod.length) {
  console.log("G7 não medido: sem rodadas atendente-* em ~/.simulador/espelho/bot_avaliacoes.json.\nObtenha: deno run -A scripts/simulador/atualizar-espelho.ts plano; execute_sql (só select) de cada .sql; atualizar-espelho.ts importar <saida>.");
  Deno.exit(3);
}
const dados = await lerJson<{ nova: never[] } | null>(join(dirR, "dados.json"), null);
if (!dados) throw new Error("sem dados.json: termine a rodada antes");
const r = calibrar(prod, dados.nova);
console.log(`calibração: n=${r.n} concordância=${(r.concordancia * 100).toFixed(1)}% κ=${r.kappa.toFixed(2)} primeira ação ${(r.primeiraAcao.concordancia * 100).toFixed(1)}% (n=${r.primeiraAcao.n}) produção sem simulação=${r.faltando.length}`);
if (r.faltando.length) console.log(`faltam ${r.faltando.length} casos na rodada; rode: avaliar.ts --rodada ${a.rodada}-cal --sem-base --so ${r.faltando.join(",")}`);
if (r.n) {
  const extras = await lerJson<Record<string, unknown>>(join(dirR, "extras.json"), {});
  await Deno.writeTextFile(join(dirR, "extras.json"), JSON.stringify({ ...extras, calibracao: { concordancia: r.concordancia, kappa: r.kappa } }, null, 1));
}
