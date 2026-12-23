// src/hooks/useBotLearnings.js
//
// Lições aprendidas observando as conversas + anotações dos clientes recorrentes
// + números da observação (issue #218).

import { useCallback, useMemo } from "react";
import { mudancaDaRevisao, separarLicoes } from "../domain/botAprendizado";
import { riscoDaLicao } from "../domain/conhecimento";
import { assistenteService } from "../services/assistenteService";
import { botLearningService } from "../services/botLearningService";
import { useAsyncAction } from "./useAsyncAction";
import { useRealtimeTable } from "./useRealtimeTable";
import { useSupabaseQuery } from "./useSupabaseQuery";

// aprovar, recusar e arquivar passam pelo portão do banco (rpc_licao_decidir)
const DECISOES_PELO_BANCO = ["aprovar", "recusar", "arquivar"];

export function useBotLearnings() {
  const lista = useSupabaseQuery(() => botLearningService.list(), []);
  const numeros = useSupabaseQuery(() => botLearningService.stats(), []);
  const notas = useSupabaseQuery(() => botLearningService.listNotes(), []);
  useRealtimeTable("bot_learnings", () => lista.refetch());
  useRealtimeTable("bot_customer_notes", () => notas.refetch());

  const atualizar = useAsyncAction(botLearningService.update);
  const decidir = useAsyncAction(botLearningService.decidir);
  const atualizarNota = useAsyncAction(botLearningService.updateNote);
  const aprender = useAsyncAction(botLearningService.learnNow);

  const testar = useAsyncAction(botLearningService.testarTodas);
  const replay = useAsyncAction(assistenteService.registrarReplay);

  const grupos = useMemo(() => separarLicoes(lista.data ?? []), [lista.data]);

  const revisar = useCallback(
    async (licao, acao) => {
      if (DECISOES_PELO_BANCO.includes(acao)) {
        await decidir.run(licao.id, acao);
      } else {
        const ator = await botLearningService.currentUserId();
        await atualizar.run(licao.id, mudancaDaRevisao(licao, acao, { ator }));
      }
      await lista.refetch();
    },
    [atualizar, decidir, lista],
  );

  const editar = useCallback(
    async (licao, { title, content }) => {
      const ator = await botLearningService.currentUserId();
      // crítica editada perde teste e replay: volta para proposta e passa pelo portão de novo
      const revisao =
        licao.status !== "ativa"
          ? {}
          : riscoDaLicao(licao) === "critico"
            ? mudancaDaRevisao(licao, "restaurar")
            : mudancaDaRevisao(licao, "confirmar", { ator });
      await atualizar.run(licao.id, { title, content, ...revisao });
      await lista.refetch();
    },
    [atualizar, lista],
  );

  const editarNota = useCallback(
    async (nota, campos) => {
      await atualizarNota.run(nota.id, campos);
      await notas.refetch();
    },
    [atualizarNota, notas],
  );

  const aprenderAgora = useCallback(async () => {
    const resumo = await aprender.run();
    await Promise.all([lista.refetch(), numeros.refetch(), notas.refetch()]);
    return resumo;
  }, [aprender, lista, numeros, notas]);

  const testarTodas = useCallback(async () => {
    const resumo = await testar.run();
    await lista.refetch();
    return resumo;
  }, [testar, lista]);

  const registrarReplay = useCallback(
    async (licao, relatorio) => {
      const r = await replay.run(licao.id, relatorio);
      if (r.ok) await lista.refetch();
      return r;
    },
    [replay, lista],
  );

  const historico = useCallback((licao) => botLearningService.listTransicoes(licao.id), []);

  const reverter = useCallback(
    async (licao, transicao) => {
      await botLearningService.reverter(licao.id, transicao.id);
      await lista.refetch();
    },
    [lista],
  );

  return {
    ...grupos,
    todas: lista.data ?? [],
    testando: testar.loading,
    testarTodas,
    historico,
    reverter,
    registrarReplay,
    registrandoReplay: replay.loading,
    numeros: numeros.data ?? null,
    notasDeClientes: notas.data ?? [],
    loading: lista.loading,
    error: lista.error ?? numeros.error ?? notas.error,
    recarregar: () => Promise.all([lista.refetch(), numeros.refetch(), notas.refetch()]),
    salvando: atualizar.loading || decidir.loading,
    aprendendo: aprender.loading,
    revisar,
    editar,
    editarNota,
    aprenderAgora,
  };
}
