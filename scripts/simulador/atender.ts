// O ATENDENTE DE VERDADE ATENDENDO, SEM API: o código do bot roda sobre o espelho local (stubEspelho) e a chamada ao
// modelo é desviada para o Claude Code do plano (`claude -p`). Nada é gravado nem enviado. A nota é a mesma da prova
// paga (provaPura.compararProva). O passageiro são as mensagens reais da conversa, com o "sim" automático da prova.
//
//   deno run --allow-env --allow-read --allow-write --allow-run scripts/simulador/atender.ts [--so id,id] [--max 5]
//   SIM_MODELO=eco  -> não chama modelo nenhum (testa só o encanamento)
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { type Linha, URL_FALSA, faltas, usarBanco } from "./stubEspelho.ts";
import { pseudonimizar } from "./pseudonimo.ts";

const args = parseArgs(Deno.args, { string: ["espelho", "so", "max"] });
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const PASTA = args.espelho ?? join(CASA, ".simulador", "espelho");
const MEMO = join(CASA, ".simulador", "modelo");
await Deno.mkdir(MEMO, { recursive: true });
const pendentes = new Set<string>();
const ECO = Deno.env.get("SIM_MODELO") === "eco";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
for (const k of ["OPENAI_API_KEY", "CHATWOOT_API_TOKEN", "CHATWOOT_BOT_TOKEN"]) Deno.env.delete(k);
Deno.env.set("ANTHROPIC_API_KEY", "falsa"); // nunca sai da máquina: o fetch abaixo desvia a chamada

/** Uma volta do modelo pelo Claude do plano, guardada em disco (repetir não gasta de novo). */
async function modelo(corpo: Linha): Promise<Linha> {
  const rapido = String(corpo.model).includes("haiku") ? "haiku" : "sonnet";
  if (ECO) return { content: [{ type: "text", text: "Para qual dia e de onde você sai?" }], model: rapido, usage: {} };
  const pedido = JSON.stringify({ instrucoes: corpo.system, ferramentas: corpo.tools, mensagens: corpo.messages }, (k, v) => (k === "cache_control" ? undefined : v));
  const chave = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rapido + pedido)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  const arquivo = join(MEMO, `${chave}.json`);
  try {
    return JSON.parse(await Deno.readTextFile(arquivo));
  } catch { /* ainda não respondido */ }
  let json: Linha;
  if (Deno.env.get("SIM_MODELO") === "arquivo") {
    // sem login no CLI: um agente auxiliar responde. As instruções (grandes e repetidas) vão em arquivo à parte.
    const resposta = join(MEMO, `${chave}.resposta.json`);
    try {
      json = JSON.parse(await Deno.readTextFile(resposta));
    } catch {
      const fixo = JSON.stringify({ instrucoes: corpo.system, ferramentas: corpo.tools }, (k, v) => (k === "cache_control" ? undefined : v), 1);
      const idFixo = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fixo)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 12);
      await Deno.writeTextFile(join(MEMO, `instrucoes-${idFixo}.txt`), fixo);
      await Deno.writeTextFile(join(MEMO, `${chave}.pedido.txt`), `instrucoes-${idFixo}.txt\n` + JSON.stringify(corpo.messages, (k, v) => (k === "cache_control" ? undefined : v), 1));
      pendentes.add(chave);
      throw new Error("PENDENTE");
    }
  } else {
    const texto = "Você é o modelo de um atendente. Abaixo estão as instruções, as ferramentas e as mensagens. Dê o PRÓXIMO turno do assistente. " +
      'Responda SÓ com JSON: {"content":[{"type":"text","text":"..."}]} ou {"content":[{"type":"tool_use","name":"...","input":{}}]}.\n' + pedido;
    const win = Deno.build.os === "windows";
    const cli = ["claude", "-p", "--model", rapido, "--tools", "", "--strict-mcp-config"];
    const p = new Deno.Command(win ? "cmd" : cli[0], { args: win ? ["/c", ...cli] : cli.slice(1), stdin: "piped", stdout: "piped", stderr: "piped" }).spawn();
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(texto));
    await w.close();
    const r = await p.output();
    const saida = new TextDecoder().decode(r.stdout);
    if (!r.success) throw new Error(`claude -p falhou: ${(new TextDecoder().decode(r.stderr) || saida).slice(0, 200)}`);
    json = JSON.parse(saida.slice(saida.indexOf("{"), saida.lastIndexOf("}") + 1));
  }
  const content = (json.content as Linha[]).map((b, i) => (b.type === "tool_use" ? { ...b, id: `toolu_sim_${chave.slice(0, 8)}_${i}` } : b));
  const resposta = { content, model: rapido, usage: {}, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" };
  await Deno.writeTextFile(arquivo, JSON.stringify(resposta));
  return resposta;
}

