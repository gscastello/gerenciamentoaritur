// src/hooks/useArionPainel.js
//
// Tela "Arion": leitura única com loading/erro/retry.

import { arionPainelService } from "../services/arionPainelService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useArionPainel(dias = 7) {
  const query = useSupabaseQuery(() => arionPainelService.carregar(dias), [dias]);
  return {
    dados: query.data,
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
  };
}
