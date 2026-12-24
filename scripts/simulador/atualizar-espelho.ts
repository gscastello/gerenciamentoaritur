// scripts/simulador/atualizar-espelho.ts
//
// Atualiza o espelho (~/.simulador/espelho, fora do repositório) SEM chave e SEM o dono rodar nada: quem executa é o
// AGENTE, pelo MCP do Supabase (execute_sql, projeto szwnsacgpsvioswrelqo), só com SELECT. Este script gera os SELECTs
// em páginas pequenas (só o que mudou desde a última cópia) e importa a saída salva do MCP. Ver README.
//
//   deno run -A scripts/simulador/atualizar-espelho.ts plano            -> escreve ~/.simulador/sql/*.sql
//   (agente: para cada .sql, execute_sql; a saída grande o harness salva em arquivo)
//   deno run -A scripts/simulador/atualizar-espelho.ts importar <saida-do-mcp>   -> mescla e diz o PRÓXIMO .sql
//   deno run -A scripts/simulador/atualizar-espelho.ts rpcs [relatorio.json]     -> SQL das RPCs que o simulador pediu
import { join } from "jsr:@std/path@1";
import { chaveRpc, type Linha } from "./postgrest.ts";

export type Spec = {
  tabela: string;
  /** nome do passo quando a mesma tabela tem dois (padrão: a tabela) */
  id?: string;
  /** o cursor vale para ANTES de `desde` (histórico dos casos novos) */
  antes?: boolean;
  /** SELECT da linha, sobre o alias `t` */
  colunas: string;
  from: string;
  /** filtro fixo (escopo) */
  onde?: string;
  /** coluna de data do incremental; sem ela a tabela vem inteira */
  cursor?: string;
  ordem: string;
  porPagina: number;
  chave: (l: Linha) => string;
  /** vem inteira numa página e substitui o arquivo */
  inteira?: boolean;
};

const idDe = (l: Linha) => String(l.id);
// só as conversas dos casos: o simulador não lê as outras
const DOS_CASOS = "t.chatwoot_conversation_id in (select chatwoot_conversation_id from bot_casos where ativo)";

export const SPECS: Spec[] = [
  { tabela: "bot_casos", colunas: "t.id,t.ativo,t.chatwoot_conversation_id,t.conversation_id,t.esperado,t.marca_em,t.mensagem_id,t.mudou_depois,t.pendente_ok,t.telefone,t.verificado,t.criado_em", from: "bot_casos t", ordem: "t.id", porPagina: 300, chave: idDe },
  { tabela: "bot_observations", colunas: "t.id,t.chatwoot_conversation_id,t.author,t.content,t.created_at,t.chatwoot_message_id", from: "bot_observations t", onde: `t.author in ('cliente','equipe') and ${DOS_CASOS}`, cursor: "t.created_at", ordem: "t.created_at,t.id", porPagina: 1000, chave: (l) => `${l.chatwoot_conversation_id}|${l.chatwoot_message_id ?? l.id ?? l.created_at}|${l.author}` },
  // as mensagens ANTIGAS das conversas dos casos que chegaram depois da última cópia (o incremental só traz o recente)
  { tabela: "bot_observations", id: "bot_observations_antigas", antes: true, colunas: "t.id,t.chatwoot_conversation_id,t.author,t.content,t.created_at,t.chatwoot_message_id", from: "bot_observations t", onde: "t.author in ('cliente','equipe') and t.chatwoot_conversation_id in (select chatwoot_conversation_id from bot_casos where ativo and criado_em >= {desde}::timestamptz)", cursor: "t.created_at", ordem: "t.created_at,t.id", porPagina: 1000, chave: (l) => `${l.chatwoot_conversation_id}|${l.chatwoot_message_id ?? l.id ?? l.created_at}|${l.author}` },
  { tabela: "reservations", colunas: "t.id,t.type,t.status,t.customer_id,t.quantity,t.unit_price,t.pickup_neighborhood,t.pickup_detail,t.dropoff_location,t.dropoff_area,t.cancelled_at,t.deleted_at,t.created_at,t.updated_at,(select to_json(x) from (select trip_date,direction from trips where id=t.trip_id) x) trips,(select to_json(x) from (select code from route_points where id=t.route_point_id) x) route_points", from: "reservations t", cursor: "t.updated_at", ordem: "t.updated_at,t.id", porPagina: 500, chave: idDe },
  { tabela: "customers", colunas: "t.id,t.name,t.phone,t.phone_secondary,t.bot_instructions,t.created_at,t.updated_at,t.deleted_at", from: "customers t", cursor: "t.updated_at", ordem: "t.updated_at,t.id", porPagina: 500, chave: idDe },
  { tabela: "whatsapp_conversations", colunas: "t.id,t.phone,t.customer_id,t.state,t.chatwoot_conversation_id,t.created_at,t.updated_at", from: "whatsapp_conversations t", onde: DOS_CASOS, cursor: "t.updated_at", ordem: "t.updated_at,t.id", porPagina: 500, chave: idDe },
  { tabela: "bot_avaliacoes", colunas: "t.caso_id,t.rodada,t.resultado,t.lido,t.criado_em", from: "bot_avaliacoes t", onde: "t.resultado<>'erro'", cursor: "t.criado_em", ordem: "t.criado_em,t.id", porPagina: 150, chave: (l) => `${l.caso_id}|${l.rodada}` },
  { tabela: "bot_leituras_memo", colunas: "t.chave,t.pedidos,t.divergente,t.criado_em", from: "bot_leituras_memo t", cursor: "t.criado_em", ordem: "t.criado_em,t.chave", porPagina: 300, chave: (l) => String(l.chave) },
  // pequenas: vêm inteiras, numa página só, e substituem o arquivo
  { tabela: "bot_learnings", colunas: "t.*", from: "bot_learnings t", onde: "t.status = 'ativa'", ordem: "t.id", porPagina: 2000, chave: idDe, inteira: true },
  ...["route_points", "neighborhood_pricing", "dropoff_areas", "boarding_spot_prices", "bairro_aliases", "route_fares", "bot_knowledge", "bot_customer_notes"].map((tabela) => (
    { tabela, colunas: "t.*", from: `${tabela} t`, ordem: "t.id", porPagina: 2000, chave: idDe, inteira: true }
  )),
];

