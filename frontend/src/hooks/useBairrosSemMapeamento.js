// src/hooks/useBairrosSemMapeamento.js

import { bairrosSemMapeamentoService } from "../services/bairrosSemMapeamentoService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useBairrosSemMapeamento(dias = 90) {
  const q = useSupabaseQuery(() => bairrosSemMapeamentoService.carregar(dias), [dias]);
  return { dados: q.data, carregando: q.loading, erro: q.error, recarregar: q.refetch };
}
