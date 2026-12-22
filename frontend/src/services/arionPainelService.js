// src/services/arionPainelService.js
//
// Tela "Arion" (database/166): junta o painel e as fontes que já existiam (custo, acerto, tarefas,
// correções abertas e operações com problema). Só o painel é obrigatório; as outras fontes que
// falharem viram `{ erro }` e a tela mostra só aquele cartão sem dado.

import { ServiceError, supabase } from "../lib/supabaseClient";
import { botAcertoService } from "./botAcertoService";
import { custoDaIaService } from "./custoDaIaService";
import { tarefasService } from "./tarefasService";

const ESTADOS_COM_PROBLEMA = ["falhou", "interrompida", "parcialmente_concluida"];

async function painel(dias) {
  const { data, error } = await supabase.rpc("rpc_arion_painel", { p_dias: dias });
  if (error) throw new ServiceError(`arionPainel.painel: ${error.message}`, { cause: error });
  if (!data?.success) throw new ServiceError(data?.message || "Não foi possível ler o painel.");
  return data;
}

async function qualidade(dias) {
  const { data, error } = await supabase.rpc("rpc_arion_qualidade", { p_dias: dias });
  if (error) throw new ServiceError(`arionPainel.qualidade: ${error.message}`, { cause: error });
  if (!data?.success) throw new ServiceError(data?.message || "Não foi possível ler a qualidade.");
  return data;
}

async function correcoesAbertas() {
  const { count, error } = await supabase
    .from("bot_correcoes")
    .select("id", { count: "exact", head: true })
    .eq("status", "aberta");
  if (error) throw new ServiceError(`arionPainel.correcoes: ${error.message}`, { cause: error });
  return count ?? 0;
}

async function operacoesComProblema() {
  const { data, error } = await supabase
    .from("bot_operacoes")
    .select("id, acao, estado, erro, criado_em")
    .eq("motor", "arion") // coluna da migração 193: falhas do Assistente não entram no painel do Arion
    .in("estado", ESTADOS_COM_PROBLEMA)
    .order("criado_em", { ascending: false })
    .order("id", { ascending: false })
    .limit(20);
  if (error) throw new ServiceError(`arionPainel.operacoes: ${error.message}`, { cause: error });
  return data ?? [];
}

const lado = (r) => (r.status === "fulfilled" ? { valor: r.value } : { erro: r.reason });

export const arionPainelService = {
  async carregar(dias = 7) {
    const [p, custo, acerto, tarefas, correcoes, operacoes, qual] = await Promise.allSettled([
      painel(dias),
      custoDaIaService.resumo(1),
      botAcertoService.resumo(7),
      tarefasService.painel("aguardando_humano"),
      correcoesAbertas(),
      operacoesComProblema(),
      qualidade(dias),
    ]);
    if (p.status === "rejected") throw p.reason;
    return {
      painel: p.value,
      custo: lado(custo),
      acerto: lado(acerto),
      tarefasComHumano:
        tarefas.status === "fulfilled" ? { valor: tarefas.value.length } : lado(tarefas),
      correcoesAbertas: lado(correcoes),
      operacoesComProblema: lado(operacoes),
      qualidade: lado(qual),
    };
  },
};
