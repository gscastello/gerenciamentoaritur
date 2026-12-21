// src/services/bairrosSemMapeamentoService.js
//
// Cartão "Bairros sem mapeamento" da tela Arion (database/172). Fonte própria: se falhar, só o cartão some.

import { ServiceError, supabase } from "../lib/supabaseClient";

export const bairrosSemMapeamentoService = {
  async carregar(dias = 90) {
    const { data, error } = await supabase.rpc("rpc_bairros_sem_mapeamento", { p_dias: dias });
    if (error) throw new ServiceError(`bairrosSemMapeamento: ${error.message}`, { cause: error });
    if (!data?.success)
      throw new ServiceError(data?.message || "Não foi possível medir os bairros.");
    return data;
  },
};
