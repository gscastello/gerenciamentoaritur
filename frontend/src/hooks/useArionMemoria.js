// src/hooks/useArionMemoria.js
//
// Memória administrativa do Arion: leitura com loading/erro/retry. A escrita não passa por aqui.

import { arionMemoriaService } from "../services/arionMemoriaService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useArionMemoria() {
  const query = useSupabaseQuery(() => arionMemoriaService.listar(), []);
  return {
    memorias: query.data ?? [],
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
  };
}