export type Meta = { copiadoEm?: string; tabelas: Record<string, { desde: string; linhas: number }>; pendente: Record<string, { agora: string; desde: string | null }> };

/** O SELECT de UMA página (só leitura). O resultado vem com `pad` para o harness salvar a saída em arquivo. */
export function sqlDaPagina(s: Spec, desde: string | null, offset: number): string {
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const d = desde ? q(desde) : "null";
  const onde = [s.onde?.replace("{desde}", d), desde && s.cursor ? `${s.cursor} ${s.antes ? "<" : ">="} ${d}::timestamptz` : null].filter(Boolean).join(" and ") || "true";
  const base = `${s.from} where ${onde}`;
  return `select json_build_object('${s.tabela}', (select coalesce(json_agg(r),'[]'::json) from (select ${s.colunas} from ${base} order by ${s.ordem} limit ${s.porPagina} offset ${offset}) r), ` +
    `'_pagina', json_build_object('tabela','${s.tabela}','spec','${s.id ?? s.tabela}','offset',${offset},'limite',${s.porPagina},'total',(select count(*) from ${base}),'agora',now()))::text j, repeat('.',120000) pad;`;
}

/** Junta as linhas novas às antigas pela chave (a nova vence), mantendo a ordem de chegada. */
export function mesclar(antigas: Linha[], novas: Linha[], chave: (l: Linha) => string): Linha[] {
  const m = new Map(antigas.map((l) => [chave(l), l]));
  for (const l of novas) m.set(chave(l), l);
  return [...m.values()];
}

/** Lê a saída salva do execute_sql (lista [{text}], {result} ou o JSON puro) e devolve o objeto do `j`. */
export function extrairJson(bruto: string): Record<string, unknown> {
  let v: unknown = JSON.parse(bruto);
  if (Array.isArray(v) && v[0]?.text) v = JSON.parse(v[0].text);
  const txt = (v as { result?: string }).result;
  if (typeof txt === "string") {
    const corpo = txt.match(/<untrusted-data-[\w-]+>\n([\s\S]*)\n<\/untrusted-data/)?.[1];
    if (!corpo) throw new Error("saída do MCP sem bloco de dados");
    const linhas = JSON.parse(corpo) as Linha[];
    const j = linhas[0]?.j ?? Object.values(linhas[0] ?? {})[0];
    return typeof j === "string" ? JSON.parse(j) : (j as Record<string, unknown>);
  }
  return v as Record<string, unknown>;
}

