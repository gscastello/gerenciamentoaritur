// scripts/simulador/simular.ts
//
// Roda a cadeia async de verdade do Agendado (simularAgendado → lerEGravar) sobre o ESPELHO do banco (dados reais,
// pseudonimizados ao carregar), com rede e IA paga bloqueadas e a trava de custo ligada.
//   C) reprodução: cada caso de bot_casos, com a leitura guardada (mesma chave) ou, sem ela, a "leitura ideal"
//      (o que ficou, escrito como a IA escreveria) — e compara com o esperado como a avaliação compara.
//   D) projeção (--projetar): variantes determinísticas de cada caso (variantes.ts) contra a invariante
//      (invariante.ts): nunca grava errado nem cala.
// Rodar (ver README): deno run --allow-env --allow-read --allow-write scripts/simulador/simular.ts [--projetar]
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { escritas, faltas, URL_FALSA, usarBanco, usarLeitura } from "./stubEspelho.ts";
import * as stub from "./stubEspelho.ts";
import type { Linha } from "./postgrest.ts";
import { pseudonimizar } from "./pseudonimo.ts";
import { classificar, type Desfecho, GRAVIDADE } from "./invariante.ts";
import { type CasoBase, type Fala, gerarVariantes, type Variante } from "./variantes.ts";
import type { PedidoExtraido } from "../../supabase/functions/_shared/rascunhoPuro.ts";
import { compararCaso, type ViagemDoCaso } from "../../supabase/functions/_shared/avaliacaoPura.ts";
import { bairroDaTabela } from "../../supabase/functions/_shared/agentePuro.ts";
import { variantesTelefone } from "../../supabase/functions/_shared/telefone.ts";

const args = parseArgs(Deno.args, { string: ["espelho", "so", "max", "saida"], boolean: ["projetar"] });
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
const PASTA = args.espelho ?? join(CASA, ".simulador", "espelho");

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CHATWOOT_API_TOKEN", "CHATWOOT_BOT_TOKEN"]) Deno.env.delete(k);
const { simularAgendado } = await import("../../supabase/functions/_shared/rascunhoReserva.ts");
const { travarCusto } = await import("../../supabase/functions/_shared/semCusto.ts");
travarCusto(true);
// o código do bot escreve eventos JSON no console: silencia para o relatório ficar legível
const logOriginal = console.log;
const calar = () => (console.log = () => {});
const falar = () => (console.log = logOriginal);

// ---------- espelho ----------
const tabelas: Record<string, Linha[]> = {};
let rpc: Record<string, unknown> = {};
for await (const f of Deno.readDir(PASTA)) {
  if (!f.name.endsWith(".json")) continue;
  const dados = JSON.parse(await Deno.readTextFile(join(PASTA, f.name)));
  if (f.name === "_rpc.json") rpc = dados;
  else tabelas[f.name.slice(0, -5)] = dados;
}
pseudonimizar(tabelas);
const bairros = (tabelas.neighborhood_pricing ?? []) as { neighborhood: string }[];
const naTabela = (b: string) => bairroDaTabela(b, bairros)?.neighborhood ?? null;
// a última avaliação de cada caso (de qualquer rodada): o que a produção planejou com a mesma leitura
const ultimaRodada = new Map<string, Linha>();
for (const a of [...(tabelas.bot_avaliacoes ?? [])].sort((x, y) => Date.parse(x.criado_em) - Date.parse(y.criado_em))) ultimaRodada.set(a.caso_id, a);
/** Assinatura do que foi planejado: dia, sentido, ponto, quantidade e se ficou pendente. */
const assinatura = (ps: Linha[] | undefined) =>
  JSON.stringify((ps ?? []).map((p) => [p.trip_date, p.direction, p.route_point_code ?? null, Number(p.quantity ?? 0), !!p.pendencia]).sort());

const curto = (id: string) => String(id).slice(0, 8);
let casos = (tabelas.bot_casos ?? []).filter((c) => c.ativo !== false && c.chatwoot_conversation_id && c.mensagem_id);
if (args.so) casos = casos.filter((c) => args.so!.split(",").some((p) => String(c.id).startsWith(p)));
if (args.max) casos = casos.slice(0, Number(args.max));

