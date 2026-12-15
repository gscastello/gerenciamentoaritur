// Registro e verificação das operações do Arion (database/159) — I/O, melhor esforço.
// Regra: NUNCA lança e NUNCA bloqueia a reserva; falha vira evento `bot_erro` etapa 'operacao'.
// Só registra: a resposta ao cliente não muda.
import { conferirResultado, desfechoDaVarredura, operacaoParada, type LinhaRelida, type PedidoEsperado } from "./operacaoPura.ts";
import { type Deps, erroDeOperacao, executarComRegistro, type Registro } from "./operacaoRegistro.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

async function registrarOperacao(r: Registro): Promise<void> {
  try {
    const { error } = await supabaseAdmin.rpc("rpc_operacao_registrar", {
      p_chave: r.chave,
      p_conversation_id: r.conversationId,
      p_acao: r.acao,
      p_reservation_id: r.reservationId ?? null,
      p_estado: r.estado,
      p_dados: r.dados ?? {},
      p_mensagem_id: r.mensagemId ?? null,
    });
    if (error) erroDeOperacao(error);
  } catch (err) {
    erroDeOperacao(err);
  }
}

/** Relê a reserva do banco. null = não achou ou a leitura falhou. */
export async function relerReserva(reservationId: string): Promise<LinhaRelida | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from("reservations")
      .select("quantity, status, trip:trips(trip_date, direction), route_point:route_points(code)")
      .eq("id", reservationId)
      .maybeSingle();
    if (error || !data) return null;
    // biome-ignore lint/suspicious/noExplicitAny: join do PostgREST
    const d = data as any;
    return { trip_date: d.trip?.trip_date, direction: d.trip?.direction, quantity: d.quantity, ponto: d.route_point?.code ?? null, status: d.status };
  } catch (err) {
    erroDeOperacao(err);
    return null;
  }
}

const padrao: Deps = { registrar: registrarOperacao, reler: relerReserva };

export const comRegistro = <T>(op: Parameters<typeof executarComRegistro>[0], executar: () => Promise<T>, idDaReserva: (r: T) => string | null | undefined) =>
  executarComRegistro(op, executar, idDaReserva, padrao);

/**
 * Início do turno: operações da conversa 'em_execucao' há mais de 2 min são relidas e viram
 * 'concluida' ou 'interrompida' (NUNCA executa de novo); mensagens 'em_processamento' há mais de
 * 5 min da conversa viram o evento bot_mensagem_parada. Melhor esforço.
 */
export async function varrerInterrompidas(conversationId: string, agora = new Date(), deps: Pick<Deps, "reler"> = padrao): Promise<void> {
  try {
    const { data: ops } = await supabaseAdmin
      .from("bot_operacoes")
      .select("chave, acao, reservation_id, estado, pedido, atualizado_em")
      .eq("conversation_id", conversationId)
      .eq("estado", "em_execucao");
    for (const op of ops ?? []) {
      if (!operacaoParada(op.estado, op.atualizado_em, agora)) continue;
      let id: string | null = op.reservation_id;
      // criar que morreu antes de devolver o id: a chave da operação é a da reserva
      if (!id && op.acao === "criar") {
        const { data } = await supabaseAdmin.from("reservations").select("id").eq("whatsapp_source_message_id", op.chave).maybeSingle();
        id = data?.id ?? null;
      }
      const linha = id ? await deps.reler(id) : null;
      const conf = conferirResultado((op.pedido ?? {}) as PedidoEsperado, linha);
      const estado = desfechoDaVarredura(linha, conf);
      await registrarOperacao({
        chave: op.chave, conversationId, acao: op.acao, reservationId: id, estado,
        dados: { verificacao: conf, erro: estado === "interrompida" ? "interrompida_sem_prova" : undefined },
      });
      console.error(JSON.stringify({ evento: "bot_operacao_varrida", acao: op.acao, estado }));
    }
    const { data: paradas } = await supabaseAdmin.rpc("rpc_mensagens_paradas", { p_minutos: 5 });
    for (const m of (paradas ?? []) as { id: string; conversation_id: string; created_at: string }[]) {
      if (m.conversation_id === conversationId) console.error(JSON.stringify({ evento: "bot_mensagem_parada", mensagem: m.id, desde: m.created_at }));
    }
  } catch (err) {
    erroDeOperacao(err);
  }
}
