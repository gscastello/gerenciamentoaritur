// scripts/simulador/exportar.ts
//
// Espelho SOMENTE LEITURA do banco para o simulador: baixa, em páginas de 1.000 com ordem estável (o Supabase corta
// em 1.000 sem avisar), o que o atendente consulta e grava JSON numa pasta LOCAL FORA do repositório
// (padrão ~/.simulador/espelho). Os dados do cliente nunca vão para o GitHub.
//
// Somente leitura por construção: todo pedido é GET (o PostgREST roda GET numa transação só de leitura), exceto
// POST nas RPCs da lista LIDA_SO, conferidas no corpo (sem insert/update/delete).
//
// Uso (a chave fica só no ambiente do terminal; nunca em arquivo, chat, issue ou PR):
//   SIMULADOR_SUPABASE_URL=… SIMULADOR_SUPABASE_KEY=… deno run --allow-env --allow-net --allow-read --allow-write \
//     scripts/simulador/exportar.ts [--pasta DIR] [--rpcs relatorio.json]
import { parseArgs } from "jsr:@std/cli@1/parse-args";
import { join, resolve } from "jsr:@std/path@1";
import { chaveRpc } from "./postgrest.ts";

const args = parseArgs(Deno.args, { string: ["pasta", "rpcs"] });
const URL_BASE = Deno.env.get("SIMULADOR_SUPABASE_URL");
const CHAVE = Deno.env.get("SIMULADOR_SUPABASE_KEY");
if (!URL_BASE || !CHAVE) throw new Error("defina SIMULADOR_SUPABASE_URL e SIMULADOR_SUPABASE_KEY no terminal");
const CASA = Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
const PASTA = resolve(args.pasta ?? join(CASA, ".simulador", "espelho"));

// a pasta não pode ficar dentro de um repositório git (dados de cliente)
for (let d = PASTA; ; d = resolve(d, "..")) {
  if (await Deno.stat(join(d, ".git")).then(() => true, () => false)) throw new Error(`pasta dentro de um repositório: ${d}`);
  if (resolve(d, "..") === d) break;
}

/** RPCs voláteis só no nome: o corpo só lê (conferido em 10/12). */
const LIDA_SO = new Set(["rpc_endereco_de_costume", "fn_endereco_de_costume"]);
/** RPCs STABLE/IMMUTABLE: vão por GET. */
const ESTAVEIS = new Set(["fn_bairro_pelo_endereco", "fn_lugares_no_texto", "fn_vagas_para_o_bot", "fn_variantes_telefone", "fn_cliente_por_telefone"]);

async function pedir(caminho: string, init: RequestInit = {}) {
  const metodo = init.method ?? "GET";
  const rpc = caminho.match(/^rpc\/(\w+)/)?.[1];
  if (metodo !== "GET" && !(metodo === "POST" && rpc && LIDA_SO.has(rpc))) throw new Error(`bloqueado: ${metodo} ${caminho}`);
  const r = await fetch(`${URL_BASE}/rest/v1/${caminho}`, {
    ...init,
    headers: { apikey: CHAVE!, authorization: `Bearer ${CHAVE}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`${metodo} ${caminho.slice(0, 80)}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return await r.json();
}

/** Todas as páginas, com ordem estável (a chave primária). */
async function tudo(tabela: string, ordem: string, select = "*", filtro = "") {
  const linhas: unknown[] = [];
  for (let offset = 0; ; offset += 1000) {
    const pagina = await pedir(`${tabela}?select=${encodeURIComponent(select)}&order=${ordem}&limit=1000&offset=${offset}${filtro}`);
    linhas.push(...pagina);
    if (pagina.length < 1000) return linhas;
  }
}

const TABELAS: [string, string, string?, string?][] = [
  ["route_points", "id.asc"],
  ["neighborhood_pricing", "neighborhood.asc"],
  ["dropoff_areas", "id.asc"],
  ["boarding_spot_prices", "local.asc"],
  ["bairro_aliases", "apelido.asc"],
  ["settings", "key.asc"],
  ["route_fares", "id.asc"],
  ["bot_knowledge", "id.asc"],
  ["bot_customer_notes", "id.asc"],
  ["cidade_lugares", "id.asc"],
  ["users", "id.asc", "id,name"],
  ["bot_casos", "id.asc"],
  ["bot_leituras_memo", "chave.asc"], // ~1,3 MB; a 2ª passada (--rpcs) completa o que faltar
  ["customers", "id.asc"],
  ["trips", "id.asc"],
  ["reservations", "id.asc", "*,trips(trip_date,direction),route_points(code)"],
  ["support_tickets", "id.asc", "id,status,meta,created_at"],
  ["bot_observations", "id.asc", "id,chatwoot_conversation_id,author,content,created_at,chatwoot_message_id"],
];

await Deno.mkdir(PASTA, { recursive: true });
if (!args.rpcs) {
  for (const [tabela, ordem, select] of TABELAS) {
    const linhas = await tudo(tabela, ordem, select);
    await Deno.writeTextFile(join(PASTA, `${tabela}.json`), JSON.stringify(linhas));
    console.log(`${tabela}: ${linhas.length}`);
  }
  // o que a produção planejou em cada avaliação (o simulador compara com a última de cada caso)
  const aval = await tudo("bot_avaliacoes", "id.asc", "caso_id,rodada,resultado,lido,criado_em", "&resultado=neq.erro");
  await Deno.writeTextFile(join(PASTA, "bot_avaliacoes.json"), JSON.stringify(aval));
  console.log(`bot_avaliacoes: ${aval.length}`);
} else {
  // 2ª passada: as RPCs que o simulador pediu e o espelho não tinha (campo "faltas" do relatório)
  const faltas: string[] = JSON.parse(await Deno.readTextFile(args.rpcs)).faltas ?? [];
  const arquivo = join(PASTA, "_rpc.json");
  const cache: Record<string, unknown> = await Deno.readTextFile(arquivo).then(JSON.parse, () => ({}));
  for (const f of faltas.filter((x) => x.startsWith("rpc "))) {
    const k = f.slice(4);
    const nome = k.slice(0, k.indexOf("|"));
    const a = JSON.parse(k.slice(k.indexOf("|") + 1));
    if (ESTAVEIS.has(nome)) cache[chaveRpc(nome, a)] = await pedir(`rpc/${nome}?${new URLSearchParams(a)}`);
    else if (LIDA_SO.has(nome)) cache[chaveRpc(nome, a)] = await pedir(`rpc/${nome}`, { method: "POST", body: JSON.stringify(a) });
    else console.log(`pulei (não é só leitura conferida): ${nome}`);
  }
  // as leituras guardadas que o simulador procurou pela chave (o memo inteiro é grande)
  const chaves = faltas.filter((x) => x.startsWith("memo ")).map((x) => x.slice(5));
  const memoArq = join(PASTA, "bot_leituras_memo.json");
  const memo: { chave: string }[] = await Deno.readTextFile(memoArq).then(JSON.parse, () => []);
  for (let i = 0; i < chaves.length; i += 100) {
    memo.push(...await pedir(`bot_leituras_memo?select=chave,pedidos,divergente&chave=in.(${chaves.slice(i, i + 100).join(",")})`));
  }
  await Deno.writeTextFile(memoArq, JSON.stringify([...new Map(memo.map((m) => [m.chave, m])).values()]));
  await Deno.writeTextFile(arquivo, JSON.stringify(cache));
  console.log(`_rpc.json: ${Object.keys(cache).length} respostas`);
}
