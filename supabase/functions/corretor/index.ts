// supabase/functions/corretor/index.ts
//
// Corretor automático de reservas (issue #841). A rotina do Claude (nuvem) lê a fila e manda a
// decisão aqui com a chave da rotina no cabeçalho x-rotina. Esta função NÃO confia no JSON: valida,
// confere a prova literal na mensagem citada (corretorPuro) e só então chama a RPC transacional.
// Modo sombra (settings.corretor.modo): a RPC roda e desfaz. Deploy: verify_jwt = false.
// Contrato do banco (migrações 217–219): fn_corretor_fila, fn_corretor_corrigir, fn_corretor_pode_agir.
// Nunca loga texto de conversa nem dado de passageiro: só ids curtos e códigos.

import { acharPonto, valorDoPedido } from "../_shared/agenteFerramentas.ts";
import {
  chaveDaDecisao,
  contextoDaFila,
  decidirDoCorretor,
  type DecisaoDoCorretor,
  logDaDecisao,
  type PedidoDoCorretor,
  validarPedidoDoCorretor,
} from "../_shared/corretorPuro.ts";
import { perguntaAoCliente } from "../_shared/rascunhoPuro.ts";
import { avisarCliente, avisarTexto } from "../_shared/revisor.ts";
import type { ReservaRevisada } from "../_shared/revisaoPura.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

type Linha = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o));

/** Data e hora em São Luís (UTC-3, sem horário de verão). */
function agoraEmSaoLuis(): { hoje: string; horaAgora: string } {
  const t = new Date(Date.now() - 3 * 3600_000).toISOString();
  return { hoje: t.slice(0, 10), horaAgora: t.slice(11, 16) };
}

