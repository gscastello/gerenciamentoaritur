// src/services/pedidoService.js
//
// Tela de Pedido: o contexto inteiro numa leitura (database/186) e a correção que entra na fila do
// Claude (bot_correcoes, a mesma que o assistente usa).

import { ServiceError, getCurrentUserId, supabase } from "../lib/supabaseClient";

export const pedidoService = {
  async contexto({ reservaId = null, pendenciaId = null }) {
    const { data, error } = await supabase.rpc("rpc_contexto_do_pedido", {
      p_reservation_id: reservaId,
      p_ticket_id: pendenciaId,
    });
    if (error) {
      throw new ServiceError(`pedido.contexto: ${error.message}`, {
        cause: error,
        retryable: /fetch|network|timeout/i.test(error.message),
      });
    }
    if (!data?.success) throw new ServiceError(data?.message || "Não foi possível ler o pedido.");
    return data;
  },

  async guardarCorrecao(correcao) {
    const { error } = await supabase
      .from("bot_correcoes")
      .insert({ ...correcao, created_by: await getCurrentUserId() });
    if (error) throw new ServiceError(`pedido.guardarCorrecao: ${error.message}`, { cause: error });
  },
};
