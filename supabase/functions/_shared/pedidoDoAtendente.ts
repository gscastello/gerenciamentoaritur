// supabase/functions/_shared/pedidoDoAtendente.ts
//
// Ler e gravar o pedido em andamento (issue #672; bot_pedidos, database/150). Melhor esforço: falha aqui vira
// aviso no log, nunca derruba o turno. O que está salvo só lembra o atendente; quem grava reserva confere a conversa.
import { JANELA_HORAS } from "./rascunhoPuro.ts";
import { fecharTurno, type Feito, type ItemDoPedido, oQueFalta } from "./pedidoPuro.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

export type PedidoSalvo = {
  status: string;
  itens: ItemDoPedido[];
  faltando: string[];
  perguntas: string[];
  reservation_ids?: string[];
  resumo_enviado?: ItemDoPedido[] | null;
  ultima_mensagem_id?: number | null;
  versao: number;
  atualizado_em?: string;
};

function aviso(erro: unknown) {
  console.log(JSON.stringify({ evento: "bot_aviso", aviso: "pedido_nao_salvo", erro: String(erro).slice(0, 200) }));
}

/** O pedido aberto da conversa; o parado há mais de 48 h volta sem itens nem perguntas (assunto velho). */
export async function carregarPedido(conversationId: string): Promise<PedidoSalvo | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc("rpc_pedido_da_conversa", { p_conversation_id: conversationId });
    if (error) throw new Error(error.message);
    const p = data?.pedido as PedidoSalvo | null | undefined;
    if (!p) return null;
    const velho = Date.now() - Date.parse(p.atualizado_em ?? "") > JANELA_HORAS * 3600_000;
    return velho ? { ...p, itens: [], faltando: [], perguntas: [], resumo_enviado: null } : p;
  } catch (err) {
    aviso(err);
    return null;
  }
}

/** As 5 últimas perguntas ao cliente mais os códigos das que o código mandou fazer (não se empurram). */
function perguntasDoPedido(antes: string[], pergunta: string | null, codigos: string[]) {
  const texto = [...antes.filter((p) => !p.startsWith("#")), ...(pergunta ? [pergunta] : [])].slice(-5);
  return [...texto, ...new Set([...antes.filter((p) => p.startsWith("#")), ...codigos.map((c) => `#${c}`)])];
}

export async function salvarFimDoTurno(
  conversationId: string,
  mensagemId: number,
  fim: {
    /** motivo para a equipe */
    equipe?: string | null;
    desistiu?: boolean;
    itens?: ItemDoPedido[];
    feitos?: Feito[];
    resposta?: string;
    /** o resumo que acabou de ir ao cliente: o pedido fica esperando o sim */
    resumo?: ItemDoPedido[];
    /** perguntas que o código mandou fazer (guardadas como "#CODIGO" em perguntas) */
    codigos?: string[];
    /** abrir um pedido se não houver nenhum aberto */
    abrir: boolean;
  },
): Promise<void> {
  try {
    // "pedido mudou" (versão velha ou outro pedido aberto no meio): relê e tenta uma vez
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const atual = await carregarPedido(conversationId);
      if (!atual && !fim.abrir) return;
      // um turno mais novo já escreveu: vale o dele
      if ((atual?.ultima_mensagem_id ?? 0) > mensagemId) return;
      const fechado = fecharTurno(fim.itens ?? atual?.itens ?? [], fim);
      const resumo = fim.equipe ? undefined : fim.resumo;
      const status = resumo ? "esperando_sim" : fechado.status;
      const itens = resumo ?? fechado.itens;
      const pergunta = fim.resposta?.includes("?") ? fim.resposta.slice(0, 500) : null;
      const ids = (fim.feitos ?? []).flatMap((f) => f.reservation_id ?? []);
      const { data, error } = await supabaseAdmin.rpc("rpc_pedido_salvar", {
        p_conversation_id: conversationId,
        p_itens: itens,
        p_faltando: status === "esperando_cliente" ? [...new Set(itens.flatMap(oQueFalta))] : [],
        p_status: status,
        p_versao: atual?.versao ?? 0,
        p_extra: {
          ...(fim.resposta != null || fim.codigos?.length ? { perguntas: perguntasDoPedido(atual?.perguntas ?? [], pergunta, fim.codigos ?? []) } : {}),
          ...(ids.length ? { reservation_ids: [...new Set([...(atual?.reservation_ids ?? []), ...ids])] } : {}),
          ...(resumo ? { resumo_enviado: resumo } : {}),
          ...(fim.equipe ? { motivo_equipe: fim.equipe.slice(0, 300) } : {}),
          ...(mensagemId > 0 ? { ultima_mensagem_id: mensagemId } : {}),
        },
      });
      if (error) throw new Error(error.message);
      if (data?.success) return;
      if (data?.message !== "pedido mudou") throw new Error(String(data?.message ?? "sem resposta"));
    }
    aviso("pedido mudou duas vezes");
  } catch (err) {
    aviso(err);
  }
}
