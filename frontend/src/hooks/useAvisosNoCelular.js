// src/hooks/useAvisosNoCelular.js
//
// Notificações no celular (issue #570): o interruptor deste aparelho (sino) e as escolhas do
// admin de quem recebe cada tipo (Sistema > Equipe).

import { useCallback, useEffect, useState } from "react";
import { pushService } from "../services/pushService";
import { useAsyncAction } from "./useAsyncAction";
import { useSupabaseQuery } from "./useSupabaseQuery";

/** Estado deste aparelho e as ações de ligar/desligar. */
export function useAvisoNoAparelho() {
  const [estado, setEstado] = useState("carregando");
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);

  const ler = useCallback(() => {
    pushService
      .estadoDoAparelho()
      .then(setEstado)
      .catch(() => setEstado("sem_suporte"));
  }, []);
  useEffect(ler, [ler]);

  const alternar = useCallback(async () => {
    setErro("");
    setOcupado(true);
    try {
      if (estado === "ligado") await pushService.desligarAparelho();
      else await pushService.ligarAparelho();
    } catch (e) {
      setErro(e?.message || "Não foi possível mudar as notificações.");
    } finally {
      setOcupado(false);
      ler();
    }
  }, [estado, ler]);

  return { estado, erro, ocupado, alternar };
}

/** Escolhas do admin: `recebe(userId, kind)` (sem escolha gravada = recebe) e `definir`. */
export function usePreferenciasDeAviso() {
  const query = useSupabaseQuery(() => pushService.listarPreferencias(), []);
  const salvar = useAsyncAction(pushService.definirPreferencia);
  const lista = query.data ?? [];
  // a caixinha muda na hora; se o banco recusar, volta ao que estava gravado
  const [local, setLocal] = useState({});
  const recebe = (userId, kind) =>
    local[`${userId}:${kind}`] ??
    lista.find((p) => p.user_id === userId && p.kind === kind)?.ativo ??
    true;
  const definir = async (userId, kind, ativo) => {
    const chave = `${userId}:${kind}`;
    setLocal((l) => ({ ...l, [chave]: ativo }));
    try {
      await salvar.run(userId, kind, ativo);
    } catch (e) {
      setLocal(({ [chave]: _desfeito, ...resto }) => resto);
      throw e;
    }
    await query.refetch();
  };
  return {
    recebe,
    definir,
    loading: query.loading,
    error: query.error,
    salvando: salvar.loading,
  };
}
