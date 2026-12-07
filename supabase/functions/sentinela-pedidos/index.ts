// supabase/functions/sentinela-pedidos/index.ts
//
// Sentinela de pedido sem reserva (issue #461). Chamada pelo pg_cron de 10 em 10 minutos com a
// chave da rotina do revisor (x-rotina). Para cada conversa candidata (fn_conversas_para_sentinela:
// pedido de vaga nas últimas 72 h, parada há 30 min, sem reserva lançada depois do pedido e sem
// pendência aberta), simula o Agendado SEM GRAVAR NADA. Viagem pedida de hoje a 3 dias, que não
// saiu e sem reserva → pendência "Pedido sem reserva" + nota privada no Chatwoot (só a equipe vê).
// Nada vai ao cliente. `{"simular": true}` mostra o que faria, sem avisar ninguém.
// O bot lança sozinho (issue #554, settings.bot_autonomia.reservar_sem_marca): ligado e sem `gravar`, lê como
// o bot (sem a marca) e só guarda o que faria em meta.faria; com `gravar` e `deveReservarSozinho`, lança pelo
// leitor do Agendado (origem bot_autonomo) em vez da pendência; o que não lançar vira a pendência de sempre.
//
// Deploy: verify_jwt = false (a autenticação é a chave da rotina).

import { contatoInterno } from "../_shared/contatosInternos.ts";
import { diaCivil } from "../_shared/agentePuro.ts";
import { chatwootClient } from "../_shared/chatwootClient.ts";
import { anexosComTranscricao, audiosSemTexto, textoComContatos } from "../_shared/chatwootPayload.ts";
import { transcreverAudiosAntigos } from "../_shared/transcricao.ts";
import { lancarPeloAgendado, simularAgendado } from "../_shared/rascunhoReserva.ts";
import {
  chaveDoPedido,
  clienteConcretizou,
  deveReservarSozinho,
  notaDaSentinela,
  pedidoComDiaESentido,
  pedidoDeReservaSemDia,
  pedidoEncerrado,
  pedidosSemReserva,
  resumoDosPedidos,
  semReservaDoMesmoTelefone,
  type ViagemLida,
} from "../_shared/sentinelaPura.ts";
import { variantesTelefone } from "../_shared/telefone.ts";
import { somaNaReservaDeOutro } from "../_shared/somaPura.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const evento = (nome: string, dados: Record<string, unknown>) => console.log(JSON.stringify({ evento: nome, ...dados }));
const fmtHora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Fortaleza", hour: "2-digit", minute: "2-digit", hour12: false });

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;

/** Reservas não canceladas do telefone (com e sem o nono dígito) nos dias pedidos. */
async function reservasDoTelefone(telefone: unknown, pedidos: { data: string }[]) {
  const formas = variantesTelefone(String(telefone ?? "")).filter(Boolean);
  if (!formas.length || !pedidos.length) return [];
  const { data, error } = await supabaseAdmin
    .from("reservations")
    .select("status, customers!inner(phone), trips!inner(trip_date, direction)")
    .is("deleted_at", null)
    .neq("status", "cancelada")
    .in("customers.phone", formas)
    .in("trips.trip_date", [...new Set(pedidos.map((p) => p.data))]);
  if (error) throw error;
  return ((data ?? []) as Linha[]).map((r) => ({
    telefone: r.customers?.phone ?? null,
    data: String(r.trips?.trip_date ?? ""),
    direcao: String(r.trips?.direction ?? ""),
    status: String(r.status ?? ""),
  }));
}

/** settings.bot_autonomia.reservar_sem_marca (issue #554); faltando, desligado. */
type SemMarca = { ligado: boolean; gravar: boolean; esperaMin: number };
async function configSemMarca(): Promise<SemMarca> {
  const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "bot_autonomia").maybeSingle();
  const v = (data?.value?.reservar_sem_marca ?? {}) as Linha;
  const espera = Number(v.espera_min);
  return { ligado: v.ligado === true, gravar: v.ligado === true && v.gravar === true, esperaMin: Number.isFinite(espera) && espera >= 0 ? espera : 30 };
}

