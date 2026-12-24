// O ATENDENTE DE VERDADE ATENDENDO, SEM API: o código do bot roda sobre o espelho local (stubEspelho) e a chamada ao
// modelo é desviada para o Claude Code do plano (`claude -p`). Nada é gravado nem enviado. A nota é a mesma da prova
// paga (provaPura.compararProva). O passageiro são as mensagens reais da conversa, com o "sim" automático da prova.
//
//   deno run --allow-env --allow-read --allow-write --allow-run scripts/simulador/atender.ts [--so id,id] [--max 5] [--voltas 4]
//   SIM_MODELO=eco  -> não chama modelo nenhum (testa só o encanamento)
//   SIM_MODELO=arquivo -> o modelo é um agente que responde por arquivo
//   SIM_PASSAGEIRO=agente -> quando a regra não cobre, o passageiro é um agente que responde por arquivo
// Quando o atendente faz uma pergunta nova e as mensagens reais acabaram, o passageiro simulado responde (turno
// sintético, marcado no relatório): primeiro por regra a partir do gabarito do caso; se a regra não cobre, o texto
// fixo "Não sei agora, depois eu te falo" (o pedido do passageiro-agente contém o gabarito: quem faz o Arion não pode
// lê-lo, por isso ele só existe com SIM_PASSAGEIRO=agente). A nota vem sempre do código (compararProva).
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join } from "jsr:@std/path@1";
import { faltas, URL_FALSA, usarBanco } from "./stubEspelho.ts";
import { chaveRpc, type Linha } from "./postgrest.ts";
import { pseudonimizar } from "./pseudonimo.ts";
import { cadernoComLicao, cadernoUsavel, lerLicao, licaoNoPedido } from "./replayPuro.ts";
import { esperaResposta, type Gabarito, responderOutraViagem, responderPorRegra } from "./clienteSimulado.ts";
import { casosParaRodar } from "./rodadaPura.ts";
import { aplicarMensagens, FAMILIAS, gerarMutacoes, idDaMutacao, notaDoModoPerguntar, type Modo } from "./mutacoes.ts";
import { chaveDoPedido, idDasInstrucoes, type Modelo, textoDoPedido } from "./pedidoPuro.ts";

const args = parseArgs(Deno.args, { string: ["espelho", "so", "max", "voltas", "rep", "mut"] });
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME")!;
const PASTA = args.espelho ?? join(CASA, ".simulador", "espelho");
const MEMO = join(CASA, ".simulador", "modelo");
await Deno.mkdir(MEMO, { recursive: true });
const pendentes = new Set<string>(); // arquivos .pedido.txt que esperam resposta do agente
// --rep N: repetição N (1..): entra na chave, então cada repetição é uma amostra nova do modelo (a 0 é a de sempre)
const REP = Number(args.rep ?? 0);
const ECO = Deno.env.get("SIM_MODELO") === "eco";
// replay de lição (avaliar.ts --licao): SIM_LICOES_EXTRA=<arquivo {id,kind,title,content}> entra como lição ativa e no caderno simulado;
// SIM_EXIGE_CADERNO=1 (a rodada base do replay) exige o caderno do espelho também, para as duas rodadas serem comparáveis.
const LICAO = Deno.env.get("SIM_LICOES_EXTRA") ? lerLicao(JSON.parse(await Deno.readTextFile(Deno.env.get("SIM_LICOES_EXTRA")!))) : null;
let licaoVista = false; // a lição chegou ao pedido ao modelo no caso atual

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
for (const k of ["OPENAI_API_KEY", "CHATWOOT_API_TOKEN", "CHATWOOT_BOT_TOKEN"]) Deno.env.delete(k);
Deno.env.set("ANTHROPIC_API_KEY", "falsa"); // nunca sai da máquina: o fetch abaixo desvia a chamada

