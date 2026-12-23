// supabase/functions/_shared/whatsappService.ts
//
// Esta é a camada pedida explicitamente: "criar uma camada de serviço
// chamada whatsappService". Regras que este arquivo segue à risca:
//
//   1) NUNCA responde preço, horário, vaga ou status de pagamento sem
//      antes ter lido isso de uma tabela/view do banco nesta mesma
//      chamada. Não há nenhum valor "chumbado" no código.
//   2) NUNCA confirma pagamento sozinho — no máximo registra que um
//      comprovante foi recebido (proof_received=true), o que é
//      diferente de status='pago' (isso continua sendo decisão humana,
//      do papel financeiro, dentro do painel).
//   3) Toda ação que MUDA dado (criar/confirmar/cancelar/mover reserva,
//      transferir para humano) grava em audit_logs com o usuário de
//      sistema "Bot WhatsApp" — nunca some sem rastro.
//   4) Antes de qualquer ação que muda dado, checa o modo de
//      atendimento efetivo da conversa. Se estiver em HUMANO, a função
//      lança WhatsappServiceError e a ação não acontece.

import { replayConfere } from "./chaveDaReserva.ts";
import { getBotContext } from "./botContext.ts";
import { semLogradouros } from "./grafia.ts";
import { chatwootClient } from "./chatwootClient.ts";
import { comRegistro } from "./operacoes.ts";
import { chaveDaOperacao } from "./operacaoPura.ts";
import { dadosDaCriacao } from "./dadosDaOperacaoPura.ts";
import { acharOuCriar, type Resultado } from "./conversaPura.ts";
import { reivindicar, type Reivindicacao } from "./idempotenciaPura.ts";
import { codigoDaRecusa, recusaDaRpc } from "./resultadoPuro.ts";
import { precoParaGravar } from "./precoDaReservaPura.ts";
import { variantesTelefone } from "./telefone.ts";
import { supabaseAdmin, getBotUserId } from "./supabaseAdmin.ts";

export class WhatsappServiceError extends Error {
  code: string;
  constructor(message: string, code = "WHATSAPP_SERVICE_ERROR") {
    super(message);
    this.name = "WhatsappServiceError";
    this.code = code;
  }
}

