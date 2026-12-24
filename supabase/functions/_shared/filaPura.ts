// Fila persistente de mensagens do Chatwoot (issue #831). Regras puras: chave, backoff e desfecho.
// O I/O (banco) fica em filaDeMensagens.ts.

export const MAX_TENTATIVAS = 5;
/** Uma execução "processando" há mais que isto morreu (a Edge Function caiu): volta para a fila. */
export const PRESA_APOS_MS = 5 * 60_000;

export type EntradaDaFila = { chatwootMessageId: number; evento: string };

/** Só `message_created` com id entra na fila; edição, transcrição e o resto seguem o caminho de antes. */
// biome-ignore lint/suspicious/noExplicitAny: payload externo do Chatwoot
export function entradaDaFila(body: any): EntradaDaFila | null {
  const id = Number(body?.id);
  if (body?.event !== "message_created" || !Number.isInteger(id) || id <= 0) return null;
  return { chatwootMessageId: id, evento: "message_created" };
}

/** Espera antes da próxima tentativa: 30 s, 2 min, 8 min, 32 min (teto 1 h). */
export function esperaDoBackoffMs(tentativas: number): number {
  return Math.min(30_000 * 4 ** Math.max(0, tentativas - 1), 3_600_000);
}

/** Depois de uma falha: tenta de novo (pendente) ou desiste (falhou, fica para a equipe ver). */
export function desfechoDaFalha(tentativas: number, agoraMs: number, max = MAX_TENTATIVAS) {
  if (tentativas >= max) return { status: "falhou" as const, proximaEm: null };
  return { status: "pendente" as const, proximaEm: new Date(agoraMs + esperaDoBackoffMs(tentativas)).toISOString() };
}
