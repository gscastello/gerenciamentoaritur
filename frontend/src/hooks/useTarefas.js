// src/hooks/useTarefas.js
//
// Tarefas do Arion: lista (loading/erro/retry) e resolução. Depois de resolver, quem chama
// usa `recarregar` (a tela espera a saída animada do item antes de reler).

import { tarefasService } from "../services/tarefasService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useTarefas() {
  const query = useSupabaseQuery(() => tarefasService.painel(), []);
  return {
    tarefas: query.data ?? [],
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
    resolver: (id, estado, nota) => tarefasService.resolver(id, estado, nota),
  };
}
