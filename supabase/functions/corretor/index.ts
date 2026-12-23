// supabase/functions/corretor/index.ts
//
// Corretor automático de reservas (issue #841). A rotina do Claude (nuvem) lê a fila e manda a decisão aqui com a
// chave da rotina no cabeçalho x-rotina. Esta função NÃO confia no JSON: valida, confere a prova literal na mensagem
// citada (corretorPuro) e só então chama fn_corretor_corrigir (218), que confere tudo de novo no banco, respeita a
// equipe, o limite do dia e o modo sombra. O aviso ao cliente nasce como tarefa 'comunicacao' aguardando liberação:
// só é enviado com settings.corretor.aviso_liberado = true, e então resolvido por fn_corretor_aviso_resolver.
// Deploy: verify_jwt = false. Nunca loga texto de conversa nem dado de passageiro: só ids curtos e códigos.

import { acharPonto, valorDoPedido } from "../_shared/agenteFerramentas.ts";
import {
  contextoDaFila,
  decidirDoCorretor,
  interpretarRespostaDoBanco,
  logDaDecisao,
  mesmoInstante,
  pedidoParaOBanco,
  validarPedidoDoCorretor,
} from "../_shared/corretorPuro.ts";
import { avisarCliente, conversaDoCliente, reservasDoCliente } from "../_shared/revisor.ts";
import type { ReservaRevisada } from "../_shared/revisaoPura.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

type Linha = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Data e hora em São Luís (UTC-3, sem horário de verão). */
function agoraEmSaoLuis(): { hoje: string; horaAgora: string } {
  const t = new Date(Date.now() - 3 * 3600_000).toISOString();
  return { hoje: t.slice(0, 10), horaAgora: t.slice(11, 16) };
}

/** Preço de tabela com os dados JÁ corrigidos; o modelo nunca decide preço. null = sem preço (o banco acrescenta "valor" em a_confirmar). */
async function precoDeTabela(r: ReservaRevisada, c: Record<string, unknown>): Promise<number | null> {
  try {
    const direcao = (c.sentido as string | undefined) ?? r.direcao;
    const { data: pontos } = await supabaseAdmin.from("route_points").select("*").eq("direction", direcao).is("deleted_at", null);
    const ponto = acharPonto((pontos ?? []) as Linha[], (c.ponto as string | undefined) ?? r.ponto ?? "");
    if (!ponto) return null;
    const v = await valorDoPedido(ponto, {
      bairro: "bairro" in c ? (c.bairro as string | null) : r.bairro,
      endereco: "embarque" in c ? (c.embarque as string | null) : r.embarque,
      desembarque: (("desembarque" in c ? (c.desembarque as string | null) : r.desembarque) ?? ""),
    });
    return v.ok && !v.incerto ? v.preco : null;
  } catch {
    return null;
  }
}

