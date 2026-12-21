// Reenvio do webhook (issue #803): pular o trabalho de um evento só quando há PROVA de que ele terminou. Na dúvida
// (erro de leitura, falha no meio) roda de novo: as escritas são idempotentes.
import { supabaseAdmin } from "./supabaseAdmin.ts";

/** A mensagem do cliente já teve o turno concluído? (database/158) */
export async function mensagemJaProcessada(waMessageId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("whatsapp_messages").select("processamento").eq("wa_message_id", waMessageId).maybeSingle();
  return data?.processamento === "concluida" || data?.processamento === "ignorada";
}

/**
 * Marca da equipe: roda e só registra como feito se terminou (`false` = terminou com erro). Precisa da tabela
 * bot_eventos_processados; sem ela, roda sempre, como antes.
 */
export async function umaVezPorEvento(chave: string, rodar: () => Promise<boolean | void>): Promise<void> {
  const { data } = await supabaseAdmin.from("bot_eventos_processados").select("chave").eq("chave", chave).maybeSingle();
  if (data) return;
  if ((await rodar()) === false) return;
  const { error } = await supabaseAdmin.from("bot_eventos_processados").upsert({ chave });
  if (error) console.error(JSON.stringify({ evento: "bot_aviso", aviso: "evento_nao_registrado", erro: error.message.slice(0, 200) }));
}