/** Preço de tabela com os dados JÁ corrigidos; o modelo nunca decide preço. null = sem preço (não mexe no valor). */
async function precoDeTabela(r: ReservaRevisada, c: NonNullable<DecisaoDoCorretor["correcao"]>): Promise<number | null> {
  const direcao = c.sentido ?? r.direcao;
  const { data: pontos } = await supabaseAdmin.from("route_points").select("*").eq("direction", direcao).is("deleted_at", null);
  const ponto = acharPonto((pontos ?? []) as Linha[], c.ponto ?? r.ponto ?? "");
  if (!ponto) return null;
  const v = await valorDoPedido(ponto, {
    bairro: "bairro" in c ? c.bairro ?? null : r.bairro,
    endereco: "embarque" in c ? c.embarque ?? null : r.embarque,
    desembarque: ("desembarque" in c ? c.desembarque : r.desembarque) ?? "",
  });
  return v.ok && !v.incerto ? v.preco : null;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Método não permitido.", { status: 405 });
  const chave = req.headers.get("x-rotina") ?? "";
  const { data: autorizada } = await supabaseAdmin.rpc("fn_rotina_autorizada", { p_nome: "corretor", p_token: chave });
  if (!chave || autorizada !== true) return json({ success: false, message: "Não autorizado." }, 401);

  const corpo = await req.json().catch(() => ({}));
  const v = validarPedidoDoCorretor(corpo);
  if (!v.ok) {
    log({ evento: "corretor_recusou", codigo: v.codigo });
    return json({ success: false, estado: "recusada", codigo: v.codigo, detalhe: v.detalhe });
  }
  const pedido: PedidoDoCorretor = v.pedido;
  const simular = corpo?.simular === true;

  try {
    const { data: cfg } = await supabaseAdmin.from("settings").select("value").eq("key", "corretor").maybeSingle();
    const { data: fila } = await supabaseAdmin.rpc("fn_corretor_fila", { p_token: chave, p_limite: 20 });
    const item = ((Array.isArray(fila) ? fila : (fila as Linha | null)?.itens ?? []) as Linha[]).find(
      (i) => String((i.reserva as Linha | undefined)?.id) === pedido.reservation_id,
    );
    if (!item) return json({ success: false, estado: "recusada", codigo: "FORA_DA_FILA" });

    const agora = agoraEmSaoLuis();
    const ctx = contextoDaFila(item, (cfg?.value ?? null) as Linha | null, agora);
    // a versão que a rotina viu tem de ser a de agora (a reserva pode ter mudado)
    if (String((item.reserva as Linha).versao ?? "") !== pedido.versao) {
      log({ evento: "corretor_recusou", reserva: pedido.reservation_id.slice(0, 8), codigo: "RESERVA_MUDOU" });
      return json({ success: false, estado: "recusada", codigo: "RESERVA_MUDOU" });
    }
    const dec = decidirDoCorretor(pedido, ctx);
    log(logDaDecisao(pedido, dec));
    const resposta = (estado: string, extra: Linha = {}) => json({ success: estado !== "recusada", estado, codigo: dec.codigo, parar: dec.parar === true, ...extra });

    if (dec.estado === "recusar") return resposta("recusada");
    if (dec.estado === "registrar" || dec.estado === "esperar") return resposta("registrar_na_rotina");
    if (simular) return resposta("simulada", { decisao: dec.estado });

    const chatwoot = Number((item.reserva as Linha).chatwoot_conversation_id) || null;
    const conversationId = (item.reserva as Linha).conversation_id ?? null;
    const base = { chave: chaveDaDecisao(pedido), reservation_id: pedido.reservation_id, versao: pedido.versao, causa: pedido.causa, modulo: pedido.modulo, correlation_id: pedido.correlation_id };

    if (pedido.acao === "perguntar") {
      const emSombra = dec.estado === "sombra";
      const q = perguntaAoCliente([pedido.codigo ?? ""], [], null);
      let enviada = false;
      if (!emSombra && q && chatwoot) {
        const { data: pode } = await supabaseAdmin.rpc("fn_corretor_pode_agir", { p_conversation_id: conversationId, p_reservation_id: pedido.reservation_id, p_campos: [], p_hora_da_prova: null });
        if (pode === true || (pode as Linha | null)?.pode === true) enviada = await avisarTexto(chatwoot, q.texto);
      }
      await supabaseAdmin.from("corretor_decisoes").upsert(
        { ...base, acao: "perguntar", estado: enviada ? "perguntada" : emSombra ? "sombra" : "recusada", motivo: pedido.codigo, codigo_recusa: enviada || emSombra ? null : "NAO_ENVIADA" },
        { onConflict: "chave", ignoreDuplicates: true },
      );
      log({ evento: "corretor_perguntou", reserva: pedido.reservation_id.slice(0, 8), codigo: pedido.codigo, enviada, sombra: emSombra });
      return resposta(enviada ? "perguntada" : emSombra ? "sombra" : "recusada");
    }

    const correcao = dec.correcao!;
    const reservaAtual = ctx.reserva;
    const { data: r, error } = await supabaseAdmin.rpc("fn_corretor_corrigir", {
      p_pedido: {
        ...base,
        correcao,
        achados: pedido.achados,
        categorias: dec.categorias,
        modo: dec.estado === "sombra" ? "sombra" : "aplicar",
        aviso_necessario: dec.aviso,
        preco_tabela: await precoDeTabela(reservaAtual, correcao),
        antes: (item.reserva as Linha).antes ?? null,
      },
    });
    if (error) throw new Error(error.message);
    const res = (r ?? {}) as Linha;
    if (res.success === false) {
      log({ evento: "corretor_recusou", reserva: pedido.reservation_id.slice(0, 8), codigo: res.codigo });
      return json({ success: false, estado: "recusada", codigo: res.codigo ?? "RECUSADA_NO_BANCO" });
    }
    // aviso depois do commit (AGENTS §8): falha no aviso não desfaz a correção
    let aviso = "nao_precisa";
    if (res.estado === "aplicada" && res.replay !== true && res.aviso_necessario !== false && dec.aviso === "necessario" && chatwoot) {
      const outras = ((item.outras ?? []) as ReservaRevisada[]).filter((o) => o.id !== reservaAtual.id);
      const depois: ReservaRevisada = {
        ...reservaAtual,
        data: correcao.data ?? reservaAtual.data,
        direcao: correcao.sentido ?? reservaAtual.direcao,
        ponto: correcao.ponto ?? reservaAtual.ponto,
        quantidade: correcao.quantidade ?? reservaAtual.quantidade,
        ...("bairro" in correcao ? { bairro: correcao.bairro ?? null } : {}),
        ...("embarque" in correcao ? { embarque: correcao.embarque ?? null } : {}),
        ...("desembarque" in correcao ? { desembarque: correcao.desembarque ?? null } : {}),
      };
      aviso = await avisarCliente(chatwoot, [depois, ...outras], null, agora.hoje).then(() => "enviado").catch(() => "falhou");
      if (aviso === "falhou") log({ evento: "bot_erro", etapa: "corretor_aviso", reserva: pedido.reservation_id.slice(0, 8) });
    }
    log({ evento: "corretor_aplicou", reserva: pedido.reservation_id.slice(0, 8), estado: res.estado, aviso, replay: res.replay === true });
    return json({ success: true, estado: res.estado, codigo: dec.codigo, aviso, replay: res.replay === true, parar: false });
  } catch (err) {
    log({ evento: "bot_erro", etapa: "corretor", erro: String(err).slice(0, 300) });
    return json({ success: false, estado: "recusada", codigo: "ERRO_INTERNO" }, 500);
  }
});
