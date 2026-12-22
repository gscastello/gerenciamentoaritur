// src/services/assistenteService.js
//
// Assistente da equipe (issue #288): conversa com a Edge Function `assistente`,
// que consulta o app com as permissões de quem está logado e só PROPÕE
// gravações (cada proposta fica no banco com id e validade). Gravar é outra
// chamada (`decidir`), só com o id da proposta e "confirmar" | "recusar".

import { ServiceError, getCurrentUserId, supabase } from "../lib/supabaseClient";

async function chamar(body, { aceitaFalha = false } = {}) {
  const { data, error } = await supabase.functions.invoke("assistente", { body });
  if (error) {
    let msg = error.message;
    try {
      const corpo = await error.context?.json?.();
      if (corpo?.message) msg = corpo.message;
    } catch {
      /* usa error.message */
    }
    throw new ServiceError(msg || "O assistente não respondeu.", {
      cause: error,
      retryable: /fetch|network|timeout/i.test(msg || ""),
    });
  }
  if (!data?.success && !aceitaFalha) {
    throw new ServiceError(data?.message || "O assistente não conseguiu atender.", {
      retryable: false,
    });
  }
  return data;
}

export const assistenteService = {
  /** @param {{papel: "usuario"|"assistente", texto: string}[]} mensagens */
  async conversar(mensagens) {
    const data = await chamar({ modo: "conversar", mensagens });
    return {
      texto: data.texto ?? "",
      acoes: data.acoes ?? [],
      substituidas: data.substituidas ?? [],
      correcoes: data.correcoes ?? [],
      correlationId: data.correlation_id ?? null,
      rotas: data.rotas ?? [],
    };
  },

  /** Grupos por correlation_id das propostas da própria pessoa (modo `historico`, sem IA). */
  async historico(limite = 30) {
    const data = await chamar({ modo: "historico", limite });
    return {
      grupos: data.grupos ?? [],
      conversas: data.conversas ?? [],
      conversasOk: data.conversas_ok === true,
    };
  },

  /** Estado real (no banco) dos cartões abertos; só os ids pedidos, só da própria pessoa. */
  async estadosDasPropostas(ids) {
    if (!ids?.length) return [];
    const uid = await getCurrentUserId();
    const { data, error } = await supabase
      .from("assistente_propostas")
      .select("id, estado, expira_em, motivo")
      .eq("user_id", uid)
      .in("id", ids)
      .limit(ids.length);
    if (error)
      throw new ServiceError(`assistente.estadosDasPropostas: ${error.message}`, { cause: error });
    return data ?? [];
  },

  /** Fala gravada no aparelho → texto (issue #516). */
  async transcrever({ base64, tipo, segundos }) {
    const data = await chamar({ modo: "transcrever", audio: base64, tipo, segundos });
    return data.texto ?? "";
  },

  /** Fila de correções para o Claude: as abertas primeiro, as 40 mais novas. */
  async listarCorrecoes() {
    const { data, error } = await supabase
      .from("bot_correcoes")
      .select(
        "id, o_que_errou, o_certo, area, telefone, status, nota_do_claude, created_at, resolvida_em, modulo, causa, teste, resultado",
      )
      .neq("status", "descartada")
      .order("status")
      .order("created_at", { ascending: false })
      .order("id")
      .limit(40);
    if (error)
      throw new ServiceError(`assistente.listarCorrecoes: ${error.message}`, { cause: error });
    return data ?? [];
  },

  /** Tira da fila uma correção registrada por engano. */
  async descartarCorrecao(id) {
    const { error } = await supabase
      .from("bot_correcoes")
      .update({ status: "descartada", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "aberta");
    if (error)
      throw new ServiceError(`assistente.descartarCorrecao: ${error.message}`, { cause: error });
  },

  /** Chaves pessoais do atalho da Siri (issue #290) de quem está logado. */
  async listarChaves() {
    const uid = await getCurrentUserId();
    const { data, error } = await supabase
      .from("assistente_chaves")
      .select("id, nome, final, created_at, last_used_at")
      .eq("user_id", uid)
      .is("revoked_at", null)
      .order("created_at", { ascending: false });
    if (error)
      throw new ServiceError(`assistente.listarChaves: ${error.message}`, { cause: error });
    return data ?? [];
  },

  /** Gera uma chave nova; o texto volta UMA vez (no banco fica só o hash). */
  async gerarChave(nome) {
    const { data, error } = await supabase.rpc("rpc_criar_chave_assistente", {
      p_nome: nome || "iPhone",
    });
    if (error) throw new ServiceError(`assistente.gerarChave: ${error.message}`, { cause: error });
    if (!data?.success) throw new ServiceError(data?.message || "Não foi possível gerar a chave.");
    return data.chave;
  },

  async revogarChave(id) {
    const { data, error } = await supabase.rpc("rpc_revogar_chave_assistente", { p_id: id });
    if (error)
      throw new ServiceError(`assistente.revogarChave: ${error.message}`, { cause: error });
    if (!data?.success) throw new ServiceError(data?.message || "Não foi possível apagar a chave.");
  },

  /**
   * Confirma ou recusa uma proposta guardada no servidor. O servidor decide e responde o estado:
   * { ok, codigo, estado, mensagem, replay }. Erro de rede ou "Atualize o app" (400) vira ServiceError.
   */
  async decidir(propostaId, decisao) {
    const data = await chamar(
      { modo: "decidir", proposta_id: propostaId, decisao },
      { aceitaFalha: true },
    );
    return {
      ok: data.success === true,
      codigo: data.codigo ?? null,
      estado: data.estado ?? null,
      mensagem: data.message ?? "",
      replay: data.replay === true,
    };
  },
};