/** SELECT das RPCs que o simulador pediu e o espelho não tinha (campo `faltas` do relatório), em lotes. */
export function sqlDasRpcs(faltas: string[], tam = 150, forcarCaderno = false): string[] {
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const itens: string[] = [];
  const texto: Record<string, Set<string>> = { fn_lugares_no_texto: new Set(), fn_bairro_pelo_endereco: new Set() };
  const clientes = new Set<string>();
  let caderno = forcarCaderno; // o replay de lição exige o caderno mesmo sem "falta" no relatório
  const vagas = new Set<string>();
  for (const f of faltas.filter((x) => x.startsWith("rpc "))) {
    const k = f.slice(4);
    const nome = k.slice(0, k.indexOf("|"));
    const a = JSON.parse(k.slice(k.indexOf("|") + 1));
    if (nome in texto) texto[nome].add(a.p_texto);
    else if (nome === "rpc_caderno_do_atendente") caderno = true;
    else if (nome === "rpc_endereco_de_costume") clientes.add(a.p_customer_id);
    else if (nome === "fn_vagas_para_o_bot") vagas.add(`${a.p_direction}|${a.p_trip_date}`);
  }
  for (const [nome, ts] of Object.entries(texto)) {
    for (const t of ts) itens.push(`select json_build_object('nome','${nome}','args',json_build_object('p_texto',${q(t)}::text),'resp',coalesce((select json_agg(x) from public.${nome}(${q(t)}::text) x),'[]'::json))`);
  }
  for (const c of clientes) itens.push(`select json_build_object('nome','rpc_endereco_de_costume','args',json_build_object('p_customer_id',${q(c)}::text),'resp',public.fn_endereco_de_costume(${q(c)}::uuid,null))`);
  // sem argumentos; no MCP roda como postgres, que a função aceita (session_user)
  if (caderno) itens.push(`select json_build_object('nome','rpc_caderno_do_atendente','args','{}'::json,'resp',public.rpc_caderno_do_atendente())`);
  for (const v of vagas) {
    const [d, t] = v.split("|");
    itens.push(`select json_build_object('nome','fn_vagas_para_o_bot','args',json_build_object('p_direction',${q(d)}::text,'p_trip_date',${q(t)}::text),'resp',public.fn_vagas_para_o_bot(${q(t)}::date,${q(d)}::trip_direction))`);
  }
  const lotes: string[] = [];
  for (let i = 0; i < itens.length; i += tam) {
    lotes.push(`select json_build_object('_rpc_itens',(select json_agg(r.j) from (${itens.slice(i, i + tam).join(" union all ")}) r(j)))::text j, repeat('.',120000) pad;`);
  }
  return lotes;
}

// lazy: o módulo é importado pelos testes (sem permissão de env)
const CASA = () => Deno.env.get("USERPROFILE") ?? Deno.env.get("HOME") ?? ".";
const BASE = () => join(CASA(), ".simulador");
const ESPELHO = () => join(BASE(), "espelho");
const SQLS = () => join(BASE(), "sql");
const lerJson = async <T>(a: string, vazio: T): Promise<T> => await Deno.readTextFile(a).then(JSON.parse, () => vazio);
const meta = async () => await lerJson<Meta>(join(ESPELHO(), "_meta.json"), { tabelas: {}, pendente: {} });

async function desdeDe(s: Spec, m: Meta): Promise<string | null> {
  if (!s.cursor) return null;
  if (m.tabelas[s.id ?? s.tabela]) return m.tabelas[s.id ?? s.tabela].desde;
  // --desde=ISO: primeira vez desta tabela (ex.: a data da cópia antiga)
  const forcado = Deno.args.find((a) => a.startsWith("--desde="))?.slice(8);
  if (forcado) return forcado;
  // primeira vez: o arquivo antigo não guarda updated_at; recua um dia da data do arquivo
  const st = await Deno.stat(join(ESPELHO(), `${s.tabela}.json`)).catch(() => null);
  return st?.mtime ? new Date(st.mtime.getTime() - 86_400_000).toISOString() : null;
}

async function escreverSql(s: Spec, desde: string | null, offset: number): Promise<string> {
  await Deno.mkdir(SQLS(), { recursive: true });
  const arq = join(SQLS(), `${s.id ?? s.tabela}-${offset}.sql`);
  await Deno.writeTextFile(arq, sqlDaPagina(s, desde, offset));
  return arq;
}

