// supabase/functions/_e2e/stubBanco.ts
//
// Banco e Chatwoot simulados para rodar a cadeia async do Agendado (simularAgendado → lerEGravar) ponta a ponta,
// sem rede e sem IA: a leitura vem de `bot_leituras_memo` (a "leitura guardada" do caso). Só dados inventados.
// Fora do `deno test supabase/functions/_shared` porque precisa de --allow-env (o cliente lê os secrets na carga).

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
export type Banco = { tabelas: Record<string, Linha[]>; rpc: Record<string, unknown> };

export const URL_FALSA = "http://banco.falso";

let banco: Banco = { tabelas: {}, rpc: {} };
export function usarBanco(b: Banco) {
  banco = b;
}

/** Filtro `col=eq.valor` de coluna simples; o resto (embutidos, or, gte…) é ignorado: o banco do teste é pequeno. */
function filtrar(linhas: Linha[], params: URLSearchParams): Linha[] {
  let r = linhas;
  for (const [k, v] of params) {
    if (k.includes(".") || !v.startsWith("eq.")) continue;
    r = r.filter((l) => !(k in l) || String(l[k]) === v.slice(3));
  }
  const desc = params.get("order")?.match(/^(\w+)\.desc/)?.[1];
  if (desc) r = [...r].sort((a, b) => String(b[desc]).localeCompare(String(a[desc])));
  const limite = Number(params.get("limit"));
  return limite > 0 ? r.slice(0, limite) : r;
}

globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const req = new Request(entrada, init);
  const url = new URL(req.url);
  if (url.origin !== URL_FALSA) throw new Error(`rede bloqueada no teste: ${url.origin}`);
  const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
  const rpc = url.pathname.match(/\/rest\/v1\/rpc\/(\w+)/);
  if (rpc) {
    const r = banco.rpc[rpc[1]];
    // função = resposta que depende do que foi mandado (e o teste anota a chamada)
    return json(typeof r === "function" ? r(await req.json()) : r ?? null);
  }
  const tabela = url.pathname.match(/\/rest\/v1\/(\w+)/)?.[1];
  if (!tabela) return json({ message: "rota desconhecida" }, 404);
  if (req.method !== "GET" && req.method !== "HEAD") return json([], 201); // simulação não grava
  const linhas = filtrar(banco.tabelas[tabela] ?? [], url.searchParams);
  if ((req.headers.get("accept") ?? "").includes("vnd.pgrst.object")) {
    return linhas.length ? json(linhas[0]) : json({ code: "PGRST116", message: "0 linhas" }, 406);
  }
  return json(linhas);
}) as typeof fetch;
