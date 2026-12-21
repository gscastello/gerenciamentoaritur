// supabase/functions/_shared/botLicoes.ts
//
// Lições aprendidas (observando as conversas) que JÁ VALEM (status 'ativa'), prontas para
// entrar nos prompts do bot. Cache curto: o isolate atende várias conversas e
// as lições mudam devagar. Falha de leitura nunca derruba uma resposta.

import { blocoDeLicoes, blocoDoCliente, type LicaoGuardada, licoesQueValem, type ModoTravaLicoes, modoDaTrava, type TipoLicao } from "./aprendizado.ts";
import { getBotContext } from "./botContext.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { variantesTelefone } from "./telefone.ts";

const CACHE_MS = 5 * 60 * 1000;
let cache: { em: number; licoes: LicaoGuardada[] } | null = null;

/** settings.bot_licoes_trava; falha de leitura = 'off' (comportamento de sempre). */
export async function modoDaTravaDeLicoes(): Promise<ModoTravaLicoes> {
  try {
    const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "bot_licoes_trava").maybeSingle();
    return modoDaTrava(data?.value);
  } catch {
    return "off";
  }
}

export async function licoesAtivas(): Promise<LicaoGuardada[]> {
  if (cache && Date.now() - cache.em < CACHE_MS) return cache.licoes;
  try {
    const modo = await modoDaTravaDeLicoes();
    // em 'off' a consulta é a de sempre (sem as colunas do teste)
    const { data, error } = await supabaseAdmin
      .from("bot_learnings")
      .select(modo === "off" ? "id, kind, title, content, evidence_count, last_seen_at" : "id, kind, title, content, evidence_count, last_seen_at, teste, risco, reviewed_by")
      .eq("status", "ativa")
      .order("last_seen_at", { ascending: false })
      .limit(300);
    if (error) throw error;
    const { validas, bloqueariam } = licoesQueValem((data ?? []) as unknown as LicaoGuardada[], modo);
    cache = { em: Date.now(), licoes: validas };
    if (modo === "sombra") {
      const motivos_contagem: Record<string, number> = {};
      for (const b of bloqueariam) motivos_contagem[b.motivo] = (motivos_contagem[b.motivo] ?? 0) + 1;
      console.log(JSON.stringify({ evento: "bot_licao_bloquearia", n: bloqueariam.length, ids_amostra: bloqueariam.slice(0, 20).map((b) => b.id), motivos_contagem }));
    }
    // qual conjunto de lições estava no ar: hash curto dos ids ordenados
    const ids = cache.licoes.map((l) => l.id).sort().join(",");
    let h = 0;
    for (const ch of ids) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
    console.log(JSON.stringify({ evento: "bot_licoes_carregadas", n: cache.licoes.length, hash: h.toString(16) }));
    return cache.licoes;
  } catch (err) {
    console.error("Falha ao ler as lições do bot:", String(err).slice(0, 200));
    return cache?.licoes ?? [];
  }
}

export async function blocoDasLicoes(tipos: TipoLicao[], limites?: { max?: number; maxChars?: number }): Promise<string> {
  return blocoDeLicoes(await licoesAtivas(), tipos, limites);
}

/** Depois que o dono revisa, as lições novas passam a valer sem esperar o cache. */
export function esquecerCacheDeLicoes() {
  cache = null;
}

/**
 * O que o bot anotou do cliente desta conversa (cliente recorrente), já em
 * forma de bloco de prompt. Vazio se não há anotação ou o cliente é novo.
 */
export async function blocoDoClienteAtual(): Promise<string> {
  const ctx = getBotContext();
  if (!ctx) return "";
  try {
    const { data: conversa } = await supabaseAdmin
      .from("whatsapp_conversations")
      .select("phone, customer_id")
      .eq("id", ctx.conversationId)
      .maybeSingle();
    if (!conversa) return "";
    let clienteId: string | null = conversa.customer_id;
    if (!clienteId) {
      const formas = variantesTelefone(conversa.phone).join(",");
      const { data } = await supabaseAdmin
        .from("customers")
        .select("id")
        .or(`phone.in.(${formas}),phone_secondary.in.(${formas})`)
        .is("deleted_at", null)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      clienteId = data?.id ?? null;
    }
    if (!clienteId) return "";
    const [{ data: nota }, { data: cadastro }] = await Promise.all([
      supabaseAdmin.from("bot_customer_notes").select("notes").eq("customer_id", clienteId).eq("status", "ativa").maybeSingle(),
      supabaseAdmin.from("customers").select("bot_instructions").eq("id", clienteId).maybeSingle(),
    ]);
    // o que a EQUIPE ensinou sobre o passageiro vem antes e vale sobre a anotação automática (issue #328)
    const instrucoes = String(cadastro?.bot_instructions ?? "").trim();
    return [
      instrucoes ? `INSTRUÇÕES DA EQUIPE SOBRE ESTE CLIENTE (siga sempre; valem sobre o histórico e a anotação):\n${instrucoes}` : "",
      blocoDoCliente(nota?.notes),
    ].filter(Boolean).join("\n\n");
  } catch (err) {
    console.error("Falha ao ler a anotação do cliente:", String(err).slice(0, 200));
    return "";
  }
}
