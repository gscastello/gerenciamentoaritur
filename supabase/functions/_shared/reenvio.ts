// Executor do reenvio da confirmação (Arion, D1) — I/O. Roda na rotina de cada minuto da fila (database/191), sem cron novo.
// Reaproveita o livro-razão bot_tarefas (162). Nunca lança: erro de uma tarefa não derruba as outras.
import { decidirReenvio } from "./reenvioPuro.ts";
import { erroCurto } from "./tarefaPura.ts";

export type TarefaDeReenvio = {
  id: string;
  chave: string;
  criado_em?: string;
  dados: { conversation_id?: string; chatwoot?: number; texto?: string; botoes?: boolean } | null;
};
export type Desfecho = "entregue" | "dispensada" | "escalar" | "falhou";
export type DepsReenvio = {
  pegar: () => Promise<TarefaDeReenvio[]>;
  jaEntregue: (conversationId: string, chave: string, desde?: string) => Promise<boolean>;
  motivoDeNaoPoderAgir: (conversationId: string) => Promise<string | null>;
  enviar: (t: { conversationId: string; chatwoot: number; texto: string; botoes: boolean; chave: string }) => Promise<void>;
  resolver: (id: string, desfecho: Desfecho, detalhe: string) => Promise<void>;
};

const log = (evento: string, extra: Record<string, unknown>) => console.log(JSON.stringify({ evento, ...extra }));

export async function executarReenvios(deps: DepsReenvio = padrao): Promise<{ entregues: number; dispensadas: number; falhas: number }> {
  const r = { entregues: 0, dispensadas: 0, falhas: 0 };
  let tarefas: TarefaDeReenvio[] = [];
  try {
    tarefas = await deps.pegar();
  } catch (err) {
    log("bot_reenvio_erro", { etapa: "pegar", erro: erroCurto(err) });
    return r;
  }
  for (const t of tarefas) {
    try {
      const conv = t.dados?.conversation_id ?? "";
      const decisao = decidirReenvio({
        jaEntregue: conv ? await deps.jaEntregue(conv, t.chave, t.criado_em) : false,
        motivoDeNaoPoderAgir: conv ? await deps.motivoDeNaoPoderAgir(conv) : "sem conversa",
        texto: t.dados?.texto,
      });
      if (decisao.acao === "dispensar") {
        // já chegou conta como entregue; sem texto só fecha; bot sem poder agir (equipe na conversa, pausa) vai para a equipe: ninguém avisou o passageiro
        const desfecho: Desfecho = decisao.motivo === "ja_entregue" ? "entregue" : decisao.motivo === "bot_nao_pode_agir" ? "escalar" : "dispensada";
        await deps.resolver(t.id, desfecho, decisao.motivo);
        r[decisao.motivo === "ja_entregue" ? "entregues" : "dispensadas"]++;
        continue;
      }
      try {
        await deps.enviar({ conversationId: conv, chatwoot: Number(t.dados?.chatwoot), texto: t.dados!.texto!, botoes: !!t.dados?.botoes, chave: t.chave });
      } catch (err) {
        await deps.resolver(t.id, "falhou", erroCurto(err));
        r.falhas++;
        continue;
      }
      await deps.resolver(t.id, "entregue", "reenviado");
      r.entregues++;
    } catch (err) {
      log("bot_reenvio_erro", { etapa: "tarefa", erro: erroCurto(err) });
      r.falhas++;
    }
  }
  if (tarefas.length) log("bot_reenvio_rodada", r);
  return r;
}

const padrao: DepsReenvio = {
  async pegar() {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts");
    const { data, error } = await supabaseAdmin.rpc("rpc_comunicacao_pegar", { p_limite: 10 });
    if (error) throw error;
    return (data ?? []) as TarefaDeReenvio[];
  },
  async jaEntregue(conversationId, chave, desde) {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts");
    // qualquer saída do bot depois de criada a tarefa conta (o turno reprocessado ou o envio que deu timeout mas chegou); sem data, só a marca da chave
    let q = supabaseAdmin.from("whatsapp_messages").select("id", { count: "exact", head: true })
      .eq("conversation_id", conversationId).eq("direction", "outbound");
    q = desde ? q.gt("created_at", desde) : q.filter("content->>tarefa", "eq", chave);
    const { count, error } = await q;
    if (error) throw error;
    return (count ?? 0) > 0;
  },
  async motivoDeNaoPoderAgir(conversationId) {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts");
    const { data, error } = await supabaseAdmin.rpc("fn_bot_pode_agir", { p_conversation_id: conversationId });
    if (error) throw error;
    return (data as string | null) ?? null;
  },
  async enviar(t) {
    const [{ runWithBotContext }, { whatsappClient }, { whatsappService }] = await Promise.all([
      import("./botContext.ts"), import("./whatsappClient.ts"), import("./whatsappService.ts"),
    ]);
    await runWithBotContext({ chatwootConversationId: t.chatwoot, conversationId: t.conversationId, shadow: false }, () =>
      whatsappClient.sendText("", t.texto, t.botoes));
    // saiu: o registro leva a chave da tarefa (é por ele que uma varredura seguinte sabe que já chegou); falha aqui nunca refaz o envio
    await whatsappService.logMessage(t.conversationId, "outbound", { type: "text", content: { text: t.texto, agente: true, tarefa: t.chave } })
      .catch((err: unknown) => log("bot_reenvio_erro", { etapa: "registrar", erro: erroCurto(err) }));
  },
  async resolver(id, desfecho, detalhe) {
    const { supabaseAdmin } = await import("./supabaseAdmin.ts");
    const { error } = await supabaseAdmin.rpc("rpc_comunicacao_resolver", { p_id: id, p_desfecho: desfecho, p_detalhe: detalhe });
    if (error) throw error;
  },
};
