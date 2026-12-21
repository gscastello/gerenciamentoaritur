// O trecho do webhook que trata as marcas da equipe (Agendado ☑️ / Atualizado ☑️), fora do index.ts para ser testado.
import { umaVezPorEvento } from "./eventoProcessado.ts";
import { ehMarcaDeAgendado, ehMarcaDeCorrecao } from "./rascunhoPuro.ts";

type Entrada = { conversationId: string; chatwootConversationId: number; mensagemId: number; telefone: string };

export type AcoesDaMarca = {
  lancar: (e: Entrada) => Promise<unknown>;
  revisar: (e: { telefone: string; chatwootConversationId: number }) => Promise<{ semReserva: boolean; resultado?: string }>;
  /** pedido sobre a reserva de outro telefone não vira reserva nova (issue #608) */
  ehDeOutro: (chatwootConversationId: number) => Promise<boolean>;
};

export async function tratarMarcaDaEquipe(
  a: { autor?: string | null; texto?: string | null; mensagemId?: number | null; telefone: string; chatwootConversationId: number } | null | undefined,
  conversationId: string | undefined,
  acoes: AcoesDaMarca,
): Promise<void> {
  if (a?.autor !== "equipe" || !a.texto || !a.mensagemId || !conversationId) return;
  const entrada = { conversationId, chatwootConversationId: a.chatwootConversationId, mensagemId: a.mensagemId, telefone: a.telefone };

  // em qualquer modo, inclusive no sombra: a marca da equipe é a confirmação (dono, 10/11)
  if (ehMarcaDeAgendado(a.texto) && !(await acoes.ehDeOutro(a.chatwootConversationId))) {
    await umaVezPorEvento(`agendado-${a.mensagemId}`, async () => void (await acoes.lancar(entrada)));
  }

  // "Atualizado ☑️": as reservas ficam como a conversa combinou, na hora (issue #410). Sem reserva futura, vale como Agendado
  if (ehMarcaDeCorrecao(a.texto) && !(await acoes.ehDeOutro(a.chatwootConversationId))) {
    await umaVezPorEvento(`atualizado-${a.mensagemId}`, async () => {
      const r = await acoes.revisar({ telefone: a.telefone, chatwootConversationId: a.chatwootConversationId });
      if (r.semReserva) await acoes.lancar(entrada);
      return r.resultado !== "erro";
    });
  }
}
