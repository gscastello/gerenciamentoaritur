// Funções puras do atendente ao criar reserva: chave de idempotência por viagem,
// conferência do replay do banco e retorno de "já tem reserva" sem expor terceiros.
import { normalizarTelefone, variantesTelefone } from "./telefone.ts";

/** Mesma mensagem + mesma viagem => mesma chave (reenvio do webhook); outra viagem => outra chave. */
export function chaveDaReservaDoAgente(mensagemId: number | string, sufixo: "agente" | "espera", data: string, direcao: string, passageiro?: string | null): string {
  // reserva para OUTRA pessoa (um passageiro por endereço): o telefone dele entra na chave, senão a 2ª viraria "reenvio" da 1ª
  return `cw-${mensagemId}-${sufixo}-${data}-${direcao}${passageiro ? `-${passageiro}` : ""}`;
}

/**
 * Chave do "Agendado ☑️": leva data e tipo, senão dois pedidos sob a mesma marca (duas datas, passagem + encomenda)
 * viram "reenvio" um do outro. `antiga` é o formato anterior, ainda gravado no banco. O 2º passageiro leva o telefone.
 */
export function chaveDoAgendado(
  mensagemId: number,
  data: string,
  direcao: string,
  tipo: string,
  telefoneDoRascunho: string | null,
  telefoneDaConversa: string,
): { nova: string; antiga: string } {
  const fone = normalizarTelefone(telefoneDoRascunho ?? "");
  const outro = fone && !variantesTelefone(telefoneDaConversa).includes(fone) ? `-${fone}` : "";
  return { nova: `cw-${mensagemId}-agendado-${data}-${direcao}-${tipo}${outro}`, antiga: `cw-${mensagemId}-agendado-${direcao}${outro}` };
}

type ReservaDaChave = Parameters<typeof replayConfere>[0] & { type?: string | null };

/** A reserva é mesmo do pedido (viagem e tipo)? Serve para o replay e para achar a criada com a chave antiga. */
export function mesmoPedido(reserva: ReservaDaChave | null | undefined, data: string, direcao: string, tipo: string): boolean {
  return replayConfere(reserva, data, direcao) && reserva?.type === tipo;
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
