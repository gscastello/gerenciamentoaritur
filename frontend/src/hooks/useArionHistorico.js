// src/hooks/useArionHistorico.js
//
// Histórico da tela ARION: grupos por correlation_id vindos do servidor (modo `historico`).
// Montar o hook = tela aberta (a tela o usa ao abrir), por isso o evento sai aqui.

import { useEffect } from "react";
import { EVENTS, emit } from "../observability/events";
import { assistenteService } from "../services/assistenteService";
import { useSupabaseQuery } from "./useSupabaseQuery";

export function useArionHistorico(limite = 30) {
  useEffect(() => emit(EVENTS.ARION_TELA_ABERTA), []);
  const query = useSupabaseQuery(() => assistenteService.historico(limite), [limite]);
  return {
    grupos: query.data?.grupos ?? [],
    conversas: query.data?.conversas ?? [],
    conversasOk: query.data?.conversasOk ?? true,
    carregando: query.loading,
    erro: query.error,
    recarregar: query.refetch,
  };
}
