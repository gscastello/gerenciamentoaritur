// scripts/simulador/stubEspelho.ts
//
// Banco simulado que SERVE o espelho (dados reais, pseudonimizados, numa pasta fora do repositório) para a cadeia
// async de verdade (simularAgendado → lerEGravar). Mesma interface de supabase/functions/_e2e/stubBanco.ts
// (Banco, URL_FALSA, usarBanco), com o filtro do PostgREST completo, RPC por argumentos e registro do que faltou.
// Rede bloqueada: qualquer endereço fora do banco falso quebra (IA paga, Chatwoot, Supabase de verdade).
// Nada é gravado: escrita devolve vazio e fica anotada.
import { chaveRpc, filtrarLinhas, type Linha } from "./postgrest.ts";
import type { PedidoExtraido } from "../../supabase/functions/_shared/rascunhoPuro.ts";

export type Banco = {
  tabelas: Record<string, Linha[]>;
  /** resposta de RPC por chave `nome|{args}` (chaveRpc) */
  rpc: Record<string, unknown>;
  /** RPC trocada pela variante (rua repetida…), antes do espelho */
  rpcFixa?: Record<string, (args: Linha) => unknown>;
};

export const URL_FALSA = "http://banco.falso";

let banco: Banco = { tabelas: {}, rpc: {} };
let leituraFixa: PedidoExtraido[] | null = null;
let forcar = false;
/** Por onde veio a leitura da IA na última rodada: "memo" (a guardada, mesma chave) | "fixa" | null (nenhuma) */
export let fonteDaLeitura: "memo" | "fixa" | null = null;
export let leituraServida: PedidoExtraido[] | null = null;
export const faltas = new Set<string>();
export const escritas: string[] = [];

export function usarBanco(b: Banco) {
  banco = b;
}
/**
 * Leitura usada quando a guardada (pela chave) não existe; null = sem leitura → "precisa de leitor".
 * `forcada`: vale mesmo com a guardada (a variante troca a leitura da mesma conversa).
 */
export function usarLeitura(l: PedidoExtraido[] | null, forcada = false) {
  leituraFixa = l;
  forcar = forcada && l !== null;
  fonteDaLeitura = null;
  leituraServida = null;
}

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const req = new Request(entrada, init);
  const url = new URL(req.url);
  if (url.origin !== URL_FALSA) throw new Error(`rede bloqueada no simulador: ${url.origin}`);
  const rpc = url.pathname.match(/\/rest\/v1\/rpc\/(\w+)/);
  if (rpc) {
    const nome = rpc[1];
    const args = req.method === "GET" ? Object.fromEntries(url.searchParams) : await req.json().catch(() => ({}));
    const fixa = banco.rpcFixa?.[nome];
    if (fixa) return json(fixa(args));
    const chave = chaveRpc(nome, args);
    if (chave in banco.rpc) return json(banco.rpc[chave]);
    faltas.add(`rpc ${chave}`);
    return json(null);
  }
  const tabela = url.pathname.match(/\/rest\/v1\/(\w+)/)?.[1];
  if (!tabela) return json({ message: "rota desconhecida" }, 404);
  if (req.method !== "GET" && req.method !== "HEAD") {
    escritas.push(`${req.method} ${tabela}`);
    return json([], 201);
  }
  let linhas: Linha[];
  if (tabela === "bot_leituras_memo" && (url.searchParams.get("select") ?? "").includes("divergente")) {
    // a leitura do Agendado: a guardada pela mesma chave (fiel) ou a fixa do simulador
    linhas = forcar ? [] : filtrarLinhas(banco.tabelas.bot_leituras_memo ?? [], url.searchParams);
    if (linhas.length) fonteDaLeitura = "memo";
    else if (!forcar) faltas.add(`memo ${url.searchParams.get("chave")?.replace(/^eq\./, "")}`);
    if (!linhas.length && leituraFixa) {
      linhas = [{ pedidos: structuredClone(leituraFixa), divergente: false }];
      fonteDaLeitura = "fixa";
    }
    if (linhas.length) leituraServida = structuredClone(linhas[0].pedidos);
  } else {
    if (!(tabela in banco.tabelas)) faltas.add(`tabela ${tabela}`);
    linhas = filtrarLinhas(banco.tabelas[tabela] ?? [], url.searchParams);
  }
  if ((req.headers.get("accept") ?? "").includes("vnd.pgrst.object")) {
    return linhas.length === 1 ? json(linhas[0]) : json({ code: "PGRST116", message: `${linhas.length} linhas` }, 406);
  }
  return json(linhas);
}) as typeof fetch;
