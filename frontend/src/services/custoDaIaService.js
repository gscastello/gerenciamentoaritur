// src/services/custoDaIaService.js
//
// Custo da IA por dia e por origem (issue #566, database/144-custo-da-ia.sql). Só admin
// (a RPC confere).

import { ServiceError, supabase } from "../lib/supabaseClient";

export const custoDaIaService = {
  async resumo(dias = 7) {
    const { data, error } = await supabase.rpc("rpc_custo_da_ia", { p_dias: dias });
    if (error) throw new ServiceError(`custoDaIa.resumo: ${error.message}`, { cause: error });
    if (!data?.success) {
      throw new ServiceError(data?.message || "Não foi possível ler o custo da IA.");
    }
    return data;
  },
};
