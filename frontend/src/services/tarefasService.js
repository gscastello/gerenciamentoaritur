// src/services/tarefasService.js
//
// Tarefas do Arion (issue "Tarefas do Arion", database/162): leitura do painel e resolução de uma
// tarefa que aguarda uma pessoa. As duas RPCs só aceitam admin (42501 para os outros).

import { ServiceError, supabase } from "../lib/supabaseClient";

export const tarefasService = {
  /** @param {string|null} [estado] filtra no banco; sem ele vêm até 200 linhas em ordem estável. */
  async painel(estado = null) {
    const { data, error } = await supabase.rpc("rpc_tarefas_painel", { p_estado: estado });
    if (error) throw new ServiceError(`tarefas.painel: ${error.message}`, { cause: error });
    return data ?? [];
  },

  /** @param {"concluida"|"cancelada"} estado */
  async resolver(id, estado, nota = null) {
    const { data, error } = await supabase.rpc("rpc_tarefa_resolver", {
      p_id: id,
      p_estado: estado,
      p_nota: nota,
    });
    if (error) throw new ServiceError(`tarefas.resolver: ${error.message}`, { cause: error });
    return data;
  },
};
