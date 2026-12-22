// Reenvio da confirmação que não chegou (Arion, D1) — PURO, sem rede. Espelha database/199.
// O bot tenta sozinho (até 3 vezes, 1 min, 5 min, 15 min depois da falha); só esgotando vira pendência da equipe.

export const ATRASOS_DO_REENVIO_MIN = [1, 5, 15] as const;
export const MAX_REENVIOS = ATRASOS_DO_REENVIO_MIN.length;

/** Quando tentar de novo, dado quantas tentativas de reenvio já foram feitas (0 = ainda nenhuma). null = esgotou. */
export function proximoReenvio(tentativasFeitas: number, agora: Date): Date | null {
  const n = Math.max(0, Math.floor(tentativasFeitas));
  if (n >= MAX_REENVIOS) return null;
  return new Date(agora.getTime() + ATRASOS_DO_REENVIO_MIN[n] * 60_000);
}

export type DecisaoDoReenvio =
  | { acao: "reenviar" }
  | { acao: "dispensar"; motivo: "ja_entregue" | "bot_nao_pode_agir" | "sem_texto" };

/** Nunca texto novo: só o já aprovado, guardado na tarefa. Nunca se já chegou ou se o bot não pode mais falar na conversa. */
export function decidirReenvio(e: { jaEntregue: boolean; motivoDeNaoPoderAgir: string | null; texto: unknown }): DecisaoDoReenvio {
  if (e.jaEntregue) return { acao: "dispensar", motivo: "ja_entregue" };
  if (typeof e.texto !== "string" || !e.texto.trim()) return { acao: "dispensar", motivo: "sem_texto" };
  if (e.motivoDeNaoPoderAgir) return { acao: "dispensar", motivo: "bot_nao_pode_agir" };
  return { acao: "reenviar" };
}
