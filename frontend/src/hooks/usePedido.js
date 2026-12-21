// src/hooks/usePedido.js
//
// Estado da tela de Pedido: contexto, gravação pelas RPCs de sempre e a sugestão da IA (o mesmo
// assistente da equipe, numa conversa só deste pedido). A IA só propõe: gravar é o toque em aceitar.

import { useState } from "react";
import { correcaoDoPedido, pedidoDeAnalise } from "../domain/pedido.js";
import { EVENTS, emit } from "../observability/events.js";
import { assistenteService } from "../services/assistenteService";
import { pedidoService } from "../services/pedidoService";
import { reservationsService } from "../services/reservationsService";
import { useSupabaseQuery } from "./useSupabaseQuery";

const PARADA = { pensando: false, texto: "", acoes: [], erro: null };

// a correção é um extra: se falhar, a reserva já está certa — avisa, não desfaz
async function guardar(correcao) {
  try {
    await pedidoService.guardarCorrecao(correcao);
    return "";
  } catch {
    return "Reserva gravada, mas a correção do bot não foi guardada.";
  }
}

export function usePedido(alvo) {
  const q = useSupabaseQuery(
    () => pedidoService.contexto(alvo),
    [alvo.reservaId, alvo.pendenciaId],
  );
  const [ia, setIa] = useState(PARADA);

  const salvar = async (reservaId, mudancas, correcao) => {
    await reservationsService.editReservationFull(reservaId, mudancas.payload);
    emit(EVENTS.RESERVA_EDITADA, { campos: mudancas.linhas.map((l) => l.campo), via: "pedido" });
    const aviso = correcao ? await guardar(correcao) : "";
    await q.refetch();
    return aviso;
  };

  const cancelar = async (reservaId) => {
    await reservationsService.cancel(reservaId);
    emit(EVENTS.RESERVA_CANCELADA, { via: "pedido" });
    await q.refetch();
  };

  const analisar = async (reserva) => {
    setIa({ ...PARADA, pensando: true });
    try {
      const r = await assistenteService.conversar([
        { papel: "usuario", texto: pedidoDeAnalise(q.data, reserva) },
      ]);
      const acoes = r.acoes.map((a) => ({ ...a, estado: "proposta" }));
      setIa({ ...PARADA, texto: r.texto, acoes });
    } catch (erro) {
      setIa({ ...PARADA, erro });
    }
  };

  const mudarAcao = (id, patch) =>
    setIa((s) => ({ ...s, acoes: s.acoes.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));

  const aceitar = async (acao, { peloBot = false, reservaId = null } = {}) => {
    mudarAcao(acao.id, { estado: "gravando", resultado: null });
    try {
      let resultado = await assistenteService.executar(acao);
      // só o que mexe em reserva é erro de leitura do bot
      if (peloBot && ["criar", "mudar", "cancelar"].includes(acao.tipo)) {
        const aviso = await guardar(
          correcaoDoPedido({
            acao: acao.descricao,
            contexto: q.data,
            reservaId: acao.reserva_id ?? reservaId,
            pendenciaId: alvo.pendenciaId,
            peloBot,
          }),
        );
        if (aviso) resultado = aviso;
      }
      mudarAcao(acao.id, { estado: "feita", resultado });
      await q.refetch();
    } catch (err) {
      mudarAcao(acao.id, { estado: "erro", resultado: err?.message ?? "Não foi possível gravar." });
    }
  };

  return {
    contexto: q.data,
    carregando: q.loading && !q.data,
    erro: q.error,
    recarregar: q.refetch,
    salvar,
    cancelar,
    ia,
    analisar,
    aceitar,
    recusar: (acao) => mudarAcao(acao.id, { estado: "descartada" }),
  };
}
