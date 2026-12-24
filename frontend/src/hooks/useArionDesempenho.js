// src/hooks/useArionDesempenho.js
//
// Desempenho do Arion na aba Sistema > Arion (plano 5.5): leitura única com loading/erro/retry. `enabled` falso (quem não é
// admin) nem chama a Edge Function.

import { assistenteService } from "../services/assistenteService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useArionDesempenho(dias = 7, { enabled = true } = {}) {
  const query = useSupabaseQuery(() => assistenteService.painel(dias), [dias], { enabled });
  return {
    dados: query.data,
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
  };
}