if (import.meta.main) {
  const [cmd, arg] = Deno.args;
  await Deno.mkdir(ESPELHO(), { recursive: true });
  if (cmd === "plano") {
    const m = await meta();
    // --tudo tabela,tabela: baixa a tabela inteira (ex.: coluna nova que as linhas antigas não têm)
    const tudo = (Deno.args.find((a) => a.startsWith("--tudo="))?.slice(7) ?? "").split(",");
    m.pendente = {};
    for (const s of SPECS) {
      const desde = tudo.includes(s.tabela) ? null : await desdeDe(s, m);
      m.pendente[s.id ?? s.tabela] = { agora: "", desde };
      console.log(await escreverSql(s, desde, 0));
    }
    await Deno.writeTextFile(join(ESPELHO(), "_meta.json"), JSON.stringify(m, null, 1));
    console.log("\nexecute_sql em cada arquivo (projeto szwnsacgpsvioswrelqo), salve a saída e rode: importar <saida>. O importar diz o PRÓXIMO .sql da tabela.");
  } else if (cmd === "importar" && arg) {
    const obj = extrairJson(await Deno.readTextFile(arg));
    const m = await meta();
    if (Array.isArray(obj._rpc_itens)) {
      const rpc = await lerJson<Record<string, unknown>>(join(ESPELHO(), "_rpc.json"), {});
      for (const i of obj._rpc_itens as { nome: string; args: Linha; resp: unknown }[]) rpc[chaveRpc(i.nome, i.args)] = i.resp;
      await Deno.writeTextFile(join(ESPELHO(), "_rpc.json"), JSON.stringify(rpc));
      console.log(`_rpc: ${Object.keys(rpc).length} respostas`);
    } else {
      const p = obj._pagina as { tabela: string; spec: string; offset: number; limite: number; total: number; agora: string };
      const s = SPECS.find((x) => (x.id ?? x.tabela) === p.spec)!;
      const novas = (obj[p.tabela] ?? []) as Linha[];
      const arq = join(ESPELHO(), `${p.tabela}.json`);
      // antes de gravar: o fallback de desdeDe usa a data do arquivo
      const desdeInicial = m.pendente[p.spec] ? m.pendente[p.spec].desde : await desdeDe(s, m);
      const antigas = await lerJson<Linha[]>(arq, []);
      const inteira = s.inteira;
      // tabela pequena e inteira substitui; sem ela, a página 1 de uma tabela já vista só soma
      const final = inteira ? novas : mesclar(antigas, novas, s.chave);
      await Deno.writeTextFile(arq, JSON.stringify(final));
      if (p.offset === 0) m.pendente[p.spec] = { agora: p.agora, desde: desdeInicial };
      console.log(`${p.tabela}: +${novas.length} (${antigas.length} -> ${final.length}) página ${p.offset / p.limite + 1}/${Math.max(1, Math.ceil(p.total / p.limite))}`);
      if (p.offset + p.limite < p.total) {
        console.log("PRÓXIMO:", await escreverSql(s, m.pendente[p.spec].desde, p.offset + p.limite));
      } else {
        m.tabelas[p.spec] = { desde: new Date(Date.parse(m.pendente[p.spec]?.agora ?? p.agora) - 5 * 60_000).toISOString(), linhas: final.length };
        delete m.pendente[p.spec];
        m.copiadoEm = new Date().toISOString();
        console.log(`${p.tabela}: completa`);
      }
    }
    await Deno.writeTextFile(join(ESPELHO(), "_meta.json"), JSON.stringify(m, null, 1));
  } else if (cmd === "rpcs") {
    let rel = arg?.startsWith("--") ? undefined : arg;
    if (!rel) {
      const dir = join(BASE(), "relatorios");
      const nomes: { a: string; t: number }[] = [];
      for await (const f of Deno.readDir(dir)) if (f.name.endsWith(".json")) nomes.push({ a: join(dir, f.name), t: (await Deno.stat(join(dir, f.name))).mtime?.getTime() ?? 0 });
      rel = nomes.sort((x, y) => x.t - y.t).at(-1)!.a; // o mais recente (atender-* ou simulador-*)
    }
    const lotes = sqlDasRpcs((await lerJson<{ faltas?: string[] }>(rel, {})).faltas ?? [], 150, Deno.args.includes("--caderno"));
    await Deno.mkdir(SQLS(), { recursive: true });
    for (const [i, sql] of lotes.entries()) {
      const a = join(SQLS(), `rpc-${i}.sql`);
      await Deno.writeTextFile(a, sql);
      console.log(a);
    }
    console.log(lotes.length ? "execute_sql em cada um e importar <saida>." : "nada faltando em RPC.");
  } else {
    console.log("uso: plano | importar <saida-do-mcp> | rpcs [relatorio.json]");
  }
}
