// Reenvio do webhook (issues #803 e #808): pular o trabalho de um evento só quando há PROVA de que ele terminou, e
// nunca rodar duas vezes ao mesmo tempo. Erro do banco ao conferir = roda (as escritas são idempotentes).
import { supabaseAdmin } from "./supabaseAdmin.ts";

/** Reivindicação sem desfecho mais velha que isto é de uma execução que morreu. */
const VALIDADE_DA_REIVINDICACAO_MS = 5 * 60_000;

/** A mensagem do cliente já teve o turno concluído? (database/158) */
export async function mensagemJaProcessada(waMessageId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("whatsapp_messages").select("processamento").eq("wa_message_id", waMessageId).maybeSingle();
  return data?.processamento === "concluida" || data?.processamento === "ignorada";
}

/** O banco responde? Usado ANTES de aceitar o webhook: fora do ar, o Chatwoot reenvia. */
export async function bancoResponde(prazoMs = 3000): Promise<boolean> {
  try {
    const { error } = await supabaseAdmin.from("settings").select("key").limit(1).abortSignal(AbortSignal.timeout(prazoMs));
    return !error;
  } catch {
    return false;
  }
}

async function reivindicarEvento(chave: string): Promise<boolean> {
  const tabela = () => supabaseAdmin.from("bot_eventos_processados");
  const { data: fim } = await tabela().select("chave").eq("chave", `${chave}:fim`).maybeSingle();
  if (fim) return false;
  // insert atômico: de duas entregas ao mesmo tempo, só uma recebe a linha de volta
  const { data: criada, error } = await tabela().upsert({ chave }, { onConflict: "chave", ignoreDuplicates: true }).select("chave");
  if (error || criada?.length) return true;
  const agora = Date.now();
  const { data: tomada, error: erroTomada } = await tabela()
    .update({ processado_em: new Date(agora).toISOString() })
    .eq("chave", chave)
    .lt("processado_em", new Date(agora - VALIDADE_DA_REIVINDICACAO_MS).toISOString())
    .select("chave");
  return !!erroTomada || !!tomada?.length;
}

/** Roda uma vez por evento. `false` ou exceção = não terminou: libera para o próximo reenvio. */
export async function umaVezPorEvento(chave: string, rodar: () => Promise<boolean | void>): Promise<void> {
  if (!(await reivindicarEvento(chave))) return;
  let terminou = false;
  try {
    terminou = (await rodar()) !== false;
  } finally {
    const tabela = supabaseAdmin.from("bot_eventos_processados");
    const { error } = terminou
      ? await tabela.upsert({ chave: `${chave}:fim` })
      : await tabela.update({ processado_em: new Date(0).toISOString() }).eq("chave", chave);
    if (error) console.error(JSON.stringify({ evento: "bot_aviso", aviso: "evento_nao_registrado", erro: error.message.slice(0, 200) }));
  }
}
