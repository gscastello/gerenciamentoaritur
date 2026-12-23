// src/services/arionMemoriaService.js
//
// Memória administrativa do Arion (database/206, RLS): só LEITURA. Gravar, corrigir e esquecer passam
// por proposta confirmada no Assistente (database/207); este serviço nunca escreve na tabela.

import { buscarTodasAsPaginas } from "../lib/paginas";
import { ServiceError, supabase } from "../lib/supabaseClient";

const COLUNAS =
  "id, conteudo, categoria, origem, escopo, estado, risco, relevancia, expira_em, atualizado_em";

export const arionMemoriaService = {
  /** Memórias que a RLS deixa esta pessoa ver (removidas não vêm). Ordem estável para paginar. */
  async listar() {
    const { data, error } = await buscarTodasAsPaginas(() =>
      supabase
        .from("arion_memoria")
        .select(COLUNAS)
        .order("atualizado_em", { ascending: false })
        .order("id", { ascending: false }),
    );
    if (error) throw new ServiceError(`arionMemoria.listar: ${error.message}`, { cause: error });
    return data;
  },
};