/** Uma volta do modelo pelo Claude do plano, guardada em disco (repetir não gasta de novo). */
async function modelo(corpo: Linha): Promise<Linha> {
  const rapido: Modelo = String(corpo.model).includes("haiku") ? "haiku" : "sonnet";
  if (LICAO && licaoNoPedido({ system: corpo.system, messages: corpo.messages }, LICAO)) licaoVista = true;
  if (ECO) return { content: [{ type: "text", text: "Para qual dia e de onde você sai?" }], model: rapido, usage: {} };
  const pedido = JSON.stringify({ instrucoes: corpo.system, ferramentas: corpo.tools, mensagens: corpo.messages }, (k, v) => (k === "cache_control" ? undefined : v));
  const chave = await chaveDoPedido(rapido, pedido, REP);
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
      // arquivo fixo (igual em toda conversa): só o bloco estável do system, em texto simples, e as ferramentas.
      // O que muda por conversa/turno (cliente, calendário) vai no .pedido.txt.
      const blocos = (Array.isArray(corpo.system) ? corpo.system : [{ text: String(corpo.system) }]) as { text: string }[];
      const fixo = `${blocos[0].text}\n\n=== FERRAMENTAS (JSON) ===\n${JSON.stringify(corpo.tools, (k, v) => (k === "cache_control" ? undefined : v))}\n`;
      const idFixo = await idDasInstrucoes(fixo);
      await Deno.writeTextFile(join(MEMO, `instrucoes-${idFixo}.txt`), fixo);
      const porTurno = blocos.slice(1).map((b) => b.text).join("\n\n");
      await Deno.writeTextFile(
        join(MEMO, `${chave}.pedido.txt`),
        textoDoPedido({ idFixo, modelo: rapido, rep: REP, porTurno, mensagens: JSON.stringify(corpo.messages, (k, v) => (k === "cache_control" ? undefined : v), 1) }),
      );
      pendentes.add(`${chave}.pedido.txt`);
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
const { diaCivil, bairroDaTabela, bairroPorApelido } = await import("../../supabase/functions/_shared/agentePuro.ts");

const tabelas: Record<string, Linha[]> = {};
let rpc: Record<string, unknown> = {};
for await (const f of Deno.readDir(PASTA)) {
  if (!f.name.endsWith(".json")) continue;
  const dados = JSON.parse(await Deno.readTextFile(join(PASTA, f.name)));
  if (f.name === "_rpc.json") rpc = dados;
  else if (f.name.startsWith("_")) continue; // _meta.json
  else tabelas[f.name.slice(0, -5)] = dados;
}
pseudonimizar(tabelas);
const cadernoKey = chaveRpc("rpc_caderno_do_atendente", {});
if (LICAO || Deno.env.get("SIM_EXIGE_CADERNO") === "1") {
  // o stub devolve null calado se o caderno não está no espelho (e o agente vira lista vazia): no replay isso é falha alta
  if (!cadernoUsavel(rpc[cadernoKey])) {
    console.log("CADERNO_INDISPONIVEL: rpc_caderno_do_atendente não está no espelho (rode atualizar-espelho.ts rpcs --caderno, execute_sql e importar). Replay não confiável.");
    Deno.exit(3);
  }
}
if (LICAO) {
  tabelas.bot_learnings = [...(tabelas.bot_learnings ?? []).filter((l) => l.id !== LICAO.id), { id: LICAO.id, kind: LICAO.kind, title: LICAO.title, content: LICAO.content, status: "ativa" }];
}
const idDoCaso = (c: Linha): string => String(c.idRelatorio ?? String(c.id).slice(0, 8));
let casos: Linha[] = casosParaRodar(tabelas.bot_casos ?? [], args.so, args.max); // sem --max roda todos os casos pedidos em --so
// --mut todas|mut_data,mut_picada,...: roda SÓ as variantes determinísticas (mutacoes.ts) dos casos escolhidos, como casos sintéticos
// (id v:<caso8>:<padrao>) sobre conversas copiadas; o desfecho esperado vem do código. Vaga: 15 (ou o `vagas` da mutação lotado).
let vagasDoCaso: number | null = null;
const geradas_do_arquivo: { caso: string; tipo: string; n: number; mensagens: string[] }[] = Deno.env.get("SIM_VARIANTES") ? JSON.parse(await Deno.readTextFile(Deno.env.get("SIM_VARIANTES")!)) : [];
if (args.mut) {
  const familias = args.mut === "todas" ? [...FAMILIAS] : args.mut.split(",");
  const obsPorConversa = new Map<string, Linha[]>();
  for (const o of tabelas.bot_observations ?? []) {
    if (o.author !== "cliente" && o.author !== "equipe") continue;
    const k = String(o.chatwoot_conversation_id);
    (obsPorConversa.get(k) ?? obsPorConversa.set(k, []).get(k)!).push(o);
  }
  const variantes: Linha[] = [];
  let n = 0;
  for (const c of casos) {
    const obs = (obsPorConversa.get(String(c.chatwoot_conversation_id)) ?? []).map((o) => ({ author: String(o.author), content: String(o.content ?? ""), created_at: String(o.created_at), chatwoot_message_id: o.chatwoot_message_id as number | null }))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const base = { id: String(c.id), marcaEm: String(c.marca_em), esperado: (c.esperado ?? []) as never, obs, leitura: [] };
    // paráfrases e áudios gerados por subagente e já conferidos (gerador.ts): SIM_VARIANTES=<aceitas.json>
    const geradas = geradas_do_arquivo.filter((g) => g.caso === String(c.id).slice(0, 8)).flatMap((g) => {
      const o = aplicarMensagens(base, g.mensagens);
      return o ? [{ padrao: `${g.tipo}${g.n}`, familia: g.tipo, obs: o, marcaEm: base.marcaEm, esperado: [], modo: "igual" as Modo, vagas: null, metamorfica: true }] : [];
    });
    for (const m of [...gerarMutacoes(base, familias), ...geradas]) {
      const conv = String(9_000_000_000 + ++n);
      (tabelas.bot_observations ??= []).push(...m.obs.map((f) => ({ chatwoot_conversation_id: conv, author: f.author, content: f.content, created_at: f.created_at, chatwoot_message_id: f.chatwoot_message_id ?? null })));
      variantes.push({
        ...c, id: `${c.id}`, idRelatorio: idDaMutacao(idDoCaso(c), m.padrao), chatwoot_conversation_id: conv, marca_em: m.marcaEm,
        esperado: m.esperado.length ? m.esperado : c.esperado, modoMut: m.modo, esperadoMut: m.esperado.length ? m.esperado : m.modo === "perguntar" ? [] : c.esperado, vagas: m.vagas,
      });
    }
  }
  casos = variantes;
}
// vaga sempre sobra (15) salvo na mutação mut_lotado (`vagas`). Como simular.ts --atendente, Em prova nada é gravado:
// criar/alterar/cancelar só anotam em `acoes`. O costume vem do espelho (a mesma conta, sem o corte "antes de").
usarBanco({
  tabelas: { v_trip_occupancy: [], trips: [], payments: [], ...tabelas },
  rpc,
  rpcFixa: {
    ...(LICAO ? { rpc_caderno_do_atendente: () => cadernoComLicao(rpc[cadernoKey] as never, LICAO) } : {}),
    fn_vagas_para_o_bot: () => ({ capacity: 15, available: vagasDoCaso ?? 15 }),
    fn_endereco_de_costume: (a) => rpc[chaveRpc("rpc_endereco_de_costume", { p_customer_id: a.p_customer_id })] ?? { success: true, ida: null, volta: null, sentido_sugerido: null },
  },
});

const apelidos = (tabelas.bairro_aliases ?? []) as { apelido: string; bairro: string; confirmado?: boolean | null }[];
const bairros = (tabelas.neighborhood_pricing ?? []) as { neighborhood: string }[];
const reservas = new Map((tabelas.reservations ?? []).map((r) => [r.id, r]));
const semAcento = (t: unknown) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
/** O preço da reserva que ficou só vale para o caso se o bairro dela é o do gabarito: o preço segue o bairro (caso 80ad4dc5: o gabarito diz um bairro, a reserva foi cobrada por outro). */
const precoDoGabarito = (e: Linha) => {
  const r = reservas.get(e.reservation_id);
  return r && e.pickup_neighborhood && r.pickup_neighborhood && semAcento(e.pickup_neighborhood) !== semAcento(r.pickup_neighborhood) ? null : r?.unit_price ?? null;
};

const nomes = new Map((tabelas.route_points ?? []).map((p) => [String(p.code), String(p.name)]));
const nomeDoPonto = (c: string) => nomes.get(c) ?? c;
const MAX_VOLTAS = Number(args.voltas ?? 6);

/** Quando a regra não cobre: texto fixo, ou o passageiro-agente (SIM_PASSAGEIRO=agente), com o gabarito como único contexto. */
async function passageiroPorAgente(fala: string, gabarito: Gabarito[]): Promise<string | null> {
  if (Deno.env.get("SIM_PASSAGEIRO") !== "agente") return "Não sei agora, depois eu te falo";
  const pedido = JSON.stringify({
    instrucoes: "Você é o PASSAGEIRO de uma conversa de WhatsApp com o atendente de uma empresa de transporte. Responda à última fala do atendente em UMA mensagem curta, em português informal de cliente, " +
      "usando SÓ o gabarito abaixo (a viagem que você quer). Responda só o que foi perguntado. Se o gabarito não tem a informação, responda que não sabe/não lembra, ou use texto null para não responder. Nunca invente dado. " +
      'Grave {"texto": "..."} (ou {"texto": null}) em <chave>.resposta.json.',
    gabarito: gabarito.map((g) => ({ ...g, ponto: g.route_point_code ? nomeDoPonto(g.route_point_code) : null })),
    fala_do_atendente: fala,
  }, null, 1);
  const chave = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pedido + (REP ? `|rep${REP}` : ""))))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
  const arq = join(MEMO, `passageiro-${chave}`);
  try {
    return (JSON.parse(await Deno.readTextFile(`${arq}.resposta.json`)) as { texto: string | null }).texto;
  } catch {
    await Deno.writeTextFile(`${arq}.pedido.txt`, pedido);
    pendentes.add(`passageiro-${chave}.pedido.txt`);
    throw new Error("PENDENTE");
  }
}