/** minúsculas + sem acento, para comparar cidade em texto livre (issue #6). */
function semAcento(s?: string | null): string {
  return (s ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

const CIDADES_INTERMEDIARIAS_FALLBACK = [
  "bacabeira", "santa rita", "entroncamento", "colombo", "miranda", "matoes",
];

/**
 * Modo sombra: o bot roda o roteiro inteiro, mas nada é gravado no negócio
 * (reserva, cancelamento, comprovante, transferência) — o que ele FARIA vira
 * nota privada no Chatwoot, pra o dono conferir antes de ligar o automático.
 */
function emSombra(): boolean {
  return getBotContext()?.shadow === true;
}

async function notaSombra(texto: string) {
  const ctx = getBotContext();
  if (!ctx) return;
  try {
    await chatwootClient.postMessage(ctx.chatwootConversationId, `${ctx.teste ? "🧪 [TESTE]" : "🤖 [SOMBRA]"} ${texto}`, { private: true });
  } catch (err) {
    console.error("Falha ao registrar nota do modo sombra:", err);
  }
}

async function logAiAction(entityTable: string, entityId: string | null, action: string, afterData: unknown) {
  const botId = await getBotUserId();
  // A operação já está gravada: falha de auditoria é evento nomeado, nunca derruba o fluxo.
  try {
    const { error } = await supabaseAdmin.from("audit_logs").insert({
      entity_table: entityTable,
      entity_id: entityId,
      action,
      after_data: afterData,
      performed_by: botId,
    });
    if (error) console.error(JSON.stringify({ evento: "bot_erro", etapa: "auditoria", erro: String(error.message ?? error).slice(0, 300) }));
  } catch (err) {
    console.error(JSON.stringify({ evento: "bot_erro", etapa: "auditoria", erro: String(err).slice(0, 300) }));
  }
}

/** Lança erro se a conversa estiver em modo HUMANO — chamar isso no início de toda ação que muda dado. */
async function assertAiIsAllowedToAct(conversationId: string) {
  const { data, error } = await supabaseAdmin.rpc("fn_effective_attendance_mode", { p_conversation_id: conversationId });
  if (error) throw new WhatsappServiceError(`Falha ao checar modo de atendimento: ${error.message}`);
  if (data !== "ia") {
    throw new WhatsappServiceError("Conversa está em atendimento humano — a IA não pode agir aqui.", "HUMAN_MODE_ACTIVE");
  }
}

/**
 * Avisa a equipe pela aba Pendências + sino (database/32). O destinatário aqui
 * é a EQUIPE, não o cliente — por isso rpc_open_support_ticket, não um envio
 * de WhatsApp (a tabela `notifications` é fila de saída pro cliente; um
 * registro sem customer_id ali nunca teria telefone pra mandar).
 */
async function abrirPendenciaDeAtendimento(
  conversationId: string,
  reason: string,
  assunto = "Cliente pediu atendente no WhatsApp",
) {
  const { data: conversation } = await supabaseAdmin
    .from("whatsapp_conversations")
    .select("phone, customer_id")
    .eq("id", conversationId)
    .maybeSingle();
  const { error } = await supabaseAdmin.rpc("rpc_open_support_ticket", {
    p_subject: assunto,
    p_detail: reason,
    p_phone: conversation?.phone ?? null,
    p_customer_id: conversation?.customer_id ?? null,
    p_source: "whatsapp",
    p_meta: {
      conversation_id: conversationId,
      chatwoot_conversation_id: getBotContext()?.chatwootConversationId ?? null,
    },
  });
  if (error) console.error("Falha ao abrir pendência de atendimento:", error.message);
}

export const whatsappService = {
  // =====================================================================
  // 1) recebimento / log de mensagens
  // =====================================================================
  async resolveConversation(phone: string) {
    // busca com erro não vira "não existe", e quem perde a corrida usa a conversa existente (issue #280)
    try {
      return await acharOuCriar(
        // biome-ignore lint/suspicious/noExplicitAny: linha da tabela, usada solta pelo motor
        async (): Promise<Resultado<any>> =>
          await supabaseAdmin.from("whatsapp_conversations").select("*").eq("phone", phone).is("deleted_at", null).maybeSingle(),
        // biome-ignore lint/suspicious/noExplicitAny: idem
        async (): Promise<Resultado<any>> =>
          await supabaseAdmin.from("whatsapp_conversations").insert({ phone, state: { step: "idle" } }).select().single(),
        { avisar: (aviso, erro) => console.log(JSON.stringify({ evento: "bot_aviso", aviso, erro: erro.slice(0, 200) })) },
      );
    } catch (err) {
      throw new WhatsappServiceError(String(err instanceof Error ? err.message : err));
    }
  },

  async logMessage(conversationId: string, direction: "inbound" | "outbound", payload: {
    waMessageId?: string; type?: string; content: unknown; intent?: string;
  }) {
    await supabaseAdmin.from("whatsapp_messages").insert({
      conversation_id: conversationId,
      wa_message_id: payload.waMessageId ?? null,
      direction,
      message_type: payload.type ?? "text",
      content: payload.content,
      intent_detected: payload.intent ?? null,
    });
    await supabaseAdmin.from("whatsapp_conversations").update({
      [direction === "inbound" ? "last_inbound_at" : "last_outbound_at"]: new Date().toISOString(),
    }).eq("id", conversationId);
  },

  async updateConversationState(conversationId: string, state: Record<string, unknown>) {
    await supabaseAdmin.from("whatsapp_conversations").update({ state }).eq("id", conversationId);
  },

  /** Reivindica a mensagem de entrada no banco (insert atômico): 'novo' | 'processado' | 'desconhecido'. */
  reivindicarMensagem(conversationId: string, waMessageId: string, type: string, content: unknown): Promise<Reivindicacao> {
    return reivindicar(() => supabaseAdmin.rpc("fn_reivindicar_mensagem", {
      p_conversation_id: conversationId, p_wa_message_id: waMessageId ?? "", p_type: type, p_content: content,
    }));
  },

  /** Marca o desfecho da mensagem. Melhor esforço: NUNCA lança; falha vira evento bot_erro 'processamento'. */
  async concluirMensagem(waMessageId: string, estado: string, erro: string | null): Promise<void> {
    try {
      const { error } = await supabaseAdmin.rpc("fn_mensagem_concluir", { p_wa_message_id: waMessageId ?? "", p_estado: estado, p_erro: erro });
      if (error) console.error(JSON.stringify({ evento: "bot_erro", etapa: "processamento", erro: String(error.message ?? error).slice(0, 200) }));
    } catch (err) {
      console.error(JSON.stringify({ evento: "bot_erro", etapa: "processamento", erro: String(err).slice(0, 200) }));
    }
  },

  // =====================================================================
  // 2) identificação do cliente pelo telefone
  // =====================================================================
  async identifyCustomer(phone: string) {
    const formas = variantesTelefone(phone).join(",");
    const { data } = await supabaseAdmin
      .from("customers")
      .select("*")
      // o passageiro pode escrever do número secundário (customers.phone_secondary)
      .or(`phone.in.(${formas}),phone_secondary.in.(${formas})`)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    return data ?? null; // null = cliente novo, ainda não cadastrado
  },

  // =====================================================================
  // 3) consulta de disponibilidade — SEMPRE lida do banco, nunca estimada
  // =====================================================================
  async checkAvailability(tripDate: string, direction: "ida" | "volta") {
    const { data, error } = await supabaseAdmin
      .from("v_trip_occupancy")
      .select("*")
      .eq("trip_date", tripDate)
      .eq("direction", direction)
      .maybeSingle();
    if (error) throw new WhatsappServiceError(`Falha ao consultar disponibilidade: ${error.message}`);
    // o que o bot SOZINHO pode vender (issue #502): vendas fechadas = 0; veículo do dia não confirmado = até
    // settings.bot_autonomia.lugares_sem_confirmacao. Sem essa resposta, não vende (a trava do banco é a mesma)
    const { data: doBot, error: erroBot } = await supabaseAdmin.rpc("fn_vagas_para_o_bot", { p_trip_date: tripDate, p_direction: direction });
    if (erroBot || !doBot) throw new WhatsappServiceError(`Falha ao consultar as vagas do bot: ${erroBot?.message ?? "sem resposta"}`);
    const vagas = { capacity: doBot.capacity ?? null, available: doBot.available ?? null };
    if (!data) return { trip_date: tripDate, direction, occupied: 0, boarded: 0, ...vagas };
    return { ...data, ...vagas };
  },

  /** Pontos de embarque configurados de verdade (nunca uma lista fixa no código do bot). */
  async listRoutePoints(direction: "ida" | "volta") {
    const { data, error } = await supabaseAdmin
      .from("route_points")
      .select("*")
      .eq("direction", direction)
      .is("deleted_at", null)
      .order("display_order");
    if (error) throw new WhatsappServiceError(`Falha ao consultar pontos: ${error.message}`);
    return data;
  },

  /** Locais de DESEMBARQUE (dropoff_areas) — a outra metade do que listRoutePoints devolve (embarque). */
  async listDropoffAreas(direction: "ida" | "volta") {
    const { data, error } = await supabaseAdmin
      .from("dropoff_areas")
      .select("code, label")
      .eq("direction", direction)
      .eq("active", true)
      .is("deleted_at", null)
      .order("sort_order");
    if (error) throw new WhatsappServiceError(`Falha ao consultar locais de desembarque: ${error.message}`);
    return data ?? [];
  },

  /** Preço de "Buscar em Casa" por bairro — se não achar, retorna null e quem chama deve transferir para humano. */
  async getNeighborhoodPrice(neighborhood: string) {
    const { data } = await supabaseAdmin
      .from("neighborhood_pricing")
      .select("price")
      .ilike("neighborhood", neighborhood.trim())
      .maybeSingle();
    return data?.price ?? null;
  },

  // =====================================================================
  // 4) criação de reserva
  // =====================================================================
  async createReservation(conversationId: string, payload: Record<string, unknown>) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Criaria a reserva: ${JSON.stringify(payload)}`);
      return { success: true, reservation_id: "sombra", status: payload.status ?? "confirmada", message: "sombra" };
    }
    const botId = await getBotUserId();

    // Cliente já cadastrado (com ou sem o nono dígito): reusa o telefone dele
    // em vez de criar um segundo cadastro com a forma que o WhatsApp entregou.
    const existente = await this.identifyCustomer(String(payload.customerPhone ?? ""));

    const preco = precoParaGravar(payload.unitPrice as number | null | undefined, payload.type as string | undefined, payload.extraData as Record<string, unknown> | undefined);
    const args = {
      p_trip_date: payload.tripDate,
      p_direction: payload.direction,
      p_customer_name: payload.customerName,
      p_customer_phone: existente?.phone ?? payload.customerPhone,
      p_type: payload.type ?? "passagem",
      p_route_point_code: payload.routePointCode ?? null,
      p_quantity: payload.quantity ?? 1,
      // preço vazio nunca vira R$ 0: passagem grava nulo + a_confirmar (como a 197); encomenda segue 0
      p_unit_price: preco.p_unit_price,
      p_payment_method: payload.paymentMethod ?? "dinheiro",
      p_pickup_neighborhood: payload.pickupNeighborhood ?? null,
      p_pickup_detail: payload.pickupDetail ?? null,
      p_street: payload.street ?? null,
      p_reference_point: payload.referencePoint ?? null,
      p_dropoff_location: payload.dropoffLocation ?? null,
      p_dropoff_area: payload.dropoffArea ?? null,
      p_pending_reason: payload.pendingReason ?? null,
      p_status: payload.status ?? "confirmada",
      p_extra_data: preco.p_extra_data,
      p_whatsapp_source_message_id: payload.waMessageId ?? null,
      p_created_by: botId,
    };
    // Arion (origem 'agente'): a trava do banco (conversa com ele, equipe calada) e a criação na mesma transação
    const doAgente = (payload.extraData as { origem?: string } | undefined)?.origem === "agente";
    const gravar = async () => {
    const { data, error } = doAgente
      ? await supabaseAdmin.rpc("rpc_bot_criar_reserva", { p_conversation_id: conversationId, p_args: args })
      : await supabaseAdmin.rpc("rpc_create_reservation", args);
    if (error) throw new WhatsappServiceError(`Falha ao criar reserva: ${error.message}`);
    if (data?.code === "BOT_NAO_PODE_AGIR") throw new WhatsappServiceError(data.message ?? "O bot não pode agir nesta conversa.", "BOT_BLOQUEADO");
    if (data?.code === "RESERVA_DUPLICADA") throw new WhatsappServiceError("Já existe reserva ativa dessa pessoa nessa viagem.", "RESERVA_DUPLICADA");
    if (!data?.success) throw new WhatsappServiceError(data?.message ?? "Reserva recusada.", "RESERVATION_REJECTED");
    // replay da chave: a reserva devolvida tem de ser da MESMA viagem pedida, senão nunca diga que deu certo
    if (data.message === "idempotent_replay") {
      const { data: devolvida } = await supabaseAdmin
        .from("reservations")
        .select("id, trip:trips(trip_date, direction)")
        .eq("id", data.reservation_id)
        .maybeSingle();
      if (!replayConfere(devolvida as never, String(payload.tripDate), String(payload.direction))) {
        throw new WhatsappServiceError("A chave da reserva já foi usada por outra viagem; a reserva pedida não foi criada.", "RESERVATION_REJECTED");
      }
    }
    return data;
    };
    // Só o Arion registra/verifica a operação (a chave é a da reserva); o resto segue como era.
    const data = doAgente && typeof payload.waMessageId === "string"
      ? await comRegistro(
        {
          chave: payload.waMessageId,
          conversationId,
          acao: "criar",
          dados: dadosDaCriacao(args),
          pedido: {
            trip_date: String(payload.tripDate),
            direction: String(payload.direction),
            quantity: Number(payload.quantity ?? 1),
            ponto: payload.routePointCode ? String(payload.routePointCode) : null,
            status: payload.status === "pendente" || payload.status === "confirmada" ? payload.status : null,
          },
        },
        gravar,
        (d) => d?.reservation_id,
      )
      : await gravar();

    await logAiAction("reservations", data.reservation_id, "create", { origem: "whatsapp", ...payload });
    return data;
  },

  // =====================================================================
  // 4b) cidades intermediárias (issue #6) — o texto livre de embarque/
  //     desembarque menciona uma cidade da rota onde não paramos?
  //     Fonte: settings.intermediate_cities (fallback = lista fixa).
  // =====================================================================
  async mencionaCidadeIntermediaria(textos: (string | null | undefined)[]): Promise<string | null> {
    const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "intermediate_cities").maybeSingle();
    const lista: string[] = Array.isArray(data?.value) && data.value.length
      ? (data.value as string[])
      : CIDADES_INTERMEDIARIAS_FALLBACK;
    for (const texto of textos) {
      // "Rua Santa Rita de Cássia" é rua, não a cidade (issue #341)
      const t = semAcento(semLogradouros(texto));
      if (!t) continue;
      const achou = lista.find((c) => t.includes(semAcento(c)));
      if (achou) return achou;
    }
    return null;
  },

  /** Avisa a equipe (fila interna) que uma reserva ficou pendente por área. */
  async enqueueAreaReviewAlert(reservationId: string, detail: Record<string, unknown>) {
    if (emSombra()) return;
    await supabaseAdmin.from("notifications").insert({
      reservation_id: reservationId,
      channel: "whatsapp",
      template_key: "reserva_fora_de_area",
      payload: detail,
      status: "pendente",
    });
  },

  // =====================================================================
  // 5) confirmação
  // =====================================================================
  async confirmReservation(conversationId: string, reservationId: string, routePointCode?: string) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Confirmaria a reserva ${reservationId}.`);
      return { success: true };
    }
    const botId = await getBotUserId();
    const { data, error } = await supabaseAdmin.rpc("rpc_confirm_reservation", {
      p_reservation_id: reservationId, p_route_point_code: routePointCode ?? null, p_actor: botId,
    });
    if (error) throw new WhatsappServiceError(`Falha ao confirmar: ${error.message}`);
    if (!data?.success) throw new WhatsappServiceError(data?.message ?? "Não foi possível confirmar.", "CONFIRM_REJECTED");
    await logAiAction("reservations", reservationId, "status_change", { status: "confirmada", origem: "whatsapp" });
    return data;
  },

  // =====================================================================
  // 6) cancelamento
  // =====================================================================
  async cancelReservation(conversationId: string, reservationId: string, opcoes?: { doAgente?: boolean; mensagemId?: number }) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Cancelaria a reserva ${reservationId}.`);
      return { success: true };
    }
    const botId = await getBotUserId();
    // Arion: a trava do banco (conversa com ele, equipe calada) e o cancelamento na mesma transação
    const gravar = async () => {
    const { data, error } = opcoes?.doAgente
      ? await supabaseAdmin.rpc("rpc_bot_cancelar_reserva", { p_conversation_id: conversationId, p_reservation_id: reservationId, p_actor: botId })
      : await supabaseAdmin.rpc("rpc_cancel_reservation", { p_reservation_id: reservationId, p_actor: botId });
    if (error) throw new WhatsappServiceError(`Falha ao cancelar: ${error.message}`);
    if (codigoDaRecusa(data) === "BOT_NAO_PODE_AGIR") throw new WhatsappServiceError(String((data as { message?: unknown }).message ?? "O bot não pode agir nesta conversa."), "BOT_BLOQUEADO");
    const recusa = recusaDaRpc(data, "Não foi possível cancelar.");
    if (recusa) throw new WhatsappServiceError(recusa, "CANCEL_REJECTED");
    return data;
    };
    const data = opcoes?.doAgente && opcoes.mensagemId != null
      ? await comRegistro(
        { chave: chaveDaOperacao(opcoes.mensagemId, "cancelar", reservationId), conversationId, acao: "cancelar", reservationId, mensagemId: opcoes.mensagemId, pedido: { status: "cancelada" } },
        gravar,
        () => reservationId,
      )
      : await gravar();
    await logAiAction("reservations", reservationId, "status_change", { status: "cancelada", origem: "whatsapp" });
    return data;
  },

  // =====================================================================
  // 7) alteração (realocar para outra data/direção/ponto)
  // =====================================================================
  async moveReservation(conversationId: string, reservationId: string, target: { tripDate: string; direction: string; routePointCode: string }) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Moveria a reserva ${reservationId} para ${JSON.stringify(target)}.`);
      return { success: true };
    }
    const botId = await getBotUserId();
    const { data, error } = await supabaseAdmin.rpc("rpc_move_reservation", {
      p_reservation_id: reservationId, p_new_trip_date: target.tripDate, p_new_direction: target.direction,
      p_new_route_point_code: target.routePointCode, p_actor: botId,
    });
    if (error) throw new WhatsappServiceError(`Falha ao alterar: ${error.message}`);
    if (!data?.success) throw new WhatsappServiceError(data?.message ?? "Não há vaga para essa alteração.", "MOVE_REJECTED");
    await logAiAction("reservations", reservationId, "update", { acao: "realocada", origem: "whatsapp", ...target });
    return data;
  },

  /**
   * Muda SÓ o local de desembarque (não afeta ocupação). É a alteração
   * mais comum do cliente. A trigger fn_notify_reservation_change no
   * banco avisa a equipe no sino do app.
   */
  async setDropoffLocation(conversationId: string, reservationId: string, location: string) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Mudaria o desembarque da reserva ${reservationId} para "${location}".`);
      return;
    }
    const botId = await getBotUserId();
    // rpc_edit_reservation tem duas assinaturas com defaults: sem p_extra_data/p_status a
    // chamada fica ambígua (42725) e falha sempre
    const { data, error } = await supabaseAdmin.rpc("rpc_edit_reservation", {
      p_reservation_id: reservationId,
      p_details: { dropoff_location: location },
      p_extra_data: null,
      p_status: null,
      p_actor: botId,
    });
    if (error) throw new WhatsappServiceError(`Falha ao mudar o desembarque: ${error.message}`);
    if (!data?.success) {
      throw new WhatsappServiceError(data?.message ?? "Não foi possível mudar o desembarque.");
    }
    await logAiAction("reservations", reservationId, "update", {
      acao: "desembarque_alterado", origem: "whatsapp", dropoff_location: location,
    });
  },

  /**
   * Altera uma reserva inteira (issue #538): lugares, viagem, quantidade e valor. Numa chamada só (rpc_bot_alterar_reserva): o banco desfaz tudo se
   * não couber; a vaga é conferida na viagem nova com a quantidade final.
   */
  async alterarReserva(
    conversationId: string,
    reservationId: string,
    m: {
      detalhes: Record<string, unknown>;
      mover: { trip_date: string; direction: string; route_point_code: string } | null;
      quantidade: number | null;
      extra: Record<string, unknown> | null;
      resumo: string[];
    },
    opcoes?: { mensagemId?: number },
  ) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Alteraria a reserva ${reservationId}: ${m.resumo.join(", ")}.`);
      return;
    }
    const botId = await getBotUserId();
    // Uma chamada só, atômica no banco (modo, vagas e vendas fechadas no destino, edição e auditoria juntas).
    const gravar = async () => {
    const { data, error } = await supabaseAdmin.rpc("rpc_bot_alterar_reserva", {
      p_conversation_id: conversationId,
      p_reservation_id: reservationId,
      p_details: Object.keys(m.detalhes).length ? m.detalhes : null,
      p_move: m.mover,
      p_quantity: m.quantidade,
      p_extra: m.extra,
      p_resumo: m.resumo,
      p_actor: botId,
    });
    if (error) throw new WhatsappServiceError(`Falha ao alterar: ${error.message}`);
    if (data?.code === "BOT_NAO_PODE_AGIR") throw new WhatsappServiceError(String(data.message), "BOT_BLOQUEADO");
    if (!data?.success) {
      const recusa = String(data?.message ?? "Não foi possível alterar.");
      throw new WhatsappServiceError(/CAPACIDADE/.test(recusa) ? "Não há vagas para essa mudança." : recusa, "MOVE_REJECTED");
    }
    };
    if (opcoes?.mensagemId == null) return await gravar();
    await comRegistro(
      {
        chave: chaveDaOperacao(opcoes.mensagemId, "alterar", reservationId),
        conversationId,
        acao: "alterar",
        reservationId,
        mensagemId: opcoes.mensagemId,
        pedido: {
          ...(m.mover ? { trip_date: m.mover.trip_date, direction: m.mover.direction, ponto: m.mover.route_point_code } : {}),
          ...(m.quantidade != null ? { quantity: m.quantidade } : {}),
        },
      },
      gravar,
      () => reservationId,
    );
  },

  /**
   * O cliente deu o nome completo e o cadastro tinha só um nome/apelido: completa o
   * cadastro (pela edição da reserva, que também deixa rastro). Melhor esforço.
   */
  async completarNomeDoCliente(conversationId: string, reservationId: string, customerId: string, nome: string) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) {
      await notaSombra(`Completaria o nome do cadastro para "${nome}".`);
      return;
    }
    const botId = await getBotUserId();
    const { data, error } = await supabaseAdmin.rpc("rpc_edit_reservation", {
      p_reservation_id: reservationId,
      p_details: null,
      p_quantity: null,
      p_contact: { customer_id: customerId, name: nome },
      p_move: null,
      p_paid: null,
      p_proof: null,
      p_extra_data: null,
      p_status: null,
      p_actor: botId,
    });
    if (error || !data?.success) throw new WhatsappServiceError(`Falha ao completar o nome: ${error?.message ?? data?.message}`);
    await logAiAction("customers", customerId, "update", { acao: "nome_completado", origem: "whatsapp", nome });
  },

  /** Reservas ativas do cliente — usado nos fluxos de cancelar/alterar (a IA nunca "lembra" sozinha, sempre relista). */
  async listCustomerReservations(customerId: string) {
    const { data, error } = await supabaseAdmin
      .from("reservations")
      .select("id, status, quantity, total_price, unit_price, type, payment_method, extra_data, dropoff_location, pickup_neighborhood, pickup_detail, created_at, trip:trips(trip_date, direction), route_point:route_points(code, name)")
      .eq("customer_id", customerId)
      .in("status", ["confirmada", "pendente", "espera"])
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .order("id"); // empate (ida e volta gravadas juntas): ordem fixa, o texto vai para o cache do modelo
    if (error) throw new WhatsappServiceError(`Falha ao listar reservas: ${error.message}`);
    // trip/route_point são joins de 1 linha, mas o tipo inferido os dá como lista
    // biome-ignore lint/suspicious/noExplicitAny: ver acima
    return data as any[] | null;
  },

  // =====================================================================
  // 8) pagamento pendente — SÓ LEITURA; a IA nunca marca como pago
  // =====================================================================
  async checkPaymentStatus(reservationId: string) {
    const { data, error } = await supabaseAdmin.from("payments").select("*").eq("reservation_id", reservationId).is("deleted_at", null);
    if (error) throw new WhatsappServiceError(`Falha ao consultar pagamento: ${error.message}`);
    return data; // a resposta ao cliente deve refletir EXATAMENTE o que está aqui, nunca "eu acho que já foi pago"
  },

  /** Cliente avisa que mandou o comprovante — marca só isso, nunca o status como 'pago' (isso é do financeiro). */
  async markProofReceived(conversationId: string, paymentId: string) {
    await assertAiIsAllowedToAct(conversationId);
    if (emSombra()) return;
    const botId = await getBotUserId();
    const { error } = await supabaseAdmin.from("payments").update({ proof_received: true, updated_by: botId }).eq("id", paymentId);
    if (error) throw new WhatsappServiceError(`Falha ao registrar comprovante: ${error.message}`);
    await logAiAction("payments", paymentId, "update", { proof_received: true, origem: "whatsapp" });
  },

  /**
   * Não deu para registrar a mensagem: o bot não a processa, mas a equipe precisa ver. Vale também no sombra (não é
   * mensagem ao cliente nem escrita de reserva). Uma pendência aberta por conversa. Melhor esforço.
   */
  async avisarMensagemNaoProcessada(conversationId: string, phone: string) {
    const assunto = "Mensagem do cliente não processada";
    try {
      const { data: aberta } = await supabaseAdmin.from("support_tickets").select("id")
        .eq("status", "aberta").eq("subject", assunto).eq("meta->>conversation_id", conversationId).limit(1);
      if (aberta?.length) return;
      const { error } = await supabaseAdmin.rpc("rpc_open_support_ticket", {
        p_subject: assunto,
        p_detail: "O banco não respondeu ao registrar a mensagem e o bot não a leu. Confira a conversa no WhatsApp.",
        p_phone: phone,
        p_source: "sistema",
        p_meta: { conversation_id: conversationId, chatwoot_conversation_id: getBotContext()?.chatwootConversationId ?? null },
      });
      if (error) throw error;
    } catch (err) {
      console.error(JSON.stringify({ evento: "bot_erro", etapa: "idempotencia_aviso", erro: String((err as { message?: unknown }).message ?? err).slice(0, 200) }));
    }
  },

  // =====================================================================
  // 11) transferência para atendente humano
  // =====================================================================
  /** Abre pendência para a equipe SEM tirar o bot da conversa (ex.: imagem que não casa com nenhum Pix). */
  async avisarEquipe(conversationId: string, reason: string) {
    if (emSombra()) {
      await notaSombra(`Avisaria a equipe (pendência). Motivo: ${reason}`);
      return;
    }
    await abrirPendenciaDeAtendimento(conversationId, reason, "Cliente enviou arquivo no WhatsApp");
  },

  async transferToHuman(conversationId: string, reason: string) {
    if (emSombra()) {
      await notaSombra(`Transferiria para um atendente humano. Motivo: ${reason}`);
      return;
    }
    const botId = await getBotUserId();
    const { error } = await supabaseAdmin.rpc("rpc_transfer_to_human", {
      p_conversation_id: conversationId, p_reason: reason, p_actor: botId,
    });
    if (error) throw new WhatsappServiceError(`Falha ao transferir: ${error.message}`);

    await abrirPendenciaDeAtendimento(conversationId, reason);

    // Entrega a conversa à equipe no Chatwoot: status "aberta" tira do bot e
    // aparece pros atendentes, com o motivo numa nota privada.
    const ctx = getBotContext();
    if (ctx) {
      try {
        await chatwootClient.postMessage(ctx.chatwootConversationId, `Transferido pelo bot. Motivo: ${reason}`, { private: true });
        await chatwootClient.setStatus(ctx.chatwootConversationId, "open");
      } catch (err) {
        console.error("Falha ao entregar a conversa à equipe no Chatwoot:", err);
      }
    }
  },

  /** Chave Pix cadastrada em Sistema (nunca um valor fixo no código). */
  async getPix(): Promise<{ key: string; name?: string } | null> {
    const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "pix").maybeSingle();
    return data?.value?.key ? data.value : null;
  },

  // =====================================================================
  // Envio de resposta ao cliente + log da mensagem de saída
  // =====================================================================
  async reply(conversationId: string, phone: string, send: () => Promise<unknown>, logPayload: { type?: string; content: unknown; intent?: string }) {
    const result = await send();
    await this.logMessage(conversationId, "outbound", logPayload);
    return result;
  },
};