/** O que ficou, escrito como a IA escreveria (a "leitura ideal"): testa as regras do código com a IA certa. */
function leituraIdeal(esperado: ViagemDoCaso[]): PedidoExtraido[] {
  return esperado.map((e) => ({
    tipo: e.type ?? "passagem",
    data: e.trip_date,
    direcao: e.direction,
    ponto: e.route_point_code,
    bairro: e.pickup_neighborhood ?? null,
    quantidade: e.quantity,
    cidade_dita: e.direction === "volta" ? e.route_point_code : null,
  }));
}

function bancoDoCaso(c: Linha, obs: Fala[], mudanca?: Variante["banco"]) {
  const t: Record<string, Linha[]> = { ...tabelas, bot_observations: obs };
  const b: stub.Banco = { tabelas: t, rpc };
  if (mudanca === "cliente_novo") {
    const formas = new Set(variantesTelefone(c.telefone));
    t.customers = (tabelas.customers ?? []).filter((x) => !variantesTelefone(x.phone).some((f) => formas.has(f)) && !variantesTelefone(x.phone_secondary).some((f) => formas.has(f)));
  }
  if (mudanca === "rua_repetida") {
    const lugar = (a: Linha) => String(a.p_texto ?? "").slice(0, 60);
    b.rpcFixa = {
      fn_lugares_no_texto: (a) => [{ tipo: "rua", nome: lugar(a), em_pirapemas: true, em_cantanhede: true, reservas_pirapemas: 3, reservas_cantanhede: 3 }],
      fn_bairro_pelo_endereco: (a) => [{ bairro: bairros[0]?.neighborhood ?? "Centro", lugar: lugar(a), tipo: "rua", ocorrencias: 3, confirmado: false, fonte: "reservas" }],
    };
  }
  return b;
}

const resumo = (p: Linha) => ({
  trip_date: p.trip_date,
  direction: p.direction,
  route_point_code: p.route_point_code,
  quantity: p.quantity,
  pickup_neighborhood: p.pickup_neighborhood,
  type: p.type,
  pendencia: p.pendencia ?? null,
});

async function rodar(c: Linha, banco: stub.Banco, leitura: PedidoExtraido[] | null, forcada = false) {
  usarBanco(banco);
  usarLeitura(leitura, forcada);
  calar();
  try {
    const r = await simularAgendado({
      conversationId: c.conversation_id,
      chatwootConversationId: Number(c.chatwoot_conversation_id),
      mensagemId: Number(c.mensagem_id),
      telefone: String(c.telefone),
      marcaEm: String(c.marca_em),
      memoria: true,
    });
    return { ok: true as const, planejadas: r.planejadas.map(resumo), motivos: r.motivos as string[], fonte: stub.fonteDaLeitura, leitura: stub.leituraServida };
  } catch (e) {
    return { ok: false as const, erro: String(e).slice(0, 200), semLeitura: /sem leitura guardada/.test(String(e)) };
  } finally {
    falar();
  }
}

// ---------- C) reprodução ----------
const reproducao: Linha[] = [];
const bases: { caso: Linha; base: CasoBase }[] = [];
for (const c of casos) {
  const obs = (tabelas.bot_observations ?? [])
    .filter((o) => String(o.chatwoot_conversation_id) === String(c.chatwoot_conversation_id)) as (Fala & Linha)[];
  const esperado = (c.esperado ?? []) as ViagemDoCaso[];
  let r = await rodar(c, bancoDoCaso(c, obs), null);
  let fonte: string = r.ok ? (r.fonte ?? "nenhuma") : "sem leitura guardada";
  if (!r.ok && r.semLeitura) {
    r = await rodar(c, bancoDoCaso(c, obs), leituraIdeal(esperado));
    fonte = "leitura ideal";
  }
  const prod = ultimaRodada.get(c.id);
  const linha: Linha = { caso: curto(c.id), fonte, producao: prod?.resultado ?? null, producaoEm: prod?.criado_em ?? null };
  if (!r.ok) {
    linha.resultado = "erro";
    linha.diferencas = [r.erro];
  } else {
    const cmp = compararCaso(esperado, r.planejadas, {
      motivos: r.motivos,
      pendenteOk: c.pendente_ok === true,
      mudouDepois: c.mudou_depois != null && c.verificado !== true,
      bairroNaTabela: naTabela,
    });
    Object.assign(linha, { resultado: cmp.resultado, diferencas: cmp.diferencas, planejadas: r.planejadas, motivos: r.motivos });
    // mesma leitura, mesmo plano que a produção fez? (só faz sentido com a leitura guardada)
    if (prod?.lido?.planejadas) linha.igualAProducao = assinatura(r.planejadas) === assinatura(prod.lido.planejadas);
    bases.push({ caso: c, base: { id: c.id, marcaEm: c.marca_em, esperado, obs, leitura: r.leitura ?? leituraIdeal(esperado) } });
  }
  reproducao.push(linha);
}

