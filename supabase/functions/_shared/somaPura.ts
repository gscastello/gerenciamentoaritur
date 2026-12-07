// Mais passagens na reserva que OUTRO telefone marcou (issue #603). Puro: só lê as falas.
import { normalizarTexto } from "./grafia.ts";

export type FalaDaSoma = { em: string; texto: string; quem?: "cliente" | "equipe" };

const NUMEROS: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3 };
const RE_SOMA = / mais (?:so )?(\d|um|uma|dois|duas|tres) (?:passage(?:m|ns)|vagas?|lugar(?:es)?|pessoas?) /;
const RE_NA_RESERVA = / (?:na|a) (?:mesma )?(?:reserva|passagem)(?: del[ae])? | (?:na|a) (?:reserva|passagem) (?:que )?(?:el[ae]|a outra pessoa) /;
const RE_CARD = /\[contato compartilhado: (?:[^\]]*? — )?(\d{10,13})\]/g;
const JANELA_MS = 48 * 3600 * 1000;

/**
 * O cliente mandou o contato de quem marcou e a conversa diz "mais N passagem na reserva dela"?
 * Devolve o telefone, quanto somar e quando o contato chegou. Dois contatos diferentes ou um "não" = null.
 */
export function somaNaReservaDeOutro(falas: FalaDaSoma[], agora = new Date()) {
  const recentes = falas.filter((f) => agora.getTime() - Date.parse(f.em) <= JANELA_MS);
  const cards = recentes
    .filter((f) => f.quem === "cliente")
    .flatMap((f) => [...f.texto.matchAll(RE_CARD)].map((m) => ({ telefone: m[1], em: f.em })));
  if (new Set(cards.map((c) => c.telefone.slice(-8))).size !== 1) return null;
  const pedido = recentes
    .map((f) => ` ${normalizarTexto(f.texto)} `)
    .filter((t) => RE_SOMA.test(t) && RE_NA_RESERVA.test(t) && !/ (nao|cancel\w*) /.test(t))
    .at(-1);
  if (!pedido) return null;
  const n = pedido.match(RE_SOMA)![1];
  return { telefone: cards[0].telefone, somar: NUMEROS[n] ?? Number(n), contatoEm: cards[0].em };
}