/** Quando foi criada cada reserva do telefone (qualquer status, inclusive cancelada) nas últimas 72 h. */
async function reservasCriadasDoTelefone(telefone: unknown, agora: Date): Promise<string[]> {
  const formas = variantesTelefone(String(telefone ?? "")).filter(Boolean);
  if (!formas.length) return [];
  const { data, error } = await supabaseAdmin
    .from("reservations")
    .select("created_at, customers!inner(phone)")
    .in("customers.phone", formas)
    .gte("created_at", new Date(agora.getTime() - 72 * 3600 * 1000).toISOString());
  if (error) throw error;
  return ((data ?? []) as Linha[]).map((r) => String(r.created_at));
}

async function verificar(c: Linha, simular: boolean, quando?: Date, semMarca: SemMarca = { ligado: false, gravar: false, esperaMin: 30 }) {
  // `quando`: simular como se fosse num momento passado (validar com casos reais)
  const agora = quando ?? new Date();
  const hoje = diaCivil(agora);
  const horaAgora = fmtHora.format(agora);
  let resultado = "ok";
  let detalhe: Record<string, unknown> = {};
  const fim = async () => {
    if (!simular) {
      await supabaseAdmin.from("sentinela_pedidos").upsert({
        conversation_id: c.conversation_id,
        assinatura: c.assinatura,
        resultado,
        detalhe,
        verificado_em: new Date().toISOString(),
      });
    }
    evento("sentinela_conversa", { conversa: c.chatwoot_conversation_id, resultado, simular });
    return { conversa: c.chatwoot_conversation_id, resultado, ...detalhe };
  };
  try {
    // taxista, equipe ou família não é pedido de passageiro (issue #532)
    if (await contatoInterno(c.telefone)) {
      resultado = "contato_interno";
      return await fim();
    }
    const { data: brutas } = await supabaseAdmin
      .from("bot_observations")
      .select("author, content, created_at")
      .eq("conversation_id", c.conversation_id)
      .in("author", ["cliente", "equipe"])
      .gte("created_at", new Date(agora.getTime() - 72 * 3600 * 1000).toISOString())
      .lte("created_at", agora.toISOString())
      .order("created_at");
    const falas = ((brutas ?? []) as Linha[]).map((f) => ({ quem: f.author, texto: f.content, em: f.created_at }));
    // a conferência é gratuita e vem antes do modelo (issue #494): só perguntou, ou a conversa já encerrou o
    // pedido → não haveria aviso qualquer que fosse a leitura
    // pedido que é da reserva de outro telefone: o chatwoot-bot já alterou ou abriu pendência (issue #603)
    if (somaNaReservaDeOutro(falas, agora)) {
      resultado = "reserva_de_outro";
      detalhe = {};
      return await fim();
    }
    const encerrado = pedidoEncerrado(falas);
    const concretizou = clienteConcretizou(falas);
    // sem concretizar, mas com dia e sentido escritos: lê e abre a pendência (não some calado); o bot não lança
    if ((!concretizou && !pedidoComDiaESentido(falas)) || encerrado) {
      resultado = encerrado ? "encerrado" : "so_pergunta";
      detalhe = encerrado ? { motivo: encerrado } : {};
      return await fim();
    }
    const lido = await simularAgendado({
      conversationId: c.conversation_id,
      chatwootConversationId: Number(c.chatwoot_conversation_id),
      mensagemId: Number(c.ultima_msg_id),
      telefone: String(c.telefone ?? ""),
      marcaEm: agora.toISOString(),
      // a simulação lê como sempre (a pendência de "Volta sem cidade"/véspera continua abrindo); a leitura
      // rígida do bot fica dentro de lancarPeloAgendado(..., "bot"), restrita ao que foi pedido aqui (issue #554)
      confirmadoPelaEquipe: true,
    });
    // com a chave ligada, o que tem pendência na leitura do bot não seria lançado por ele
    const planejadas = ((lido.planejadas ?? []) as (ViagemLida & { pendencia?: unknown })[]);
    const lidos = pedidosSemReserva(planejadas, { hoje, horaAgora, falas });
    let pedidos = semReservaDoMesmoTelefone(lidos, await reservasDoTelefone(c.telefone, lidos), c.telefone);
    let faria: Record<string, unknown> | null = null;
    if (semMarca.ligado && concretizou && pedidos.length) {
      const pode = deveReservarSozinho({
        agora,
        falas,
        esperaMin: semMarca.esperaMin,
        pedidos,
        reservasCriadasEm: await reservasCriadasDoTelefone(c.telefone, agora),
        aguardaCliente: (await supabaseAdmin.rpc("fn_conversa_aguarda_cliente", { p_conversa: c.conversation_id })).data === true,
        hoje,
        horaAgora,
      });
      const comPendencia = planejadas.filter((p) => p.pendencia).length;
      faria = pode.ok && !comPendencia ? { reservar: pedidos } : { reservar: [], motivo: pode.ok ? "pendencia_na_leitura" : pode.motivo };
      if (pode.ok && !comPendencia && semMarca.gravar && !simular) {
        const r = await lancarPeloAgendado(
          { conversationId: c.conversation_id, chatwootConversationId: Number(c.chatwoot_conversation_id), mensagemId: Number(c.ultima_msg_id), telefone: String(c.telefone ?? "") },
          false,
          "bot",
          new Set(pedidos.map((p) => chaveDoPedido(p.data, p.direcao))),
        );
        evento("bot_reserva_autonoma", { conversa: c.chatwoot_conversation_id, lancadas: r.lancadas.length, pendentes: r.pendentes, erro: r.erro ? r.erro.slice(0, 200) : null });
        faria = { ...faria, lancadas: r.lancadas.length, pendentes: r.pendentes };
        // o que ficou sem reserva depois do bot segue para a pendência de sempre
        pedidos = semReservaDoMesmoTelefone(lidos, await reservasDoTelefone(c.telefone, lidos), c.telefone);
        if (!pedidos.length) {
          resultado = "bot_reservou";
          detalhe = { faria };
          return await fim();
        }
      } else {
        evento("sentinela_faria", { conversa: c.chatwoot_conversation_id, ...faria });
      }
    }
    const motivos: string[] = lido.motivos ?? [];
    // pediu para reservar com todas as letras, mas a leitura não achou o dia ou o sentido
    const semDia = !lidos.length && motivos.some((m) => m === "sem_data" || m === "sem_sentido") ? pedidoDeReservaSemDia(falas) : null;
    if (pedidos.length || semDia) {
      resultado = pedidos.length ? "pedido_sem_reserva" : "pedido_sem_dia";
      const resumo = pedidos.length ? resumoDosPedidos(pedidos, hoje) : `uma viagem sem o dia (ou o sentido) claro: "${semDia}"`;
      detalhe = { pedidos, resumo, ...(faria ? { faria } : {}) };
      if (!simular) {
        const { data: conv } = await supabaseAdmin.from("whatsapp_conversations").select("customer_id").eq("id", c.conversation_id).maybeSingle();
        const { error } = await supabaseAdmin.rpc("rpc_open_support_ticket", {
          p_subject: "Pedido sem reserva",
          p_detail: `O cliente pediu ${resumo} e ainda não está na Agenda. Confira a conversa e lance pela Agenda (ou responda se não houver vaga).`,
          p_phone: c.telefone ?? null,
          p_customer_id: conv?.customer_id ?? null,
          p_source: "whatsapp",
          p_meta: { conversation_id: c.conversation_id, chatwoot_conversation_id: Number(c.chatwoot_conversation_id), sentinela: true, pedidos, ...(faria ? { faria } : {}) },
        });
        if (error) throw error;
        await chatwootClient
          .postMessage(Number(c.chatwoot_conversation_id), notaDaSentinela(pedidos, hoje, semDia), { private: true })
          .catch((err) => evento("bot_aviso", { aviso: "nota_da_sentinela", conversa: c.chatwoot_conversation_id, erro: String(err).slice(0, 200) }));
      }
    } else {
      detalhe = { motivos };
    }
  } catch (err) {
    // não grava a assinatura: tenta de novo na próxima rodada
    evento("bot_erro", { etapa: "sentinela", conversa: c.chatwoot_conversation_id, erro: String(err).slice(0, 300) });
    return { conversa: c.chatwoot_conversation_id, resultado: "erro" };
  }
  return await fim();
}