// ---------- D) projeção ----------
const projecao: Linha[] = [];
if (args.projetar) {
  for (const { caso, base } of bases) {
    for (const v of gerarVariantes(base)) {
      if (!v.leitura) {
        projecao.push({ caso: curto(caso.id), padrao: v.padrao, desfecho: "precisa de leitor" });
        continue;
      }
      // a variante usa a leitura DELA, mesmo quando a conversa é a mesma do caso (a guardada seria a original)
      const r = await rodar(caso, bancoDoCaso(caso, v.obs, v.banco), v.leitura, true);
      if (!r.ok) {
        projecao.push({ caso: curto(caso.id), padrao: v.padrao, desfecho: "erro", diferencas: [r.erro] });
        continue;
      }
      const k = classificar(v.verdade, r.planejadas, r.motivos, naTabela);
      projecao.push({ caso: curto(caso.id), padrao: v.padrao, desfecho: k.desfecho, gravidade: GRAVIDADE[k.desfecho], diferencas: k.diferencas });
    }
  }
}

// ---------- relatório ----------
const conta = (xs: Linha[], campo: string) => xs.reduce((m, x) => ((m[x[campo]] = (m[x[campo]] ?? 0) + 1), m), {} as Record<string, number>);
console.log(`\nREPRODUÇÃO — ${reproducao.length} casos`);
console.log("por fonte da leitura:", conta(reproducao, "fonte"));
console.log("resultado:", conta(reproducao, "resultado"));
const comparaveis = reproducao.filter((l) => l.fonte === "memo" && l.igualAProducao !== undefined);
console.log(`leitura guardada e o mesmo plano da última avaliação da produção: ${comparaveis.filter((l) => l.igualAProducao).length}/${comparaveis.length}`);
for (const l of comparaveis.filter((l) => !l.igualAProducao)) console.log(`  ≠ produção ${l.caso} (avaliado em ${String(l.producaoEm).slice(0, 10)})`);
for (const l of reproducao.filter((l) => l.resultado !== "certo")) console.log(`  ${l.caso} [${l.fonte}] ${l.resultado} — ${(l.diferencas ?? []).join("; ")}`);
if (args.projetar) {
  console.log(`\nPROJEÇÃO — ${projecao.filter((p) => p.desfecho).length} variantes`);
  const porPadrao = new Map<string, Record<string, number>>();
  for (const p of projecao.filter((p) => p.desfecho)) {
    const m = porPadrao.get(p.padrao) ?? {};
    m[p.desfecho] = (m[p.desfecho] ?? 0) + 1;
    porPadrao.set(p.padrao, m);
  }
  for (const [padrao, m] of porPadrao) console.log(`  ${padrao.padEnd(34)} ${JSON.stringify(m)}`);
  const ruins: Desfecho[] = ["grava_errado", "cala"];
  for (const p of projecao.filter((p) => ruins.includes(p.desfecho))) console.log(`  ✗ ${p.padrao} ${p.caso} ${p.desfecho} — ${(p.diferencas ?? []).join("; ")}`);
}
if (faltas.size) console.log(`\nfaltou no espelho (${faltas.size}): rode exportar.ts --rpcs com o arquivo do relatório`);
const saida = args.saida ?? join(CASA, ".simulador", "relatorios");
await Deno.mkdir(saida, { recursive: true });
const arquivo = join(saida, `simulador-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await Deno.writeTextFile(arquivo, JSON.stringify({ reproducao, projecao, faltas: [...faltas], escritas: [...new Set(escritas)] }, null, 1));
console.log(`relatório: ${arquivo}`);