const log = console.log;
const placar: Record<string, number> = {};
const relatorio: Linha[] = [];
async function fechar(codigo = 0) {
  const dir = join(CASA, ".simulador", "relatorios");
  await Deno.mkdir(dir, { recursive: true });
  const arq = join(dir, `atender-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await Deno.writeTextFile(arq, JSON.stringify({ modelo: Deno.env.get("SIM_MODELO") ?? "cli", rep: REP, licao: LICAO?.id ?? null, casosComLicaoNoPedido: relatorio.filter((r) => r.licaoVista).length, placar, casos: relatorio, faltas: [...faltas] }, null, 1));
  log("\n== TODOS OS CASOS ==");
  for (const r of relatorio) log(`${r.caso} ${r.resultado} ${JSON.stringify(r.diferencas ?? r.erro ?? "")}`);
  if (pendentes.size) {
    log("\nCASOS QUE FALTAM (aguardam resposta):", relatorio.filter((r) => r.resultado === "aguardando").map((r) => r.caso).join(", "));
    for (const p of pendentes) log("PENDENTE", join(MEMO, p));
  }
  log("placar:", JSON.stringify(placar), "| leituras que o espelho não tinha:", faltas.size, "| relatório:", arq);
  if (codigo) Deno.exit(codigo);
}
for (const c of casos) {
  console.log = () => {}; // o código do bot escreve eventos no console
  let linha: string;
  const esperadoBruto = ((c.esperado ?? []) as Linha[]);
  const origens: string[] = [];
  licaoVista = false;
  vagasDoCaso = (c.vagas as number | null | undefined) ?? null;
  try {
    const cliente = async (fala: string) => {
      const regra = responderPorRegra(fala, esperadoBruto as Gabarito[], nomeDoPonto);
      if (regra) return { texto: regra, origem: "regra" };
      const agente = await passageiroPorAgente(fala, esperadoBruto as Gabarito[]);
      return agente ? { texto: agente, origem: Deno.env.get("SIM_PASSAGEIRO") === "agente" ? "agente" : "fixo" } : null;
    };
    const r = await simularAtendimento({
      conversationId: c.conversation_id,
      chatwootConversationId: Number(c.chatwoot_conversation_id),
      mensagemId: Number(c.mensagem_id),
      telefone: String(c.telefone),
      marcaEm: String(c.marca_em),
    }, async (fala, voltas, criadas) => {
      // já reservou: o cliente só responde se o caso ainda espera outra viagem (senão o fecho "qual o nome?" gastaria o passageiro à toa)
      const falta = esperadoBruto.some((e) => (e.type ?? "passagem") === "passagem" && !criadas.some((a) => a.tipo === "criar" && a.trip_date === e.trip_date && a.direction === e.direction));
      if ((criadas.length && !falta) || !esperaResposta(fala)) return null;
      if (criadas.length) {
        const o = responderOutraViagem(fala, esperadoBruto as Gabarito[]);
        if (o) return voltas < MAX_VOLTAS ? { texto: o, origem: "regra" } : null;
      }
      const x = await cliente(fala);
      if (x) origens.push(x.origem);
      return voltas < MAX_VOLTAS ? x : null;
    });
    const modo = (c.modoMut as Modo | undefined) ?? "igual";
    const semPonto = (x: Linha) => (modo === "nucleo" ? { ...x, route_point_code: null, pickup_neighborhood: null } : x);
    const esperado = ((c.esperadoMut as Linha[] | undefined) ?? esperadoBruto).map((e) => semPonto({ ...e, unit_price: precoDoGabarito(e) }));
    const cmp = modo === "perguntar"
      ? notaDoModoPerguntar(r.acoes as never, r.ultimaResposta)
      : compararProva(esperado as never, (modo === "nucleo" ? r.acoes.map((a) => (a.tipo === "criar" ? semPonto(a as never) : a)) : r.acoes) as never, {
        ultimaResposta: r.ultimaResposta,
        pendenteOk: c.pendente_ok === true,
        mudouDepois: c.mudou_depois != null && c.verificado !== true,
        diaDaMarca: diaCivil(new Date(c.marca_em)),
        textoDoCliente: r.turnos.flatMap((t) => t.cliente).join("\n"),
        bairroNaTabela: (b: string) => bairroDaTabela(b, bairros)?.neighborhood ?? bairroPorApelido(b, apelidos),
      });
    placar[cmp.resultado] = (placar[cmp.resultado] ?? 0) + 1;
    const sint = r.turnos.filter((t) => t.sintetico);
    const porOrigem = (o: string) => sint.filter((t) => t.origem === o).length;
    linha = `${idDoCaso(c)} ${cmp.resultado} turnos=${r.turnos.length} sinteticos=${sint.length}(sim:${sint.filter((t) => !t.origem).length} regra:${porOrigem("regra")} agente:${porOrigem("agente")} fixo:${porOrigem("fixo")}) ${JSON.stringify(cmp.diferencas)}`;
    relatorio.push({ caso: idDoCaso(c), resultado: cmp.resultado, diferencas: cmp.diferencas, turnos: r.turnos, acoes: r.acoes, licaoVista });
  } catch (e) {
    const pendente = (e as Error).message === "PENDENTE";
    // "aguardando" = caso que espera a resposta do agente; "pendente" fica só para o resultado real da prova (pendência da equipe)
    const rot = pendente ? "aguardando" : "falha";
    placar[rot] = (placar[rot] ?? 0) + 1;
    linha = `${idDoCaso(c)} ${rot} ${(e as Error).message.slice(0, 200)}`;
    relatorio.push({ caso: idDoCaso(c), resultado: rot, erro: (e as Error).message.slice(0, 200), licaoVista });
  }
  console.log = log;
  log(linha);
}
await fechar(pendentes.size ? 2 : 0);