const doEspelho = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const url = String(entrada instanceof Request ? entrada.url : entrada);
  if (!url.startsWith("https://api.anthropic.com/")) return doEspelho(entrada, init);
  return new Response(JSON.stringify(await modelo(JSON.parse(String(init?.body)))), { headers: { "content-type": "application/json" } });
}) as typeof fetch;

const { simularAtendimento } = await import("../../supabase/functions/_shared/provaDoAtendente.ts");
const { compararProva } = await import("../../supabase/functions/_shared/provaPura.ts");
const { diaCivil, bairroDaTabela } = await import("../../supabase/functions/_shared/agentePuro.ts");

const tabelas: Record<string, Linha[]> = {};
let rpc: Record<string, unknown> = {};
for await (const f of Deno.readDir(PASTA)) {
  if (!f.name.endsWith(".json")) continue;
  const dados = JSON.parse(await Deno.readTextFile(join(PASTA, f.name)));
  if (f.name === "_rpc.json") rpc = dados;
  else tabelas[f.name.slice(0, -5)] = dados;
}
pseudonimizar(tabelas);
usarBanco({ tabelas, rpc });

let casos = (tabelas.bot_casos ?? []).filter((c) => c.ativo !== false && c.chatwoot_conversation_id && c.mensagem_id);
if (args.so) casos = casos.filter((c) => args.so!.split(",").some((p) => String(c.id).startsWith(p)));
casos = casos.slice(0, Number(args.max ?? 5)); // poucos por padrão: cada turno gasta limite do plano
const bairros = (tabelas.neighborhood_pricing ?? []) as { neighborhood: string }[];
const preco = new Map((tabelas.reservations ?? []).map((r) => [r.id, r.unit_price]));

const log = console.log;
const placar: Record<string, number> = {};
for (const c of casos) {
  console.log = () => {}; // o código do bot escreve eventos no console
  let linha: string;
  try {
    const r = await simularAtendimento({
      conversationId: c.conversation_id,
      chatwootConversationId: Number(c.chatwoot_conversation_id),
      mensagemId: Number(c.mensagem_id),
      telefone: String(c.telefone),
      marcaEm: String(c.marca_em),
    });
    const esperado = ((c.esperado ?? []) as Linha[]).map((e) => ({ ...e, unit_price: preco.get(e.reservation_id) ?? null }));
    const cmp = compararProva(esperado as never, r.acoes, {
      ultimaResposta: r.ultimaResposta,
      pendenteOk: c.pendente_ok === true,
      mudouDepois: c.mudou_depois != null && c.verificado !== true,
      diaDaMarca: diaCivil(new Date(c.marca_em)),
      textoDoCliente: r.turnos.flatMap((t) => t.cliente).join("\n"),
      bairroNaTabela: (b: string) => bairroDaTabela(b, bairros)?.neighborhood ?? null,
    });
    placar[cmp.resultado] = (placar[cmp.resultado] ?? 0) + 1;
    linha = `${String(c.id).slice(0, 8)} ${cmp.resultado} ${JSON.stringify(cmp.diferencas)}`;
  } catch (e) {
    placar.falha = (placar.falha ?? 0) + 1;
    linha = `${String(c.id).slice(0, 8)} falha ${(e as Error).message.slice(0, 200)}`;
  }
  console.log = log;
  if (pendentes.size) {
    log("PENDENTE", join(MEMO, `${[...pendentes][0]}.pedido.txt`));
    Deno.exit(2);
  }
  log(linha);
}
log("placar:", JSON.stringify(placar), "| leituras que o espelho não tinha:", faltas.size);
