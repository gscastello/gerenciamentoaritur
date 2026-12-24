// src/hooks/useExcecoesDePreco.js
//
// Exceções de preço do Arion (§3.2): lista + decisão, só admin. `enabled` falso nem chama a Edge Function.

import { assistenteService } from "../services/assistenteService";
import { useAsyncAction } from "./useAsyncAction";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useExcecoesDePreco({ enabled = true } = {}) {
  const query = useSupabaseQuery(() => assistenteService.excecoes(), [], { enabled });
  const decidir = useAsyncAction((id, aprovar) => assistenteService.decidirExcecao(id, aprovar));
  return {
    dados: query.data,
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
    decidir: decidir.run,
    decidindo: decidir.loading,
  };
}
