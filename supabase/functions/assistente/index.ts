// supabase/functions/assistente/index.ts
//
// Assistente da equipe (issue #288) — aba "Assistente" do app. A pessoa logada
// (admin, atendente ou financeiro) conversa; o assistente consulta o app com as
// permissões DELA e propõe reservas, mudanças e cancelamentos (cada proposta fica
// guardada no banco). Gravar só com { modo: "decidir", proposta_id, decisao } — o
// toque em "Confirmar"/"Recusar" no cartão; o banco executa por id.
//
// Modo "painel" (Sistema > Arion, só admin): { dias? } -> { success, dias, metricas, pendentes, sugestoes, correlation_id }; cada fonte é
//   { dados } ou { erro }; as medidas vêm cruas ({valor, amostra, motivo}) para o app dizer "sem dados"/"não medido".
// Modo "historico" (tela Arion): { limite? } -> { success, grupos, limite, conversas, conversas_ok, correlation_id }.
//   grupos = propostas/operações por correlation_id (rpc 201). conversas = texto da conversa dos últimos 30 dias do PRÓPRIO
//   usuário (rpc 202, tabela assistente_conversas), mais recentes primeiro por dia:
//   [{ dia: "AAAA-MM-DD", conversas: [{ correlation_id, origem: "web"|"voz", inicio,
//      mensagens: [{ papel: "usuario"|"arion", texto, criado_em }] }] }], no máximo 200 mensagens.
//   conversas_ok = false (e conversas = []) se a leitura falhou: o histórico de propostas segue válido.
// A conversa (fala + resposta do Arion, com nomes de passageiros: decisão do dono, sistema interno) é gravada a cada pedido
// de conversar e apagada após 30 dias; falha de gravação só gera o evento bot_aviso assistente_conversa_nao_gravada.
//
// Modos "excecoes" e "decidir_excecao" (Sistema > Arion, §3.2, só admin): { } -> { success, pendentes, decididas } e
//   { excecao_id, aprovar } -> { success, codigo, estado, replay, message } pela rpc_decidir_excecao_preco (194); o ator é o admin logado.
//
// Modo "registrar_replay" (Sistema > Bot > lições, só admin): { licao_id, relatorio } -> { success, codigo, veredito, liberado, motivo_texto, message,
//   correlation_id }. relatorio = objeto de ~/.simulador/relatorios/licao-<id>.json colado pelo dono (<= 256 KB); grava por
//   fn_licao_registrar_replay (service_role). O que o banco revalida e o que não: ver _shared/replayDaLicao.ts.
//
// Deploy: verify_jwt = true. Secrets: ANTHROPIC_API_KEY (+ os de sempre da Supabase).
// Teto de gasto: settings.assistant_budget = { usd_mensal } (padrão US$ 20).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { conversar, conversasDoUsuario, decidirProposta, gastoDoMes, gravarConversa, historicoDoUsuario, montarContexto, registrarUso, respostaDaDecisao } from "../_shared/assistente.ts";
import { lerCorrigeProposta, lerPedidoDeDecisao, lerPedidoDeHistorico } from "../_shared/assistenteDecidir.ts";
import { historicoValido } from "../_shared/assistentePuro.ts";
import { decidirExcecao, lerPedidoDeExcecao, montarListaDeExcecoes } from "../_shared/excecaoDePreco.ts";
import { lerDias, montarPainel } from "../_shared/painelDoArion.ts";
import { lerPedidoDeReplay, registrarReplay } from "../_shared/replayDaLicao.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { transcreverFala, transcricaoPropriaLigada } from "../_shared/transcricao.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const PAPEIS = ["admin", "atendente", "financeiro"];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ success: false, message: "Método não permitido." }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json({ success: false, message: "Sem autenticação." }, 401);
  const db = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: userData } = await db.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) return json({ success: false, message: "Sessão inválida." }, 401);
  const { data: perfil } = await db.from("users").select("role, somente_leitura").eq("id", userId).maybeSingle();
  if (perfil?.somente_leitura) return json({ success: false, message: "Login de demonstração: esta ação não está disponível." }, 403);
  const papel = String(perfil?.role ?? "");
  if (!PAPEIS.includes(papel)) return json({ success: false, message: "O assistente é para a equipe (admin, atendente ou financeiro)." }, 403);

  // biome-ignore lint/suspicious/noExplicitAny: corpo vindo do app
  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ success: false, message: "Pedido inválido." }, 400);
  }

  // fala gravada no app vira texto (issue #516): funciona no iPhone, onde o reconhecimento do navegador falha
  if (body?.modo === "transcrever") {
    const base64 = String(body?.audio ?? "");
    if (!transcricaoPropriaLigada()) return json({ success: false, message: "A transcrição de voz não está ligada." });
    // ~4 MB de áudio: 60 s gravados no celular ficam bem abaixo
    if (base64.length < 200 || base64.length > 5_600_000) return json({ success: false, message: "Não ouvi nada. Fale de novo." }, 400);
    const { gasto, teto } = await gastoDoMes();
    if (gasto >= teto) return json({ success: false, message: `O assistente atingiu o teto de gasto do mês (US$ ${teto}).` });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    } catch {
      return json({ success: false, message: "Áudio inválido." }, 400);
    }
    const tipo = String(body?.tipo ?? "audio/webm").slice(0, 60);
    const texto = await transcreverFala(new Blob([bytes], { type: tipo }), tipo);
    const segundos = Math.min(120, Math.max(1, Number(body?.segundos) || 1));
    await registrarUso(
      userId,
      "transcricao",
      { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      Math.round(segundos * 5) / 100000, // US$ 0,003 por minuto
      crypto.randomUUID(),
    );
    if (!texto) return json({ success: false, message: "Não entendi o áudio. Fale de novo, mais perto do celular." });
    return json({ success: true, texto });
  }

  // app antigo: ação vinda do navegador nunca executa
  if (body?.modo === "executar") return json({ success: false, message: "Atualize o app para confirmar propostas.", codigo: "ATUALIZE_O_APP" }, 400);

  const correlationId = crypto.randomUUID();

  // histórico da pessoa (tela Arion): lê no banco, não usa IA, não conta no teto de gasto
  if (body?.modo === "historico") {
    const pedido = lerPedidoDeHistorico(body);
    if (!pedido.ok) return json({ success: false, message: pedido.mensagem }, pedido.status);
    try {
      const h = await historicoDoUsuario(userId, pedido.limite);
      if (!h.ok) return json({ success: false, codigo: h.codigo, message: h.mensagem, correlation_id: correlationId });
      // conversas dos últimos 30 dias (#841, migração 202): falhar aqui não derruba o histórico de propostas
      const c = await conversasDoUsuario(userId).catch((err) => ({ ok: false as const, codigo: "FALHOU", mensagem: String(err).slice(0, 200) }));
      if (!c.ok) evento("bot_aviso", { aviso: "assistente_conversas_nao_lidas", correlation_id: correlationId, codigo: c.codigo });
      evento("assistente_historico", { correlation_id: correlationId, grupos: h.grupos.length, dias_de_conversa: c.ok ? c.por_dia.length : 0 });
      return json({ success: true, grupos: h.grupos, limite: h.limite, conversas: c.ok ? c.por_dia : [], conversas_ok: c.ok, correlation_id: correlationId });
    } catch (err) {
      evento("bot_erro", { etapa: "assistente_historico", correlation_id: correlationId, erro: String(err).slice(0, 300) });
      return json({ success: false, message: "Não consegui ler o histórico agora. Tente de novo em instantes." }, 500);
    }
  }

  // painel de desempenho (Sistema > Arion, plano 5.5): só admin, só leitura, sem IA e fora do teto de gasto. As RPCs 209/210 são só de
  // service_role; o ator verificado vai em p_actor e o banco confere admin de novo.
  if (body?.modo === "painel") {
    if (papel !== "admin") return json({ success: false, message: "Só o administrador vê o desempenho do Arion." }, 403);
    const painel = await montarPainel((rpc, args) => supabaseAdmin.rpc(rpc, args), userId, lerDias(body?.dias));
    evento("assistente_painel", { correlation_id: correlationId, dias: painel.dias, sugestoes: painel.sugestoes.length });
    return json({ ...painel, correlation_id: correlationId });
  }

  // exceção de preço (§3.2): admin vê as pendentes (valor oficial, pedido, justificativa, quem pediu) e aprova ou recusa
  if (body?.modo === "excecoes" || body?.modo === "decidir_excecao") {
    if (papel !== "admin") return json({ success: false, message: "Só o administrador decide exceção de preço." }, 403);
    if (body.modo === "decidir_excecao") {
      const pedido = lerPedidoDeExcecao(body);
      if (!pedido.ok) return json({ success: false, message: pedido.mensagem }, pedido.status);
      const r = await decidirExcecao((rpc, args) => supabaseAdmin.rpc(rpc, args), userId, pedido);
      evento("assistente_excecao_decidida", { correlation_id: correlationId, excecao_id: pedido.id, aprovar: pedido.aprovar, ok: r.success, codigo: r.codigo });
      return json({ ...r, correlation_id: correlationId });
    }
    const { data: linhas, error } = await supabaseAdmin
      .from("excecoes_de_preco")
      .select("id, estado, valor_oficial, valor_solicitado, justificativa, created_by, decidida_por, created_at, decidida_em")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      evento("bot_erro", { etapa: "assistente_excecoes", correlation_id: correlationId, erro: error.message.slice(0, 300) });
      return json({ success: false, message: "Não consegui ler as exceções de preço agora." }, 500);
    }
    const ids = [...new Set((linhas ?? []).flatMap((l) => [l.created_by, l.decidida_por]).filter(Boolean))];
    const { data: usuarios } = ids.length ? await supabaseAdmin.from("users").select("id, name").in("id", ids) : { data: [] };
    const nomes = Object.fromEntries((usuarios ?? []).map((u) => [u.id, u.name]));
    return json({ success: true, ...montarListaDeExcecoes(linhas ?? [], nomes), correlation_id: correlationId });
  }

  // replay de lição (plano 4.4): o dono cola o relatório do simulador; o agente nunca grava em produção
  if (body?.modo === "registrar_replay") {
    if (papel !== "admin") return json({ success: false, message: "Só o administrador registra o replay de uma lição." }, 403);
    const pedido = lerPedidoDeReplay(body);
    if (!pedido.ok) return json({ success: false, message: pedido.mensagem }, pedido.status);
    const r = await registrarReplay((rpc, args) => supabaseAdmin.rpc(rpc, args), pedido.licaoId, pedido.relatorio);
    evento("assistente_replay_registrado", { correlation_id: correlationId, ator: userId, licao_id: pedido.licaoId, ok: r.success, veredito: r.veredito, codigo: r.codigo });
    return json({ ...r, correlation_id: correlationId });
  }

  try {
    const ctx = await montarContexto(db, userId, papel, { origem: "web", correlationId });

    if (body?.modo === "decidir") {
      const pedido = lerPedidoDeDecisao(body);
      if (!pedido.ok) return json({ success: false, message: pedido.mensagem }, pedido.status);
      const r = await decidirProposta(pedido.propostaId, pedido.decisao, ctx);
      return json({
        success: r.ok,
        message: r.mensagem,
        codigo: r.codigo,
        estado: r.estado,
        replay: r.replay,
        correlation_id: correlationId,
        resposta: respostaDaDecisao(r, pedido.propostaId, ctx),
      });
    }

    const historico = historicoValido(body?.mensagens);
    if (!historico.length) return json({ success: false, message: "Escreva o pedido." }, 400);
    const corrige = lerCorrigeProposta(body);
    if (!corrige.ok) return json({ success: false, message: corrige.mensagem }, corrige.status);
    ctx.corrigePropostaId = corrige.id;
    const { gasto, teto } = await gastoDoMes();
    if (gasto >= teto) {
      evento("assistente_teto", { correlation_id: correlationId, gasto, teto });
      return json({
        success: false,
        message: `O assistente atingiu o teto de gasto do mês (US$ ${teto}). Use a Agenda normalmente; o dono pode aumentar o teto na aba Sistema.`,
      });
    }
    const inicio = Date.now();
    const r = await conversar(historico, ctx);
    await registrarUso(userId, r.modelo, r.uso, r.custo, correlationId);
    // a conversa fica 30 dias, só para o próprio usuário; falha de gravação nunca derruba a resposta
    await gravarConversa(userId, "web", correlationId, historico[historico.length - 1]?.texto ?? "", r.texto);
    evento("assistente_pedido", { correlation_id: correlationId, papel, modelo: r.modelo, acoes: r.acoes.length, custo: r.custo, ms: Date.now() - inicio });
    return json({ success: true, texto: r.texto, acoes: r.acoes, substituidas: r.substituidas, correcoes: r.correcoes, modelo: r.modelo, correlation_id: correlationId, rotas: r.rotas, resposta: r.resposta });
  } catch (err) {
    evento("bot_erro", { etapa: "assistente", correlation_id: correlationId, erro: String(err).slice(0, 300) });
    return json({ success: false, message: "O assistente não conseguiu responder agora. Tente de novo em instantes." }, 500);
  }
});
