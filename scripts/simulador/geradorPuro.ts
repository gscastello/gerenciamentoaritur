// Gerador de variantes por IA (paráfrase e áudio mal transcrito): o subagente escreve, o CÓDIGO confere os fatos.
// docs/arion-evolucao/avaliacao-com-claude.md §4.3 e §5. Puro: sem I/O.
export type TipoGerado = "parafrase" | "audio";
export type Gerada = { caso: string; tipo: TipoGerado; n: number; mensagens: string[] };

const semAcento = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Fatos de um texto: números/horas/datas e lugares do dicionário (normalizados). */
export function fatosDe(texto: string, lugares: string[]): { numeros: string[]; lugares: string[] } {
  const t = semAcento(texto);
  const numeros = [...new Set(t.match(/\d+(?:[:h/.]\d+)?/g) ?? [])];
  const achados = lugares.map(semAcento).filter((l) => l.length >= 3 && new RegExp(`(?<![a-z0-9])${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`).test(t));
  return { numeros, lugares: [...new Set(achados)] };
}

/**
 * Descarta a variante que: muda o número de mensagens; (paráfrase) perde um fato; (qualquer) traz número ou lugar que o
 * original não tinha. Áudio pode errar o som do fato, mas nunca inventar um novo.
 */
export function fatosPreservados(originais: string[], variante: string[], tipo: TipoGerado, lugares: string[]): { ok: true } | { ok: false; motivo: string } {
  if (originais.length !== variante.length) return { ok: false, motivo: "numero_de_mensagens" };
  if (variante.some((m) => !m.trim())) return { ok: false, motivo: "mensagem_vazia" };
  const o = fatosDe(originais.join("\n"), lugares), v = fatosDe(variante.join("\n"), lugares);
  if (v.numeros.some((n) => !o.numeros.includes(n))) return { ok: false, motivo: "numero_novo" };
  if (v.lugares.some((l) => !o.lugares.includes(l))) return { ok: false, motivo: "lugar_novo" };
  if (tipo === "parafrase") {
    if (o.numeros.some((n) => !v.numeros.includes(n))) return { ok: false, motivo: "fato_perdido:numero" };
    if (o.lugares.some((l) => !v.lugares.includes(l))) return { ok: false, motivo: "fato_perdido:lugar" };
  }
  return { ok: true };
}

/** Estrato do caso: sentido, dia relativo à marca e se tem bairro. */
export function estratoDoCaso(esperado: { direction?: string; trip_date?: string; pickup_neighborhood?: string | null }[], marcaEm: string): string {
  const e = esperado[0];
  if (!e) return "sem";
  const dia = new Date(Date.parse(marcaEm) - 3 * 3600_000).toISOString().slice(0, 10);
  const d = Math.round((Date.parse(`${e.trip_date}T12:00:00Z`) - Date.parse(`${dia}T12:00:00Z`)) / 86_400_000);
  return `${e.direction}|${d <= 0 ? "hoje" : d === 1 ? "amanha" : "depois"}|${e.pickup_neighborhood ? "bairro" : "sem_bairro"}`;
}

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Amostra de `n` ids, proporcional ao tamanho de cada estrato, sorteio com semente fixa (base e nova usam o mesmo conjunto). */
export function amostraEstratificada(casos: { id: string; estrato: string }[], n: number, semente = 841): string[] {
  if (n >= casos.length) return casos.map((c) => c.id).sort();
  const rnd = mulberry32(semente);
  const por = new Map<string, string[]>();
  for (const c of [...casos].sort((a, b) => a.id.localeCompare(b.id))) (por.get(c.estrato) ?? por.set(c.estrato, []).get(c.estrato)!).push(c.id);
  const grupos = [...por.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([e, ids]) => {
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    return { e, ids, cota: Math.min(ids.length, Math.max(1, Math.round(n * ids.length / casos.length))) };
  });
  let total = grupos.reduce((s, g) => s + g.cota, 0);
  for (let i = 0; total !== n && i < 10_000; i++) { // acerta a soma: tira dos maiores, põe nos que ainda têm folga
    const g = grupos[i % grupos.length];
    if (total > n && g.cota > 1) { g.cota--; total--; } else if (total < n && g.cota < g.ids.length) { g.cota++; total++; }
  }
  return grupos.flatMap((g) => g.ids.slice(0, g.cota)).sort();
}

/** Valida uma linha da saída do gerador contra o item do manifesto. Devolve a variante aceita ou o motivo do descarte. */
export function conferirGerada(o: unknown, itens: Map<string, { mensagens: string[] }>, lugares: string[]): { ok: true; v: Gerada } | { ok: false; motivo: string } {
  const x = o as Partial<Gerada> | null;
  if (!x || typeof x.caso !== "string" || !itens.has(x.caso)) return { ok: false, motivo: "caso_fora_do_lote" };
  if (x.tipo !== "parafrase" && x.tipo !== "audio") return { ok: false, motivo: "tipo_invalido" };
  if (!Number.isInteger(x.n) || x.n! < 1 || x.n! > 2) return { ok: false, motivo: "n_invalido" };
  if (!Array.isArray(x.mensagens) || x.mensagens.some((m) => typeof m !== "string")) return { ok: false, motivo: "mensagens_invalidas" };
  const f = fatosPreservados(itens.get(x.caso)!.mensagens, x.mensagens, x.tipo, lugares);
  return f.ok ? { ok: true, v: { caso: x.caso, tipo: x.tipo, n: x.n!, mensagens: x.mensagens } } : { ok: false, motivo: f.motivo };
}
