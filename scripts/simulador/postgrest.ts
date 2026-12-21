// scripts/simulador/postgrest.ts
//
// O pedaço do PostgREST que o atendente usa, aplicado a linhas em memória (o espelho): filtros eq/neq/gt/gte/lt/lte/
// in/is/like/ilike, `or=(...)`, coluna de embutido (`trips.trip_date`), campo de JSON (`meta->>x`), ordem e limite.
// Puro: sem rede, sem Deno.env.

// deno-lint-ignore no-explicit-any
export type Linha = Record<string, any>;

const RESERVADOS = new Set(["select", "order", "limit", "offset", "or", "and", "on_conflict", "columns"]);

/** Valor da coluna na linha: `trips.trip_date` lê do embutido, `meta->>x` do JSON. */
export function valorDe(l: Linha, coluna: string): unknown {
  const [base, json] = coluna.split(/->>?/);
  let v: unknown = l;
  for (const parte of base.split(".")) v = v == null ? undefined : (v as Linha)[parte];
  if (json !== undefined) {
    const o = typeof v === "string" ? (() => { try { return JSON.parse(v as string); } catch { return null; } })() : v;
    v = o == null ? undefined : (o as Linha)[json];
    if (v != null && typeof v !== "string") v = String(v);
  }
  return v;
}

const ehData = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s);

/** Compara como o Postgres compararia: data com data, hora com hora (fusos diferentes), número com número. */
export function comparar(a: unknown, b: string): number {
  if (typeof a === "number") return a - Number(b);
  if (ehData(a) && ehData(b) && !(String(a).length === 10 && b.length === 10)) return Date.parse(String(a)) - Date.parse(b);
  const s = String(a);
  return s < b ? -1 : s > b ? 1 : 0;
}

/** Separa por vírgula fora de parênteses e aspas. */
export function partesNoTopo(s: string): string[] {
  const r: string[] = [];
  let nivel = 0, aspas = false, atual = "";
  for (const c of s) {
    if (c === '"') aspas = !aspas;
    if (!aspas && c === "(") nivel++;
    if (!aspas && c === ")") nivel--;
    if (c === "," && nivel === 0 && !aspas) {
      r.push(atual);
      atual = "";
    } else atual += c;
  }
  if (atual) r.push(atual);
  return r;
}

const semAspas = (s: string) => s.replace(/^"(.*)"$/, "$1");

/** `op.valor` contra um valor da linha. Operador desconhecido não filtra (conta como verdadeiro). */
export function satisfaz(v: unknown, expr: string): boolean {
  const neg = expr.startsWith("not.");
  const e = neg ? expr.slice(4) : expr;
  const ponto = e.indexOf(".");
  const op = e.slice(0, ponto);
  const alvo = e.slice(ponto + 1);
  let ok: boolean;
  switch (op) {
    case "eq": ok = v != null && String(v) === alvo; break;
    case "neq": ok = v != null && String(v) !== alvo; break;
    case "gt": ok = v != null && comparar(v, alvo) > 0; break;
    case "gte": ok = v != null && comparar(v, alvo) >= 0; break;
    case "lt": ok = v != null && comparar(v, alvo) < 0; break;
    case "lte": ok = v != null && comparar(v, alvo) <= 0; break;
    case "is": ok = alvo === "null" ? v == null : alvo === "true" ? v === true : alvo === "false" ? v === false : true; break;
    case "in": ok = v != null && partesNoTopo(alvo.replace(/^\((.*)\)$/, "$1")).map(semAspas).includes(String(v)); break;
    case "like":
    case "ilike": {
      const re = new RegExp(`^${alvo.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, ".*")}$`, op === "ilike" ? "i" : "");
      ok = v != null && re.test(String(v));
      break;
    }
    default: ok = true;
  }
  return neg ? !ok : ok;
}

/** `phone.in.(a,b)` → [coluna, expr]. */
function condicao(c: string): [string, string] {
  const m = c.match(/^([\w.>-]+?)\.((?:not\.)?(?:eq|neq|gt|gte|lt|lte|is|in|like|ilike)\..*)$/s);
  return m ? [m[1], m[2]] : [c, "?.?"];
}

/** Aplica os parâmetros da URL do PostgREST às linhas do espelho. */
export function filtrarLinhas(linhas: Linha[], params: URLSearchParams): Linha[] {
  let r = linhas;
  for (const [k, v] of params) {
    if (k === "or" || k === "and") {
      const conds = partesNoTopo(v.replace(/^\((.*)\)$/s, "$1")).map(condicao);
      const vale = (l: Linha) => ([c, e]: [string, string]) => satisfaz(valorDe(l, c), e);
      r = r.filter((l) => (k === "or" ? conds.some(vale(l)) : conds.every(vale(l))));
      continue;
    }
    if (RESERVADOS.has(k)) continue;
    r = r.filter((l) => satisfaz(valorDe(l, k), v));
  }
  const ordem = params.get("order");
  if (ordem) {
    const chaves = ordem.split(",").map((o) => {
      const [col, dir] = o.split(".");
      return { col, desc: dir === "desc" };
    });
    r = [...r].sort((a, b) => {
      for (const { col, desc } of chaves) {
        const va = valorDe(a, col), vb = valorDe(b, col);
        if (va == vb) continue;
        if (va == null) return 1; // nulos por último
        if (vb == null) return -1;
        const c = comparar(va, String(vb));
        if (c) return desc ? -c : c;
      }
      return 0;
    });
  }
  const offset = Number(params.get("offset")) || 0;
  const limite = Number(params.get("limit"));
  r = r.slice(offset, limite > 0 ? offset + limite : undefined);
  // embutido com apelido (`trip:trips(...)`): o espelho guarda pelo nome da tabela
  const apelidos = [...(params.get("select") ?? "").matchAll(/(\w+):(\w+)(?:!\w+)?\(/g)].map(([, a, t]) => [a, t]);
  return apelidos.length ? r.map((l) => ({ ...l, ...Object.fromEntries(apelidos.filter(([a, t]) => l[a] === undefined && t in l).map(([a, t]) => [a, l[t]])) })) : r;
}

/** Chave estável da RPC no espelho: nome + argumentos em ordem. */
export function chaveRpc(nome: string, args: Linha): string {
  return `${nome}|${JSON.stringify(Object.fromEntries(Object.entries(args ?? {}).sort(([a], [b]) => a.localeCompare(b))))}`;
}