/**
 * A sentinela revê as próprias pendências abertas com a regra de hoje (issue #472): pergunta solta
 * (inclusive o endereço numa pergunta de preço) ou pedido que a conversa encerrou (lotado, desistiu)
 * fecha sozinho. Só regra pura: não chama o modelo.
 */
async function reverPendencias(): Promise<number> {
  const { data: abertas } = await supabaseAdmin
    .from("support_tickets")
    .select("id, meta, created_at")
    .eq("status", "aberta")
    .eq("subject", "Pedido sem reserva")
    .limit(50);
  let fechadas = 0;
  for (const t of (abertas ?? []) as Linha[]) {
    const conversa = t.meta?.conversation_id;
    if (!conversa) continue;
    const { data: brutas } = await supabaseAdmin
      .from("bot_observations")
      .select("author, content, created_at")
      .eq("conversation_id", conversa)
      .in("author", ["cliente", "equipe"])
      .gte("created_at", new Date(Date.now() - 72 * 3600 * 1000).toISOString())
      .order("created_at");
    const falas = ((brutas ?? []) as Linha[]).map((f) => ({ quem: f.author, texto: f.content, em: f.created_at }));
    if (!falas.length) continue;
    const motivo = !clienteConcretizou(falas) && !pedidoComDiaESentido(falas) ? "so_pergunta" : pedidoEncerrado(falas) ? "pedido_encerrado" : null;
    if (!motivo) continue;
    const { error } = await supabaseAdmin
      .from("support_tickets")
      .update({ status: "resolvida", resolved_at: new Date().toISOString(), meta: { ...(t.meta ?? {}), resolvida_por: motivo } })
      .eq("id", t.id)
      .eq("status", "aberta");
    if (!error) fechadas++;
  }
  if (fechadas) evento("sentinela_reviu", { fechadas });
  return fechadas;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ success: false, message: "Método não permitido." }, 405);
  const chave = req.headers.get("x-rotina") ?? "";
  if (!chave) return json({ success: false, message: "Não autorizado." }, 401);
  const { data: autorizada } = await supabaseAdmin.rpc("fn_rotina_autorizada", { p_nome: "revisor", p_token: chave });
  if (autorizada !== true) return json({ success: false, message: "Não autorizado." }, 401);

  const corpo = await req.json().catch(() => ({}));
  // áudios antigos sem texto de uma conversa: o bot transcreve agora (issue #482)
  if (Number(corpo?.transcrever)) {
    const feitas = await transcreverAudiosAntigos(
      Number(corpo.transcrever),
      // o Chatwoot não deixa o bot listar as mensagens (401 "not authorized for bots"): a lista vem no
      // pedido, lida pela sessão de quem está no Chatwoot; sem ela, tenta pela API
      (cw) => Array.isArray(corpo?.mensagens) ? Promise.resolve(corpo.mensagens) : chatwootClient.listarMensagens(cw, 6),
      textoComContatos,
      audiosSemTexto,
      anexosComTranscricao,
    );
    return json({ success: true, transcritas: feitas });
  }
  const simular = corpo?.simular === true;
  // validação com um caso real: {"simular": true, "conversa": 722, "em": "2026-11-17T15:00:00Z"}
  if (simular && Number(corpo?.conversa) && !Number.isNaN(Date.parse(String(corpo?.em ?? "")))) {
    const em = new Date(String(corpo.em));
    const { data: w } = await supabaseAdmin
      .from("whatsapp_conversations")
      .select("id, chatwoot_conversation_id, phone")
      .eq("chatwoot_conversation_id", Number(corpo.conversa))
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (!w) return json({ success: false, message: "Conversa não encontrada." }, 404);
    const { data: ultima } = await supabaseAdmin
      .from("bot_observations")
      .select("chatwoot_message_id")
      .eq("conversation_id", w.id)
      .eq("author", "cliente")
      .lte("created_at", em.toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const c = { conversation_id: w.id, chatwoot_conversation_id: w.chatwoot_conversation_id, telefone: w.phone, ultima_msg_id: ultima?.chatwoot_message_id ?? 0, assinatura: "teste" };
    return json({ success: true, simular, resultados: [await verificar(c, true, em, await configSemMarca())] });
  }
  const limite = Math.min(Math.max(Number(corpo?.limite) || 6, 1), 20);
  const { data: candidatas, error } = await supabaseAdmin.rpc("fn_conversas_para_sentinela", { p_limite: limite });
  if (error) return json({ success: false, message: error.message }, 500);

  const trabalho = (async () => {
    if (!simular) await reverPendencias().catch((err) => evento("bot_erro", { etapa: "sentinela_rever", erro: String(err).slice(0, 300) }));
    const out = [];
    const semMarca = await configSemMarca();
    for (const c of (candidatas ?? []) as Linha[]) out.push(await verificar(c, simular, undefined, semMarca));
    return out;
  })();
  if (simular) return json({ success: true, simular, resultados: await trabalho });
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(trabalho);
    return json({ success: true, candidatas: (candidatas ?? []).length }, 202);
  }
  return json({ success: true, resultados: await trabalho });
});
