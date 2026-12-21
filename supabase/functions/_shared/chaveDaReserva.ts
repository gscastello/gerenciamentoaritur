// Funções puras do atendente ao criar reserva: chave de idempotência por viagem,
// conferência do replay do banco e retorno de "já tem reserva" sem expor terceiros.

/** Mesma mensagem + mesma viagem => mesma chave (reenvio do webhook); outra viagem => outra chave. */
export function chaveDaReservaDoAgente(mensagemId: number | string, sufixo: "agente" | "espera", data: string, direcao: string, passageiro?: string | null): string {
  // reserva para OUTRA pessoa (um passageiro por endereço): o telefone dele entra na chave, senão a 2ª viraria "reenvio" da 1ª
  return `cw-${mensagemId}-${sufixo}-${data}-${direcao}${passageiro ? `-${passageiro}` : ""}`;
}

/** O banco devolveu `idempotent_replay`: a reserva devolvida é mesmo da viagem pedida? */
export function replayConfere(
  reserva: { trip?: { trip_date?: string | null; direction?: string | null } | null } | null | undefined,
  data: string,
  direcao: string,
): boolean {
  return reserva?.trip?.trip_date === data && reserva?.trip?.direction === direcao;
}

/** JA_TEM_RESERVA: só o próprio cliente da conversa vê os dados da reserva; de terceiro, nada. */
export function retornoJaTemReserva(
  terceiro: boolean,
  existente: { id: string; quantity: number; status: string; route_point?: { name?: string | null } | null },
  erroDoProprio: string,
) {
  if (terceiro) {
    return { ok: false, codigo: "JA_TEM_RESERVA", erro: "Já existe reserva para esse passageiro nessa viagem; a equipe confere. Não diga mais nada sobre ela." };
  }
  return {
    ok: false,
    codigo: "JA_TEM_RESERVA",
    erro: erroDoProprio,
    reserva_existente: { reserva_id: existente.id, quantidade: existente.quantity, status: existente.status, ponto: existente.route_point?.name ?? null },
  };
}
