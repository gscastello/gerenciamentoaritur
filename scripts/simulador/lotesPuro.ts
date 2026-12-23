// Lotes de pedidos para os subagentes respondentes (parte pura): agrupar, dar id estável e validar a saída (fronteira
// de confiança: o que o subagente escreve só vira resposta depois de passar aqui). docs/arion-evolucao/avaliacao-com-claude.md §3.1.
import type { Modelo } from "./pedidoPuro.ts";

// `irmao`: hash do pedido sem a linha REP. Repetições da mesma conversa são irmãs e nunca vão no mesmo lote (§6.2):
// juntas, o subagente copia a mesma resposta e a repetição deixa de ser amostra nova.
export type PedidoPendente = { chave: string; modelo: Modelo | null; instrucoes: string; irmao?: string };
export type Lote = { lote: string; modelo: Modelo; instrucoes: string; chaves: string[] };
export const TAMANHO_DO_LOTE: Record<Modelo, number> = { haiku: 40, sonnet: 25 };

async function sha256(t: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hash do pedido sem a linha REP: repetições da mesma conversa dão o mesmo valor. */
export const irmaoDoPedido = (txt: string) => sha256(txt.replace(/^REP: \d+$/m, ""));

/** Mesmas chaves, mesmo id (a ordem não conta). */
export async function idDoLote(chaves: string[]): Promise<string> {
  return `r-${(await sha256([...chaves].sort().join("\n"))).slice(0, 12)}`;
}

/**
 * Agrupa por (instruções, modelo): num lote todos os pedidos têm as mesmas instruções e o mesmo modelo.
 * Pedido antigo sem modelo (`null`) vai como sonnet. `forcar` = triagem (tudo no mesmo modelo).
 */
export async function montarLotes(pedidos: PedidoPendente[], tamanho = TAMANHO_DO_LOTE, forcar?: Modelo): Promise<Lote[]> {
  const grupos = new Map<string, { modelo: Modelo; instrucoes: string; itens: Map<string, string> }>();
  for (const p of pedidos) {
    const modelo = forcar ?? p.modelo ?? "sonnet";
    const k = `${modelo}|${p.instrucoes}`;
    const g = grupos.get(k) ?? { modelo, instrucoes: p.instrucoes, itens: new Map() };
    g.itens.set(p.chave, p.irmao ?? p.chave);
    grupos.set(k, g);
  }
  const lotes: Lote[] = [];
  for (const g of [...grupos.values()].sort((a, b) => (a.modelo + a.instrucoes).localeCompare(b.modelo + b.instrucoes))) {
    // camada n = a n-ésima irmã de cada conversa; os lotes saem de uma camada só, então irmãs nunca se encontram
    const vez = new Map<string, number>();
    const camadas: string[][] = [];
    for (const chave of [...g.itens.keys()].sort()) {
      const irmao = g.itens.get(chave)!;
      const n = vez.get(irmao) ?? 0;
      vez.set(irmao, n + 1);
      (camadas[n] ??= []).push(chave);
    }
    for (const chaves of camadas) {
      for (let i = 0; i < chaves.length; i += tamanho[g.modelo]) {
        const parte = chaves.slice(i, i + tamanho[g.modelo]);
        lotes.push({ lote: await idDoLote(parte), modelo: g.modelo, instrucoes: g.instrucoes, chaves: parte });
      }
    }
  }
  return lotes;
}

/** Nomes das ferramentas do arquivo `instrucoes-<id>.txt` (depois de "=== FERRAMENTAS (JSON) ==="). */
export function ferramentasDasInstrucoes(txt: string): Set<string> {
  const i = txt.indexOf("=== FERRAMENTAS (JSON) ===");
  if (i < 0) return new Set();
  try {
    const lista = JSON.parse(txt.slice(i + "=== FERRAMENTAS (JSON) ===".length).trim()) as { name?: unknown }[];
    return new Set(lista.map((t) => String(t.name)));
  } catch {
    return new Set();
  }
}

export type Bloco = { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };

/** Confere o `content` de uma resposta; devolve o motivo do erro ou null. */
export function motivoInvalido(content: unknown, ferramentas: Set<string>): string | null {
  if (!Array.isArray(content) || !content.length) return "content_vazio";
  for (const b of content as Record<string, unknown>[]) {
    if (!b || typeof b !== "object") return "bloco_invalido";
    if (b.type === "text") {
      if (typeof b.text !== "string" || !b.text.trim()) return "texto_vazio";
    } else if (b.type === "tool_use") {
      if (typeof b.name !== "string" || !ferramentas.has(b.name)) return `ferramenta_desconhecida:${String(b.name).slice(0, 40)}`;
      if (!b.input || typeof b.input !== "object" || Array.isArray(b.input)) return "input_nao_e_objeto";
    } else return "tipo_desconhecido";
  }
  return null;
}

/**
 * Valida o arquivo de saída do subagente (um JSON por linha). Primeira resposta vence: chave já respondida
 * (`jaExistem`) ou repetida na própria saída não sobrescreve. Linha torta (ex.: cortada pelo limite) é descartada.
 */
export function validarSaida(
  texto: string,
  ctx: { chaves: Set<string>; ferramentas: Set<string>; jaExistem: Set<string> },
): { validas: { chave: string; content: Bloco[] }[]; invalidas: string[]; jaTinham: number } {
  const validas: { chave: string; content: Bloco[] }[] = [];
  const invalidas: string[] = [];
  const vistas = new Set<string>();
  let jaTinham = 0;
  for (const linha of texto.split(/\r?\n/)) {
    if (!linha.trim()) continue;
    let o: { chave?: unknown; content?: unknown };
    try {
      o = JSON.parse(linha);
    } catch {
      invalidas.push("json_invalido");
      continue;
    }
    const chave = typeof o.chave === "string" ? o.chave : "";
    if (!ctx.chaves.has(chave)) {
      invalidas.push("chave_fora_do_lote");
      continue;
    }
    const m = motivoInvalido(o.content, ctx.ferramentas);
    if (m) {
      invalidas.push(m);
      continue;
    }
    if (ctx.jaExistem.has(chave) || vistas.has(chave)) {
      jaTinham++;
      continue;
    }
    vistas.add(chave);
    validas.push({ chave, content: o.content as Bloco[] });
  }
  return { validas, invalidas, jaTinham };
}
