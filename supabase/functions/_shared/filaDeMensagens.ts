// Fila persistente de mensagens do Chatwoot (issue #831): grava antes de processar, repete com backoff.
// As travas (sombra, números de teste, piloto) vivem dentro de `processar`, que é o mesmo caminho de sempre.
import { desfechoDaFalha, entradaDaFila } from "./filaPura.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

type Processar = (body: unknown) => Promise<unknown>;
type Log = (nome: string, dados: Record<string, unknown>) => void;

async function executar(id: string, processar: Processar, log: Log) {
  const { data, error } = await supabaseAdmin.rpc("fn_fila_reivindicar", { p_id: id });
  const linha = Array.isArray(data) ? data[0] : null;
  if (error || !linha) {
    // não reivindicou: já feita, em andamento por outra entrega, ou ainda no backoff
    if (error) log("bot_fila_aviso", { aviso: "reivindicar", erro: error.message.slice(0, 200) });
    return;
  }
  try {
    await processar(linha.payload);
    await supabaseAdmin.rpc("fn_fila_concluir", { p_id: id });
    log("bot_fila_feita", { tentativas: linha.tentativas });
  } catch (err) {
    const d = desfechoDaFalha(Number(linha.tentativas), Date.now());
    await supabaseAdmin.rpc("fn_fila_falhar", { p_id: id, p_erro: String(err), p_status: d.status, p_proxima: d.proximaEm });
    log("bot_fila_falha", { tentativas: linha.tentativas, status: d.status, erro: String(err).slice(0, 300) });
  }
}

/** Entrega do webhook: grava na fila e processa. Sem entrada válida ou com a fila fora do ar, processa direto como antes. */
export async function processarPelaFila(body: unknown, processar: Processar, log: Log) {
  const e = entradaDaFila(body);
  if (!e) return processar(body);
  const { data: id, error } = await supabaseAdmin.rpc("fn_fila_gravar", {
    p_message_id: e.chatwootMessageId,
    p_evento: e.evento,
    p_payload: body,
  });
  if (error || !id) {
    log("bot_fila_aviso", { aviso: "nao_gravou", erro: error?.message.slice(0, 200) });
    return processar(body);
  }
  await executar(String(id), processar, log);
}

/** Rotina (pg_cron): reprocessa o que ficou preso ou falhou e já venceu o backoff. */
export async function drenarFila(processar: Processar, log: Log) {
  const { data } = await supabaseAdmin.rpc("fn_fila_prontas", { p_limite: 10 });
  const ids = (data ?? []) as string[];
  for (const id of ids) await executar(id, processar, log);
  if (ids.length) log("bot_fila_rotina", { reprocessadas: ids.length });
}