/** Aviso liberado pelo dono: manda o resumo de atualização (texto já autorizado do revisor) e resolve a tarefa. */
async function enviarAviso(chave: string, decisaoId: string, reservationId: string, hoje: string): Promise<string> {
  const resolver = async (desfecho: string) => {
    await supabaseAdmin.rpc("fn_corretor_aviso_resolver", { p_token: chave, p_decisao_id: decisaoId, p_desfecho: desfecho });
    return desfecho;
  };
  try {
    const { data: conf } = await supabaseAdmin.from("settings").select("value").eq("key", "agendado_confirmacao").maybeSingle();
    if (conf?.value?.ativo === false) return await resolver("desligado");
    const { data: res } = await supabaseAdmin.from("reservations").select("customer_id, customers(phone)").eq("id", reservationId).maybeSingle();
    // deno-lint-ignore no-explicit-any
    const telefone = String((res as any)?.customers?.phone ?? "");
    const conversa = telefone ? await conversaDoCliente(telefone) : null;
    if (!res || !conversa?.chatwoot) return await resolver("falhou");
    const reservas = await reservasDoCliente(String(res.customer_id), hoje, null);
    await avisarCliente(conversa.chatwoot, reservas, null, hoje);
    return await resolver("enviado");
  } catch (err) {
    log({ evento: "bot_erro", etapa: "corretor_aviso", reserva: reservationId.slice(0, 8), erro: String(err).slice(0, 200) });
    return await resolver("falhou").catch(() => "falhou");
  }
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
  const pedido = v.pedido;
  const simular = corpo?.simular === true;
  const curta = pedido.reservation_id.slice(0, 8);
  const correlation = pedido.correlation_id && UUID.test(pedido.correlation_id) ? pedido.correlation_id : null;

  try {
    const { data: cfg } = await supabaseAdmin.from("settings").select("value").eq("key", "corretor").maybeSingle();
    const { data: fila, error: erroFila } = await supabaseAdmin.rpc("fn_corretor_fila", { p_token: chave, p_limite: 20 });
    if (erroFila) throw new Error(erroFila.message);
    const item = ((fila ?? []) as Linha[]).find((i) => String(i.reservation_id) === pedido.reservation_id);
    if (!item) return json({ success: false, estado: "recusada", codigo: "FORA_DA_FILA" });
    if (!mesmoInstante(item.versao, pedido.versao)) {
      log({ evento: "corretor_recusou", reserva: curta, codigo: "RESERVA_MUDOU" });
      return json({ success: false, estado: "recusada", codigo: "RESERVA_MUDOU" });
    }

    const agora = agoraEmSaoLuis();
    const ctx = contextoDaFila(item, (cfg?.value ?? null) as Linha | null, agora);
    const dec = decidirDoCorretor(pedido, ctx);
    log(logDaDecisao(pedido, dec));
    const parar = dec.codigo === "DESLIGADO";

    const registrarNoBanco = async (acao: "registrar" | "esperar", motivo: string | null, codigo: string) => {
      const { data } = await supabaseAdmin.rpc("fn_corretor_registrar", {
        p_token: chave, p_reservation_id: pedido.reservation_id, p_versao: pedido.versao, p_acao: acao, p_motivo: motivo,
        p_causa: pedido.causa, p_modulo: pedido.modulo, p_nota: `corretor: ${codigo}`, p_correlation_id: correlation,
      });
      return (data ?? {}) as Linha;
    };

    if (dec.estado === "recusar") return json({ success: false, estado: "recusada", codigo: dec.codigo, parar });
    if (dec.estado === "registrar") {
      if (simular) return json({ success: true, estado: "simulada", decisao: "registrar", codigo: dec.codigo, motivo: dec.motivo });
      const r = await registrarNoBanco("registrar", dec.motivo ?? null, dec.codigo);
      return json({ success: r.success === true, estado: "registrada", codigo: dec.codigo, parar: false });
    }
    // O banco não tem RPC para gravar a pergunta (ja_perguntado nasce dela): sem registro a pergunta repetiria. Não envia.
    if (dec.estado === "perguntar") {
      log({ evento: "corretor_perguntou", reserva: curta, codigo: pedido.codigo, enviada: false, motivo: "SEM_RPC_DE_PERGUNTA" });
      return json({ success: false, estado: "recusada", codigo: "PERGUNTA_INDISPONIVEL", parar: false });
    }
    if (simular) return json({ success: true, estado: "simulada", decisao: "corrigir", codigo: dec.codigo, aviso: dec.aviso });

    const preco = await precoDeTabela(ctx.reserva, dec.correcao as unknown as Record<string, unknown>);
    const { data: r, error } = await supabaseAdmin.rpc("fn_corretor_corrigir", { p_pedido: pedidoParaOBanco(pedido, preco) });
    if (error) throw new Error(error.message);
    const res = (r ?? {}) as Linha;
    const seguinte = interpretarRespostaDoBanco(res);
    if (seguinte.acao === "registrar" || seguinte.acao === "esperar") {
      await registrarNoBanco(seguinte.acao, seguinte.motivo ?? null, seguinte.codigo);
    }
    if (res.success !== true) {
      log({ evento: "corretor_recusou", reserva: curta, codigo: seguinte.codigo, acao: seguinte.acao });
      return json({ success: false, estado: "recusada", codigo: seguinte.codigo, parar: seguinte.acao === "parar" });
    }
    // aviso depois do commit (AGENTS §8): só com liberação do dono; falha não desfaz a correção
    let aviso = res.aviso_necessario === true ? "aguardando_liberacao" : "nao_precisa";
    if (res.estado === "aplicada" && res.replay !== true && res.aviso_necessario === true && cfg?.value?.aviso_liberado === true) {
      aviso = await enviarAviso(chave, String(res.decisao_id), pedido.reservation_id, agora.hoje);
    }
    log({ evento: "corretor_aplicou", reserva: curta, estado: res.estado, aviso, replay: res.replay === true });
    return json({ success: true, estado: res.estado, codigo: res.codigo, aviso, replay: res.replay === true, parar: false });
  } catch (err) {
    log({ evento: "bot_erro", etapa: "corretor", reserva: curta, erro: String(err).slice(0, 300) });
    return json({ success: false, estado: "recusada", codigo: "ERRO_INTERNO" }, 500);
  }
});
