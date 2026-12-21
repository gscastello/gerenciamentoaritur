// src/hooks/useCustoDaIa.js
//
// Custo da IA no período escolhido (issue #566).

import { custoDaIaService } from "../services/custoDaIaService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useCustoDaIa(dias) {
  const query = useSupabaseQuery(() => custoDaIaService.resumo(dias), [dias]);
  return {
    dados: query.data,
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
  };
}
