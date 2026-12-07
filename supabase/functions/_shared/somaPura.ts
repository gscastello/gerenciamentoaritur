// Mais passagens na reserva que OUTRO telefone marcou (issue #603). Puro: só lê as falas.
import { normalizarTexto } from "./grafia.ts";

export type FalaDaSoma = { em: string; texto: string; quem?: "cliente" | "equipe" };

const NUMEROS: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3 };
const QTD = "(\\d|um|uma|dois|duas|tres)";
// "mais uma passagem" soma; "serão duas" é o total
const RE_MAIS = new RegExp(` mais (?:so )?${QTD} (?:passage(?:m|ns)|vagas?|lugar(?:es)?|pessoas?) `);
const RE_TOTAL = new RegExp(` (?:serao|sao|vao ser|seremos) (?:as |os )?${QTD} `);
// liga o pedido à reserva do contato; "marca pra ela" (futuro) não vale
const RE_QUEM_MARCOU = / marcou | foi marcad[oa] | (?:na|a) (?:mesma )?(?:reserva|passagem) del[ae] /;
const RE_CARD = /\[contato compartilhado: (?:[^\]]*? — )?(\d{10,13})\]/g;
const JANELA_MS = 48 * 3600 * 1000;

/**
 * O próprio cliente mandou o contato de quem marcou e pediu mais passagens naquela reserva? Só as falas
 * dele contam: não depende de ninguém da equipe. Dois contatos diferentes ou um "não" = null.
 */
export function somaNaReservaDeOutro(falas: FalaDaSoma[], agora = new Date()) {
  const doCliente = falas.filter((f) => f.quem === "cliente" && agora.getTime() - Date.parse(f.em) <= JANELA_MS);
  const cards = doCliente.flatMap((f) => [...f.texto.matchAll(RE_CARD)].map((m) => ({ telefone: m[1], em: f.em })));
  if (new Set(cards.map((c) => c.telefone.slice(-8))).size !== 1) return null;
  const textos = doCliente.map((f) => ` ${normalizarTexto(f.texto)} `).filter((t) => !/ (nao|cancel\w*) /.test(t));
  if (!textos.some((t) => RE_QUEM_MARCOU.test(t))) return null;
  const numero = (re: RegExp) => {
    const n = textos.map((t) => t.match(re)?.[1]).filter(Boolean).at(-1);
    return n ? (NUMEROS[n] ?? Number(n)) : null;
  };
  const somar = numero(RE_MAIS);
  const total = somar ? null : numero(RE_TOTAL);
  if (!somar && !total) return null;
  return { telefone: cards[0].telefone, somar, total, contatoEm: cards[0].em };
}
