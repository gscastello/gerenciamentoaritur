// Registro e verificação das operações do Arion (database/159) — I/O, melhor esforço.
// Regra: NUNCA lança e NUNCA bloqueia a reserva; falha vira evento `bot_erro` etapa 'operacao'.
// Só registra: a resposta ao cliente não muda.
import type { LinhaRelida } from "./operacaoPura.ts";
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
