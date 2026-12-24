// supabase/functions/_shared/revisor.ts
//
// Revisor de reservas (issue #339) — a parte com I/O. Para cada passageiro com reserva
// futura em que algo mudou (fn_clientes_para_revisar): lê as reservas, a conversa, o
// costume, as instruções da equipe e a base de lugares; o modelo capaz aponta os erros
// com a prova da conversa; revisaoPura decide o que corrigir sozinho; aqui aplica pelas
// RPCs da Agenda (auditado, autor = Bot WhatsApp), recalcula o preço pela tabela, cancela
// a duplicada do bot, avisa o cliente do que mudou e abre pendência para o resto.

import { acharPonto, valorDoPedido } from "./agenteFerramentas.ts";
import { areaDoDesembarque, diaCivil } from "./agentePuro.ts";
import { custoUsd, MODELOS } from "./assistentePuro.ts";
import { registrarCustoDaIa } from "./custoDaIa.ts";
import type { UsoComPesquisa } from "./custoDaIaPuro.ts";
import { chatwootClient } from "./chatwootClient.ts";
import { embarqueNoCaminhoDe } from "./embarqueNoCaminho.ts";
import { enderecoTrocado, mensagemDeConfirmacao, mensagemDeSoma, type ReservaParaConfirmar } from "./confirmacaoAoCliente.ts";
import {
  achadosValidos,
  cidadeDaVoltaContraAsPistas,
  ASSUNTO_DIA_OU_SENTIDO,
  cancelamentosValidos,
  type Correcao,
  decidirCancelamentos,
  decidirRevisao,
  duplicadasDaRevisao,
  camposMudadosPelaEquipe,
  type FalaDaRevisao,
  FERRAMENTA_DA_REVISAO,
  instrucoesDoRevisor,
  mensagemDeCancelamento,
  type MudancaAuditada,
  pendenciaDeDiaOuSentido,
  precoRevisado,
  type ReservaRevisada,
  reservasParaOPrompt,
  podeTriar,
  triagemLimpa,
} from "./revisaoPura.ts";
import { cidadeDaVoltaPelasPistas, cidadeEscritaPeloCliente, falhaDoServicoDaIa, sistemaComCache, viagemDeHojeJaSaiu } from "./rascunhoPuro.ts";
import { lugaresNasCidades } from "./precoDoPedido.ts";
import { situacaoDaIa } from "./rascunhoReserva.ts";
import { SemLeituraGuardada, semCusto } from "./semCusto.ts";
import {
  FERRAMENTA_RESPOSTA,
  FERRAMENTA_TRIAGEM,
  INSTRUCOES_RESPOSTA,
  INSTRUCOES_TRIAGEM,
  JANELA_MS,
  type Mudanca,
  passagemMarcada,
  pedidoAoDono,
  PERGUNTA_QUEM_MARCOU,
  separarPorConfirmacao,
  telefoneInformado,
  triagemValida,
  comPedidoDeOutro,
  marcaDeOutro,
  proximaTriagem,
  travaVale,
  VOU_CONFIRMAR,
} from "./outraReservaPura.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;

const MODELO = Deno.env.get("REVISOR_MODELO") ?? MODELOS.capaz;
// triagem barata antes do modelo capaz (issue #566); REVISOR_TRIAGEM="" desliga
const TRIAGEM = Deno.env.get("REVISOR_TRIAGEM") ?? MODELOS.rapido;
const TETO_PADRAO_USD = 40;

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

const fmtHora = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Fortaleza",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

async function gastoDoMes(): Promise<number> {
  const agora = new Date();
  const inicio = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1)).toISOString();
  const { data } = await supabaseAdmin.from("revisoes_reservas").select("custo").gte("revisado_em", inicio);
  return (data ?? []).reduce((s: number, r: Linha) => s + Number(r.custo ?? 0), 0);
}

async function tetoDoMes(): Promise<number> {
  const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "revisao_budget").maybeSingle();
  const v = Number(data?.value?.usd ?? data?.value);
  return Number.isFinite(v) && v >= 0 ? v : TETO_PADRAO_USD;
}

/**
 * Reservas futuras do passageiro, no formato do revisor. `ate` (avaliação de caso antigo, issue #628):
 * as que existiam e não estavam canceladas naquele instante.
 * shortcut: dia, ponto e quantidade são os de hoje; reconstruir pela auditoria se um caso depender disso.
 */
export async function reservasDoCliente(customerId: string, hoje: string, botId: string | null, ate?: string) {
  const q = supabaseAdmin
    .from("reservations")
    .select(
      "id, status, type, quantity, unit_price, pickup_neighborhood, pickup_detail, dropoff_location, dropoff_area, created_by, created_at, trip_id, extra_data, trips!inner(trip_date, direction), route_points(code, name)",
    )
    .eq("customer_id", customerId)
    .is("deleted_at", null);
  const { data } = await (ate
    ? q.lt("created_at", ate).or(`status.neq.cancelada,cancelled_at.gte.${ate}`)
    : q.in("status", ["confirmada", "pendente"]))
    .gte("trips.trip_date", hoje)
    .order("created_at");
  return ((data ?? []) as Linha[]).map((r): ReservaRevisada & { _bruta: Linha } => ({
    id: r.id,
    data: r.trips.trip_date,
    direcao: r.trips.direction,
    trip_id: r.trip_id,
    ponto: r.route_points?.code ?? null,
    bairro: r.pickup_neighborhood,
    embarque: r.pickup_detail,
    desembarque: r.dropoff_location,
    quantidade: r.quantity ?? 1,
    valor: r.unit_price == null ? null : Number(r.unit_price),
    tipo: r.type === "encomenda" ? "encomenda" : "passagem",
    status: ate && r.status !== "pendente" ? "confirmada" : r.status,
    criada_pelo_bot: !!botId && r.created_by === botId,
    criada_em: r.created_at,
    _bruta: r,
  }));
}

/** Cidade das OUTRAS reservas do cliente (Volta pelo ponto, Ida pelo destino), sem a revisada — issue #841. */
async function cidadesDasOutrasReservas(customerId: string, semId: string, ate?: string): Promise<string[]> {
  const q = supabaseAdmin
    .from("reservations")
    .select("dropoff_area, route_points(code), trips!inner(direction)")
    .eq("customer_id", customerId)
    .neq("id", semId)
    .is("deleted_at", null);
  const { data } = await (ate ? q.lt("created_at", ate) : q).order("created_at", { ascending: false }).limit(60);
  return ((data ?? []) as Linha[])
    .map((r) => (r.trips?.direction === "volta" ? r.route_points?.code : r.dropoff_area))
    .filter((c): c is string => c === "pirapemas" || c === "cantanhede");
}

/** Conversa do passageiro (14 dias): o texto todo para o modelo e só cliente+equipe para a prova. */
export async function conversaDoCliente(telefone: string, aPartirDe?: string, ate?: string) {
  const { data: variantes } = await supabaseAdmin.rpc("fn_variantes_telefone", { p_telefone: telefone });
  const formas = ((variantes as string[] | null) ?? [telefone]).flatMap((v) => [v, `55${v}`]);
  const { data: convs } = await supabaseAdmin
    .from("whatsapp_conversations")
    .select("id, chatwoot_conversation_id")
    .in("phone", formas)
    .is("deleted_at", null);
  const ids = ((convs ?? []) as Linha[]).map((c) => c.id);
  if (!ids.length) return { texto: "", prova: "", falas: [] as FalaDaRevisao[], chatwoot: null as number | null };
  const desde = aPartirDe ?? new Date((ate ? Date.parse(ate) : Date.now()) - 14 * 86400 * 1000).toISOString();
  const q = supabaseAdmin
    .from("bot_observations")
    .select("author, content, created_at")
    .in("conversation_id", ids)
    .gte("created_at", desde);
  // as 200 MAIS RECENTES, devolvidas em ordem cronológica
  const { data } = await (ate ? q.lte("created_at", ate) : q)
    .order("created_at", { ascending: false })
    .limit(200);
  const obs = ((data ?? []) as Linha[]).reverse();
  const rotulo: Record<string, string> = { cliente: "CLIENTE", equipe: "EQUIPE", bot: "BOT", bot_rascunho: "BOT" };
  const linhas = obs.map((o) => ({
    quem: o.author as string,
    linha: `[${fmtHora.format(new Date(o.created_at))}] ${rotulo[o.author] ?? o.author}: ${String(o.content ?? "").replace(/\s+/g, " ").slice(0, 600)}`,
  }));
  const chatwoot = ((convs ?? []) as Linha[]).map((c) => c.chatwoot_conversation_id).find(Boolean) ?? null;
  return {
    texto: linhas.map((l) => l.linha).join("\n"),
    prova: linhas.filter((l) => l.quem === "cliente" || l.quem === "equipe").map((l) => l.linha).join("\n"),
    falas: obs
      .filter((o) => o.author === "cliente" || o.author === "equipe")
      .map((o): FalaDaRevisao => ({ em: new Date(o.created_at).toISOString(), texto: String(o.content ?? ""), quem: o.author === "equipe" ? "equipe" : "cliente" })),
    chatwoot: chatwoot as number | null,
  };
}

const fmtSoHora = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Fortaleza", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Viagens dos últimos 10 dias (para o revisor não confundir pedido antigo com o atual). */
async function viagensPassadas(customerId: string, hoje: string, ate?: string): Promise<string> {
  const desde = new Date((ate ? Date.parse(ate) : Date.now()) - 10 * 86400 * 1000).toISOString().slice(0, 10);
  const q = supabaseAdmin
    .from("reservations")
    .select(`status, ${ate ? "cancelled_at, " : ""}pickup_detail, dropoff_location, quantity, trips!inner(trip_date, direction), route_points(code)`)
    .eq("customer_id", customerId)
    .is("deleted_at", null)
    .gte("trips.trip_date", desde)
    .lt("trips.trip_date", hoje);
  const { data } = await (ate ? q.lt("created_at", ate) : q);
  const linhas = ((data ?? []) as Linha[]).map((r) => ate && Date.parse(r.cancelled_at) >= Date.parse(ate) ? { ...r, status: "confirmada" } : r).map((r) =>
    `- ${r.trips.direction === "ida" ? "Ida" : "Volta"} ${String(r.trips.trip_date).split("-").reverse().slice(0, 2).join("/")} · ponto ${r.route_points?.code ?? "?"} · embarque "${r.pickup_detail ?? ""}" · ${r.quantity} passagem(ns) · ${r.status}`
  );
  return linhas.length ? linhas.join("\n") : "(nenhuma nos últimos 10 dias)";
}

async function chamarRevisor(
  system: ReturnType<typeof sistemaComCache>,
  conteudo: string,
  modelo = MODELO,
  ferramenta: { name: string } = FERRAMENTA_DA_REVISAO,
): Promise<{ entrada: Linha | null; custo: number; uso?: UsoComPesquisa; latenciaMs?: number }> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("Falta ANTHROPIC_API_KEY nos secrets da função.");
  const inicio = Date.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: modelo,
      max_tokens: 3000,
      system,
      tools: [ferramenta],
      // os modelos 5.5 maiores não aceitam ferramenta forçada: a instrução pede a ferramenta
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: conteudo }],
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`revisor: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const corpo = await res.json();
  const bloco = (corpo.content ?? []).find((b: Linha) => b.type === "tool_use" && b.name === ferramenta.name);
  return { entrada: bloco?.input ?? null, custo: custoUsd(modelo, corpo.usage), uso: corpo.usage, latenciaMs: Date.now() - inicio };
}

/**
 * Avaliação (issue #628): a resposta do revisor fica guardada, como a leitura do Agendado (issue #494). A chave
 * é modelo, instruções fixas e conteúdo; as instruções sobre o passageiro e o costume (os de hoje) ficam fora
 * dela para a próxima rodada não pagar de novo.
 */
async function chamarRevisorGuardado(
  fresco: boolean,
  system: ReturnType<typeof sistemaComCache>,
  conteudo: string,
  modelo = MODELO,
): Promise<{ entrada: Linha | null; custo: number }> {
  const partes = [modelo, JSON.stringify(FERRAMENTA_DA_REVISAO), system[0].text, conteudo];
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(partes)));
  const chave = `revisor:${[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  if (!fresco) {
    const { data } = await supabaseAdmin.from("bot_leituras_memo").select("pedidos").eq("chave", chave).maybeSingle();
    if (data) return { entrada: (data.pedidos as Linha).entrada, custo: 0 };
  }
  if (semCusto()) throw new SemLeituraGuardada(modelo);
  const lido = await chamarRevisor(system, conteudo, modelo);
  const { error } = await supabaseAdmin.from("bot_leituras_memo").upsert({ chave, pedidos: { entrada: lido.entrada } });
  if (error) evento("bot_aviso", { aviso: "leitura_do_revisor_nao_guardada", erro: error.message });
  return lido;
}

/** Por reserva, quando uma pessoa (não o bot) mudou cada campo — o revisor não desfaz (issue #389). */
async function mudancasDaEquipe(ids: string[], botId: string | null, ate?: string) {
  const out: Record<string, ReturnType<typeof camposMudadosPelaEquipe>> = {};
  if (!ids.length) return out;
  const q = supabaseAdmin
    .from("audit_logs")
    .select("entity_id, before_data, after_data, performed_by, performed_at")
    .eq("entity_table", "reservations")
    .in("entity_id", ids)
    .eq("action", "update");
  const { data } = await (ate ? q.lte("performed_at", ate) : q).limit(1000);
  const porReserva = new Map<string, MudancaAuditada[]>();
  for (const l of (data ?? []) as Linha[]) {
    porReserva.set(l.entity_id, [...(porReserva.get(l.entity_id) ?? []), l as MudancaAuditada]);
  }
  for (const [id, logs] of porReserva) out[id] = camposMudadosPelaEquipe(logs, botId);
  return out;
}

/** A equipe mudou o preço desta reserva à mão? (então o revisor não mexe no valor) */
async function precoMudadoPelaEquipe(reservaId: string, botId: string | null): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from("audit_logs")
    .select("before_data, after_data, performed_by")
    .eq("entity_table", "reservations")
    .eq("entity_id", reservaId)
    .eq("action", "update")
    .limit(100);
  return ((data ?? []) as Linha[]).some(
    (a) => a.performed_by && a.performed_by !== botId && a.before_data?.unit_price !== a.after_data?.unit_price,
  );
}

async function aplicarCorrecao(c: Correcao, r: ReservaRevisada & { _bruta?: Linha }, ctx: { botId: string | null; deOutro?: boolean }) {
  const novaData = c.data ?? r.data;
  const novoSentido = c.sentido ?? r.direcao;
  const novoPonto = c.ponto ?? r.ponto;
  if (c.data || c.sentido || c.ponto) {
    const { data, error } = await supabaseAdmin.rpc("rpc_move_reservation", {
      p_reservation_id: r.id,
      p_new_trip_date: novaData,
      p_new_direction: novoSentido,
      p_new_route_point_code: novoPonto,
      p_actor: ctx.botId,
    });
    if (error || data?.success === false) throw new Error(String(error?.message ?? data?.message ?? "não moveu"));
  }
  const detalhes: Linha = {};
  if ("bairro" in c) detalhes.pickup_neighborhood = c.bairro ?? "";
  if (c.embarque) detalhes.pickup_detail = c.embarque;
  if ("desembarque" in c) {
    detalhes.dropoff_location = c.desembarque ?? "";
    const { data: areas } = await supabaseAdmin
      .from("dropoff_areas")
      .select("code, label")
      .eq("direction", novoSentido)
      .eq("active", true)
      .is("deleted_at", null);
    detalhes.dropoff_area = c.desembarque ? (areaDoDesembarque(c.desembarque, (areas ?? []) as { code: string; label: string }[]) ?? "") : "";
  }
  const { data, error } = await supabaseAdmin.rpc("rpc_edit_reservation", {
    p_reservation_id: r.id,
    p_details: Object.keys(detalhes).length ? detalhes : null,
    p_quantity: c.quantidade ?? null,
    p_contact: null,
    p_move: null,
    p_paid: null,
    p_proof: null,
    p_extra_data: {
      revisao: { em: new Date().toISOString(), mudancas: c.motivos },
      // pedido de outra pessoa: o revisor de rotina não desfaz (issue #608)
      ...(ctx.deOutro ? { de_outro: marcaDeOutro(c, r._bruta?.extra_data?.de_outro, new Date().toISOString()) } : {}),
    },
    p_status: null,
    p_actor: ctx.botId,
  });
  if (error || data?.success === false) throw new Error(String(error?.message ?? data?.message ?? "não editou"));
}

/** Preço pela tabela depois da revisão (zerado → tabela; valor do bot diferente da tabela → tabela). */
async function conferirPreco(r: ReservaRevisada, ctx: { botId: string | null }): Promise<string | null> {
  if (r.tipo !== "passagem" || !r.ponto) return null;
  const { data: pontos } = await supabaseAdmin.from("route_points").select("*").eq("direction", r.direcao).is("deleted_at", null);
  const ponto = acharPonto((pontos ?? []) as Linha[], r.ponto);
  if (!ponto) return null;
  const valor = await valorDoPedido(ponto, { bairro: r.bairro, endereco: r.embarque, desembarque: r.desembarque ?? "" });
  // bairro fora da tabela: o valor calculado é incerto e não troca um valor que já existe (issue #525)
  if (valor.ok && valor.incerto && Number(r.valor ?? 0) > 0) return null;
  const novo = precoRevisado({
    atual: r.valor,
    tabela: valor.ok ? valor.preco : null,
    // valor que uma PESSOA pôs (ao criar, pelo app ou pelo Assistente, ou ao editar) fica; o revisor só
    // acerta o valor zerado ou o que o próprio bot gravou (issue #401: Volta em casa num bairro sem preço)
    alteradoPelaEquipe: !r.criada_pelo_bot || await precoMudadoPelaEquipe(r.id, ctx.botId),
  });
  if (novo == null) return null;
  const { data, error } = await supabaseAdmin.rpc("rpc_edit_reservation", {
    p_reservation_id: r.id,
    p_details: { unit_price: novo },
    p_quantity: null,
    p_contact: null,
    p_move: null,
    p_paid: null,
    p_proof: null,
    p_extra_data: { revisao: { em: new Date().toISOString(), mudancas: [`valor: ${r.valor ?? 0} → ${novo} (tabela)`] } },
    p_status: null,
    p_actor: ctx.botId,
  });
  if (error || data?.success === false) return null;
  return `valor: R$ ${r.valor ?? 0} → R$ ${novo} (tabela)`;
}

async function abrirPendencia(customerId: string, telefone: string, detalhe: string, assinatura: string, urgente = false) {
  const { data: abertas } = await supabaseAdmin
    .from("support_tickets")
    .select("id, subject")
    .eq("status", "aberta")
    .eq("meta->>revisao_cliente", customerId);
  // já tem a urgente aberta, ou esta não é urgente e já há uma aberta: não repete
  if ((abertas ?? []).some((t) => t.subject === ASSUNTO_DIA_OU_SENTIDO || !urgente)) return;
  await supabaseAdmin.rpc("rpc_open_support_ticket", {
    // dia ou sentido errado numa viagem próxima: faixa vermelha da Agenda (issue #476)
    p_subject: urgente ? ASSUNTO_DIA_OU_SENTIDO : "Revisão: conferir reserva",
    p_detail: detalhe.slice(0, 1500),
    p_phone: telefone,
    p_customer_id: customerId,
    p_source: "whatsapp",
    p_meta: { revisao_cliente: customerId, revisao_assinatura: assinatura },
  });
}

/** Aviso de ação do bot ao cliente (mesma chave das confirmações). Falha não desfaz a alteração. */
export async function avisarTexto(chatwoot: number, texto: string): Promise<boolean> {
  try {
    if (!(await avisoLigado())) return false;
    await chatwootClient.postMessage(chatwoot, texto);
    return true;
  } catch (err) {
    evento("bot_aviso", { aviso: "cliente_sem_aviso", erro: String(err).slice(0, 200) });
    return false;
  }
}

async function avisoLigado(): Promise<boolean> {
  const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "agendado_confirmacao").maybeSingle();
  return data?.value?.ativo !== false;
}

export async function avisarCliente(chatwoot: number, reservas: ReservaRevisada[], nome: string | null, hoje: string) {
  const { data: cfg } = await supabaseAdmin.from("settings").select("value").eq("key", "agendado_confirmacao").maybeSingle();
  if (cfg?.value?.ativo === false) return;
  const { data: pontos } = await supabaseAdmin.from("route_points").select("code, name").is("deleted_at", null);
  const nomes = Object.fromEntries(((pontos ?? []) as Linha[]).map((p) => [p.code, p.name]));
  const { data: agenda } = await supabaseAdmin.from("settings").select("value").eq("key", "trip_schedule").maybeSingle();
  const lista: ReservaParaConfirmar[] = reservas.map((r) => {
    // embarque numa cidade do caminho: o nome do lugar (issue #533)
    const noCaminho = r.tipo === "encomenda" ? null : embarqueNoCaminhoDe({ direcao: r.direcao, ponto: r.ponto, detalhe: r.embarque }, agenda?.value ?? null);
    return {
    tipo: r.tipo,
    direcao: r.direcao,
    data: r.data,
    pontoCodigo: r.ponto,
    pontoNome: noCaminho?.nome ?? (r.ponto ? (nomes[r.ponto] ?? null) : null),
    bairro: r.bairro,
    detalhe: noCaminho ? noCaminho.detalhe : r.embarque,
    desembarque: r.desembarque,
    quantidade: r.quantidade,
    aConfirmar: [],
    };
  });
  const texto = mensagemDeConfirmacao(lista, { hoje, nome, atualizacao: true });
  if (!texto) return;
  await chatwootClient.postMessage(chatwoot, texto);
}

/** Revisa um passageiro. Devolve o resultado gravado. */
/** Bairros e locais da BR de São Luís, para conferir se o lugar combina com o sentido (issue #426). */
let geografiaEmCache: { bairros: { neighborhood: string }[]; locaisDeOutros: string[] } | null = null;
async function geografiaDeSaoLuis() {
  if (geografiaEmCache) return geografiaEmCache;
  const [{ data: bairros }, { data: locais }] = await Promise.all([
    supabaseAdmin.from("neighborhood_pricing").select("neighborhood"),
    supabaseAdmin.from("boarding_spot_prices").select("local"),
  ]);
  geografiaEmCache = {
    bairros: (bairros ?? []) as { neighborhood: string }[],
    locaisDeOutros: ((locais ?? []) as { local: string }[]).map((l) => l.local),
  };
  return geografiaEmCache;
}

/** Reservas com pagamento recebido: o revisor não cancela (reembolso é com a equipe — issue #490). */
async function reservasPagas(ids: string[], ate?: string): Promise<string[]> {
  if (!ids.length) return [];
  const q = supabaseAdmin
    .from("payments")
    .select("reservation_id")
    .in("reservation_id", ids)
    .eq("status", "pago")
    .is("deleted_at", null);
  const { data, error } = await (ate ? q.lte("created_at", ate) : q);
  if (error) return ids; // sem saber, trata como paga: vira pendência, nunca cancela às cegas
  return ((data ?? []) as Linha[]).map((p) => String(p.reservation_id));
}

/** Última vez que uma PESSOA (não o bot) mexeu em cada reserva, inclusive restaurar uma cancelada (issue #490). */
async function mexidaPelaEquipe(ids: string[], botId: string | null, ate?: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!ids.length) return out;
  const q = supabaseAdmin
    .from("audit_logs")
    .select("entity_id, performed_by, performed_at")
    .eq("entity_table", "reservations")
    .in("entity_id", ids)
    .not("performed_by", "is", null);
  const { data, error } = await (ate ? q.lte("performed_at", ate) : q)
    .order("performed_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(`audit_logs: ${error.message}`); // sem a auditoria não se cancela às cegas
  for (const l of (data ?? []) as Linha[]) {
    if (l.performed_by !== botId && !out[l.entity_id]) out[l.entity_id] = l.performed_at;
  }
  return out;
}

/** "Cancelei a passagem da Volta de segunda…" (mesma chave da confirmação). */
async function avisarCancelamento(chatwoot: number, reservas: ReservaRevisada[], nome: string | null, hoje: string) {
  const { data: cfg } = await supabaseAdmin.from("settings").select("value").eq("key", "agendado_confirmacao").maybeSingle();
  if (cfg?.value?.ativo === false) return;
  const texto = mensagemDeCancelamento(reservas, { hoje, nome });
  if (texto) await chatwootClient.postMessage(chatwoot, texto);
}

export async function revisarCliente(
  customerId: string,
  assinaturaAntes: string,
  opcoes: {
    simular?: boolean;
    equipeConfirmou?: boolean;
    triagem?: string;
    /** outra pessoa pede mudança na reserva deste passageiro (issue #608): a conversa é a dela */
    pedidoDeOutro?: { telefone: string; reservaId: string; desde: string };
    /** avaliação de caso antigo (issue #628): revisa como estava em `em`, sempre simulando; `fresco` relê */
    momento?: { em: string; fresco?: boolean };
  } = {},
) {
  const outro = opcoes.pedidoDeOutro;
  let aConfirmar: Mudanca | null = null;
  const diretas: Correcao[] = [];
  const triagem = opcoes.triagem ?? TRIAGEM;
  const momento = opcoes.momento;
  const simular = opcoes.simular === true || !!momento;
  const equipeConfirmou = opcoes.equipeConfirmou === true;
  // como o Agendado simulado: o que chegou até 30 s depois da mensagem do caso
  const ate = momento ? new Date(Date.parse(momento.em) + 30_000).toISOString() : undefined;
  const instante = () => ate ? new Date(ate) : new Date();
  const hoje = diaCivil(instante());
  const ler = (system: ReturnType<typeof sistemaComCache>, conteudo: string, modelo?: string) =>
    momento ? chamarRevisorGuardado(momento.fresco === true, system, conteudo, modelo) : chamarRevisor(system, conteudo, modelo);
  const cancelamentos: { trip_date: string; direction: "ida" | "volta"; quantity: number }[] = [];
  const { data: bot } = await supabaseAdmin.from("users").select("id").eq("name", "Bot WhatsApp").maybeSingle();
  const botId: string | null = bot?.id ?? null;
  const { data: cliente } = await supabaseAdmin
    .from("customers")
    .select("id, name, phone, bot_instructions")
    .eq("id", customerId)
    .maybeSingle();
  if (!cliente) return { resultado: "erro", erro: "cliente não encontrado" };
  let custo = 0;
  let modeloUsado = MODELO;
  // marca "em revisão": a rodada seguinte (a cada minuto) não pega o mesmo passageiro (issue #410)
  let linhaId: string | null = null;
  if (!simular) {
    const { data: marca } = await supabaseAdmin
      .from("revisoes_reservas")
      .insert({ customer_id: customerId, assinatura: assinaturaAntes, resultado: "andamento" })
      .select("id")
      .maybeSingle();
    linhaId = marca?.id ?? null;
  }
  const gravar = async (linha: Record<string, unknown>) => {
    if (linhaId) {
      await supabaseAdmin.from("revisoes_reservas").update({ ...linha, revisado_em: new Date().toISOString() }).eq("id", linhaId);
    } else {
      await supabaseAdmin.from("revisoes_reservas").insert({ customer_id: customerId, ...linha });
    }
  };
  try {
    const reservas = (await reservasDoCliente(customerId, hoje, botId, ate)).filter((r) => !outro || r.id === outro.reservaId);
    if (!reservas.length) {
      if (linhaId) await gravar({ assinatura: assinaturaAntes, resultado: "ok" });
      return { resultado: "ok", semReserva: true };
    }
    const conversa = await conversaDoCliente(outro?.telefone ?? cliente.phone, outro?.desde, ate);
    // o resumo vai sempre ao dono da reserva; quem pediu recebe texto sem dados
    const doDono = outro ? (await conversaDoCliente(cliente.phone)).chatwoot : conversa.chatwoot;
    const chatwootDoDono = outro && doDono === conversa.chatwoot ? null : doDono;
    const aplicados: string[] = [];
    const pendenciasTexto: string[] = [];
    let mudouParaOCliente = false;

    // 1) duplicadas na mesma viagem
    const dup = duplicadasDaRevisao(reservas);
    for (const id of dup.cancelar) {
      if (simular) {
        aplicados.push(`[simulação] cancelaria a reserva repetida ${id.slice(0, 8)}`);
        const x = reservas.find((y) => y.id === id) as ReservaRevisada;
        cancelamentos.push({ trip_date: x.data, direction: x.direcao, quantity: x.quantidade });
        continue;
      }
      const { data, error } = await supabaseAdmin.rpc("rpc_cancel_reservation", { p_reservation_id: id, p_actor: botId });
      if (!error && data?.success !== false) {
        aplicados.push(`cancelada a reserva repetida ${id.slice(0, 8)} (mesma viagem)`);
        mudouParaOCliente = true;
      }
    }
    for (const grupo of dup.pendentes) pendenciasTexto.push(`Reservas repetidas na mesma viagem (${grupo.map((i) => i.slice(0, 8)).join(", ")}): a equipe lançou alguma — conferir.`);
    // viagem de hoje que já saiu não é revisada (não há mais o que corrigir)
    const agora = fmtSoHora.format(instante());
    const ativas = reservas.filter((r) =>
      !dup.cancelar.includes(r.id) && !(r.data === hoje && viagemDeHojeJaSaiu(r.direcao, agora))
    );

    // 2) leitura crítica da conversa
    let achados: ReturnType<typeof achadosValidos> = [];
    let observacoes: string | null = null;
    // erro de dia ou sentido (certeza alta) numa viagem próxima: a pendência vai para a faixa vermelha (issue #476)
    let urgente = false;
    if (conversa.prova && ativas.length) {
      const { data: pontos } = await supabaseAdmin.from("route_points").select("code, name, direction, active").is("deleted_at", null);
      const lista = ((pontos ?? []) as Linha[]).filter((p) => p.active !== false);
      const porSentido = {
        ida: lista.filter((p) => p.direction === "ida").map((p) => String(p.code)),
        volta: lista.filter((p) => p.direction === "volta").map((p) => String(p.code)),
      };
      const nomes = Object.fromEntries(lista.map((p) => [p.code, p.name]));
      const { data: costume } = await supabaseAdmin.rpc("rpc_endereco_de_costume", { p_customer_id: customerId });
      const extras = [
        cliente.bot_instructions ? `INSTRUÇÕES DA EQUIPE SOBRE ESTE PASSAGEIRO:\n${cliente.bot_instructions}` : "",
        costume?.ida || costume?.volta ? `ENDEREÇO DE COSTUME: ${JSON.stringify({ ida: costume?.ida ?? null, volta: costume?.volta ?? null })}` : "",
      ].filter(Boolean).join("\n\n");
      // a parte fixa (regras, dia e pontos) fica no cache; o que é deste passageiro vem depois (issue #488)
      const system = sistemaComCache(
        instrucoesDoRevisor({ pontos: lista.map((p) => `- ${p.direction}: ${p.code} = ${p.name}`).join("\n"), hoje }),
        extras,
      );
      const passadas = await viagensPassadas(customerId, hoje, ate);
      const marcaDaEquipe = outro
        ? "QUEM ESCREVE NESTA CONVERSA NÃO É O PASSAGEIRO: é outra pessoa pedindo mudança na reserva que este passageiro marcou. Aponte só o que o pedido dela muda nesta reserva, com o trecho literal.\n\n"
        : equipeConfirmou
        ? 'A EQUIPE ACABOU DE MARCAR "Atualizado ☑️" NA CONVERSA: as reservas têm de ficar como a conversa combinou. Aponte TODA diferença (dia, sentido, ponto, bairro, embarque, desembarque, quantidade), com o trecho literal.\n\n'
        : "";
      const conteudo = `${marcaDaEquipe}PASSAGEIRO: ${cliente.name || "(sem nome)"}\n\nRESERVAS FUTURAS (revise estas):\n${reservasParaOPrompt(ativas, nomes)}\n\nVIAGENS PASSADAS (já feitas; os pedidos delas na conversa NÃO valem para as futuras):\n${passadas}\n\nCONVERSA (mais antiga primeiro):\n${conversa.texto}`;
      // a triagem só fecha a revisão quando não acha nada; a "Atualizado ☑️" da equipe vai direto ao capaz
      let r = !outro && triagem && podeTriar(conversa.falas, equipeConfirmou) ? await ler(system, conteudo, triagem) : null;
      if (r) custo += r.custo;
      if (r && triagemLimpa(r.entrada)) {
        modeloUsado = triagem;
      } else {
        r = await ler(system, conteudo);
        custo += r.custo;
        modeloUsado = MODELO;
      }
      achados = achadosValidos(r.entrada?.achados);
      // observação só vira pendência quando o revisor diz que a equipe precisa agir
      observacoes = r.entrada?.equipe_precisa_agir === true && typeof r.entrada?.observacoes === "string"
        ? r.entrada.observacoes.slice(0, 600)
        : null;
      // 2a) desistência do cliente: cancela sozinho só com todas as travas (issue #490)
      const pedidosDeCancelar = cancelamentosValidos(r.entrada?.cancelamentos);
      const idsDeCancelar = pedidosDeCancelar.map((c) => c.reserva_id).filter((id) => ativas.some((x) => x.id === id));
      const equipeMexeu = await mexidaPelaEquipe(idsDeCancelar, botId, ate);
      for (const x of outro ? [] : ativas) {
        const em = x._bruta.extra_data?.de_outro?.em;
        if (em && !(ate && em > ate) && !(Date.parse(equipeMexeu[x.id]) > Date.parse(em))) equipeMexeu[x.id] = em;
      }
      const desistencias = decidirCancelamentos(pedidosDeCancelar, {
        reservas: ativas,
        conversa: conversa.prova,
        falas: conversa.falas,
        pagas: await reservasPagas(idsDeCancelar, ate),
        confirmadoPelaEquipe: equipeConfirmou,
        mexidaPelaEquipe: equipeMexeu,
      });
      pendenciasTexto.push(...desistencias.pendencias);
      const canceladas: ReservaRevisada[] = [];
      for (const c of desistencias.cancelar) {
        const alvo = ativas.find((x) => x.id === c.reserva_id) as ReservaRevisada;
        const qual = `${alvo.direcao === "ida" ? "Ida" : "Volta"} ${alvo.data}`;
        if (outro) {
          aConfirmar = { cancelar: true };
          continue;
        }
        if (simular) {
          aplicados.push(`[simulação] cancelaria a ${qual}: "${c.evidencia}"`);
          cancelamentos.push({ trip_date: alvo.data, direction: alvo.direcao, quantity: alvo.quantidade });
          continue;
        }
        const { data, error } = await supabaseAdmin.rpc("rpc_cancel_reservation", { p_reservation_id: alvo.id, p_actor: botId });
        if (error || data?.success === false) {
          pendenciasTexto.push(`O cliente desistiu da ${qual} ("${c.evidencia}") e não consegui cancelar: cancele pela Agenda.`);
          continue;
        }
        canceladas.push(alvo);
        aplicados.push(`cancelada a ${qual}: o cliente desistiu ("${c.evidencia}")`);
        evento("revisor_cancelou", { reserva: alvo.id, data: alvo.data, direcao: alvo.direcao });
      }
      if (canceladas.length && chatwootDoDono) {
        await avisarCancelamento(chatwootDoDono, canceladas, cliente.name, hoje).catch((err) =>
          evento("bot_aviso", { aviso: "cancelamento_sem_aviso", erro: String(err).slice(0, 200) })
        );
      }
      // a desistência tratada não vira pendência de novo pela observação do modelo
      if (canceladas.length && canceladas.length === ativas.length) observacoes = null;
      const restantes = ativas.filter((x) => !canceladas.some((c) => c.id === x.id));
      const naMao = await mudancasDaEquipe(ativas.map((x) => x.id), botId, ate);
      // não vale contra o próprio pedido de outra pessoa, que pode pedir de novo
      for (const x of outro ? [] : ativas) naMao[x.id] = comPedidoDeOutro(naMao[x.id], x._bruta.extra_data?.de_outro);
      const decisao = decidirRevisao(achados.filter((a) => restantes.some((x) => x.id === a.reserva_id)), {
        reservas: restantes,
        conversa: conversa.prova,
        hoje,
        pontos: porSentido,
        falas: conversa.falas,
        horaAgora: agora,
        // o que a equipe (ou o Assistente) mudou à mão vence a conversa anterior (issue #389)
        mudancasDaEquipe: naMao,
        confirmadoPelaEquipe: equipeConfirmou,
        // o lugar diz o sentido (issue #426)
        ...(await geografiaDeSaoLuis()),
      });
      for (let c of decisao.correcoes) {
        const alvo = ativas.find((x) => x.id === c.reserva_id) as ReservaRevisada;
        if (outro) {
          const partes = separarPorConfirmacao(c, alvo);
          // cancelamento pedido junto vence a troca de dia
          aConfirmar ??= partes.confirmar;
          if (partes.equipe) pendenciasTexto.push(partes.equipe);
          if (!partes.direta) continue;
          c = partes.direta;
        }
        if (simular) {
          aplicados.push(...c.motivos.map((m) => `[simulação] ${alvo.direcao} ${alvo.data}: ${m}`));
          continue;
        }
        try {
          await aplicarCorrecao(c, alvo, { botId, deOutro: !!outro });
          aplicados.push(...c.motivos);
          diretas.push(c);
          // dia, sentido, ponto, quantidade ou OUTRO endereço geram aviso; completar não (dono, 07/12)
          if (c.data || c.sentido || c.ponto || c.quantidade || enderecoTrocado(alvo, c)) mudouParaOCliente = true;
        } catch (err) {
          pendenciasTexto.push(`Não consegui corrigir ${alvo.direcao} ${alvo.data}: ${String(err).slice(0, 120)} — ${c.motivos.join("; ")}`);
        }
      }
      for (const a of decisao.pendencias) {
        pendenciasTexto.push(`${a.campo}: está "${a.valor_atual ?? "—"}", parece "${a.valor_correto ?? "—"}" (${a.certeza}) — "${a.evidencia}". ${a.explicacao}`);
      }
      if (observacoes) pendenciasTexto.push(`Observação do revisor: ${observacoes}`);
      urgente = pendenciaDeDiaOuSentido(decisao.pendencias, ativas, hoje);
      // 2b) a cidade da Volta conferida pelo código, não só pela leitura (issue #841)
      const textosDoCliente = conversa.falas.filter((f) => f.quem !== "equipe").map((f) => f.texto);
      const cidadeEscrita = cidadeEscritaPeloCliente(textosDoCliente);
      for (const x of outro || cidadeEscrita ? [] : restantes) {
        if (x.tipo !== "passagem" || x.direcao !== "volta" || decisao.correcoes.some((c) => c.reserva_id === x.id && c.ponto)) continue;
        const pontoMudadoPelaEquipe = !!naMao[x.id]?.ponto;
        if (pontoMudadoPelaEquipe || !x.embarque) continue;
        const pistas = cidadeDaVoltaPelasPistas({
          textoDoEmbarque: x.embarque,
          lugares: await lugaresNasCidades(x.embarque),
          historico: await cidadesDasOutrasReservas(customerId, x.id, ate),
          textosAntigos: textosDoCliente,
        });
        const pendencia = cidadeDaVoltaContraAsPistas(x, { cidadeEscrita, pistas, pontoMudadoPelaEquipe });
        if (!pendencia) continue;
        evento("revisor_cidade_contra_as_pistas", { reserva: x.id, ponto: x.ponto, pistas: pistas?.cidade ?? null });
        pendenciasTexto.push(pendencia);
        if (x.data === hoje) urgente = true;
      }
    }

    // 3) preço pela tabela, com os dados já corrigidos
    if (simular) {
      evento("revisor_simulacao", { aplicados: aplicados.length, pendencias: pendenciasTexto.length, custo });
      return { resultado: "simulacao", aplicados, pendencias: pendenciasTexto, achados, custo, modelo: modeloUsado, aConfirmar, diretas, cancelamentos };
    }
    const depois = (await reservasDoCliente(customerId, hoje, botId)).filter((r) => !outro || r.id === outro.reservaId);
    for (const r of depois) {
      const mudou = await conferirPreco(r, { botId });
      if (!mudou) continue;
      aplicados.push(`${r.direcao} ${r.data}: ${mudou}`);
    }

    // 4) cliente vê o resumo atualizado; o resto vira pendência
    if (mudouParaOCliente && chatwootDoDono) {
      await avisarCliente(chatwootDoDono, await reservasDoCliente(customerId, hoje, botId), cliente.name, hoje).catch(() => {});
    }
    if (pendenciasTexto.length) {
      await abrirPendencia(customerId, cliente.phone, pendenciasTexto.join("\n"), assinaturaAntes, urgente);
    }
    const resultado = aplicados.length ? "corrigida" : pendenciasTexto.length ? "pendencia" : "ok";
    const { data: assinatura } = await supabaseAdmin.rpc("fn_assinatura_revisao", { p_customer_id: customerId });
    await gravar({
      assinatura: assinatura ?? assinaturaAntes,
      resultado,
      achados,
      aplicados,
      observacoes,
      modelo: conversa.prova ? modeloUsado : null,
      custo,
    });
    evento("revisor_cliente", { resultado, aplicados: aplicados.length, pendencias: pendenciasTexto.length, custo, equipe: equipeConfirmou });
    return { resultado, aplicados, pendencias: pendenciasTexto.length, aConfirmar, diretas };
  } catch (err) {
    // simulação não grava nada
    if (!simular) await gravar({
      assinatura: assinaturaAntes,
      resultado: "erro",
      erro: String(err).slice(0, 500),
      custo,
    });
    evento("bot_erro", { etapa: "revisor", erro: String(err).slice(0, 300) });
    // a IA recusou ou caiu: aviso único "IA fora do ar" (issue #462)
    if (!momento && falhaDoServicoDaIa(String(err))) await situacaoDaIa(String(err));
    return { resultado: "erro", erro: String(err) };
  }
}

/** Uma rodada da rotina: revisa até `limite` passageiros, dentro do teto do mês. */
export async function rodadaDoRevisor(limite = 6, opcoes: { simular?: boolean } = {}) {
  const [gasto, teto] = await Promise.all([gastoDoMes(), tetoDoMes()]);
  if (gasto >= teto) {
    evento("revisor_teto", { gasto, teto });
    return { revisados: 0, motivo: "teto do mês atingido" };
  }
  const { data, error } = await supabaseAdmin.rpc("fn_clientes_para_revisar", { p_limite: limite });
  if (error) throw new Error(`fn_clientes_para_revisar: ${error.message}`);
  const fila = (data ?? []) as Linha[];
  const resultados: string[] = [];
  for (const c of fila) {
    const r = await revisarCliente(c.customer_id, c.assinatura, opcoes);
    resultados.push(opcoes.simular ? JSON.stringify(r) : String(r.resultado));
  }
  evento("revisor_rodada", { revisados: fila.length, resultados });
  return { revisados: fila.length, resultados };
}

/**
 * "Atualizado ☑️" da equipe na conversa (issue #410): revisa o passageiro NA HORA, com a marca
 * como confirmação (corrige com certeza média, inclusive dia e sentido). Sem reserva futura,
 * devolve `semReserva` — quem chamou lança como Agendado. Nada mudou: pendência avisando.
 */
export async function revisarPelaMarca(entrada: { telefone: string; chatwootConversationId: number }) {
  try {
    const { data: clienteId } = await supabaseAdmin.rpc("fn_cliente_por_telefone", { p_telefone: entrada.telefone });
    if (!clienteId) return { semReserva: true };
    const { data: assinatura } = await supabaseAdmin.rpc("fn_assinatura_revisao", { p_customer_id: clienteId });
    const r = await revisarCliente(String(clienteId), String(assinatura ?? ""), { equipeConfirmou: true });
    evento("bot_atualizado", { conversa: entrada.chatwootConversationId, resultado: r.resultado });
    if ((r as { semReserva?: boolean }).semReserva) return { semReserva: true };
    if (r.resultado === "ok") {
      await supabaseAdmin.rpc("rpc_open_support_ticket", {
        p_subject: "Atualizado ☑️ não mudou nada",
        p_detail:
          "O revisor leu a conversa e as reservas futuras já batem com o que foi combinado (ou o que mudou não está escrito na conversa: áudio, ligação). Confira e ajuste pela Agenda se precisar.",
        p_phone: entrada.telefone,
        p_customer_id: clienteId,
        p_source: "whatsapp",
        p_meta: { chatwoot_conversation_id: entrada.chatwootConversationId, atualizado: true },
      });
    }
    return { semReserva: false, resultado: r.resultado };
  } catch (err) {
    evento("bot_erro", { etapa: "atualizado", erro: String(err).slice(0, 300) });
    return { semReserva: false, resultado: "erro" };
  }
}

// ---------------------------------------------------------------------------
// Passagem que OUTRA pessoa marcou (issue #608). Estado na pendência (support_tickets.meta).
// ---------------------------------------------------------------------------

const ASSUNTO_DE_OUTRO = "Passagem marcada por outra pessoa";
const ASSUNTO_CONFIRMAR = "Confirmar com quem marcou";

/** Liga em settings.reserva_de_outro = {ativo: true}. Sem a linha, desligado. */
async function reservaDeOutroLigada(): Promise<boolean> {
  const { data } = await supabaseAdmin.from("settings").select("value").eq("key", "reserva_de_outro").maybeSingle();
  return data?.value?.ativo === true;
}

async function pendenciasDeOutro(chatwoot: number): Promise<Linha[]> {
  const { data, error } = await supabaseAdmin
    .from("support_tickets")
    .select("id, status, meta")
    .eq("meta->>reserva_de_outro", "true")
    .eq("meta->>chatwoot_conversation_id", String(chatwoot))
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) throw new Error(`support_tickets: ${error.message}`);
  return (data ?? []) as Linha[];
}

/** Há pedido desta conversa sobre a reserva de outro telefone? Então Agendado/Atualizado não lança outra. */
export async function pedidoDeOutroDaConversa(chatwoot: number): Promise<boolean> {
  try {
    return (await pendenciasDeOutro(chatwoot)).some((t) => travaVale(t));
  } catch (err) {
    evento("bot_erro", { etapa: "reserva_de_outro_consulta", erro: String(err).slice(0, 300) });
    return false;
  }
}

async function salvarEstado(
  aberta: Linha | null,
  entrada: { telefone: string; chatwootConversationId: number },
  assunto: string,
  detalhe: string,
  meta: Linha,
  resolver = false,
) {
  const completo: Linha = { ...(aberta?.meta ?? {}), em: new Date().toISOString(), ...meta, reserva_de_outro: true, chatwoot_conversation_id: entrada.chatwootConversationId };
  let id = aberta?.id;
  if (!id) {
    const { error } = await supabaseAdmin.rpc("rpc_open_support_ticket", {
      p_subject: assunto,
      p_detail: detalhe,
      p_phone: entrada.telefone,
      p_customer_id: null,
      p_source: "whatsapp",
      p_meta: completo,
    });
    if (error) throw new Error(`pendência: ${error.message}`);
    id = (await pendenciasDeOutro(entrada.chatwootConversationId))[0]?.id;
  }
  const { error } = await supabaseAdmin
    .from("support_tickets")
    .update({
      subject: assunto,
      detail: detalhe.slice(0, 1500),
      meta: completo,
      ...(resolver ? { status: "resolvida", resolved_at: new Date().toISOString() } : {}),
    })
    .eq("id", id);
  if (error) throw new Error(`pendência: ${error.message}`);
  return { id, meta: completo } as Linha;
}

const naoEnviado = (texto: string) => ` NÃO foi enviado ao cliente (aviso desligado ou falha): mande "${texto}"`;

async function reservasDoTelefone(telefone: string) {
  const { data: bot } = await supabaseAdmin.from("users").select("id").eq("name", "Bot WhatsApp").maybeSingle();
  const botId: string | null = bot?.id ?? null;
  const { data: clienteId, error } = await supabaseAdmin.rpc("fn_cliente_por_telefone", { p_telefone: telefone });
  if (error) throw new Error(`fn_cliente_por_telefone: ${error.message}`);
  const reservas = clienteId ? await reservasDoCliente(String(clienteId), diaCivil(new Date()), botId) : [];
  return { clienteId: clienteId ? String(clienteId) : null, reservas, botId };
}

/** A conversa já lançou alguma reserva futura (para outra pessoa, por exemplo)? */
async function conversaTemReservaFutura(conversationId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("reservation_drafts")
    .select("reservations!inner(status, trips!inner(trip_date))")
    .eq("conversation_id", conversationId)
    .in("reservations.status", ["confirmada", "pendente"])
    .gte("reservations.trips.trip_date", diaCivil(new Date()))
    .limit(1);
  if (error) throw new Error(`reservation_drafts: ${error.message}`);
  return !!data?.length;
}

/**
 * Cliente sem passagem no telefone: a IA (triagem barata) diz se ele fala da passagem que outra pessoa
 * marcou. Sem o número, pergunta; com ele, altera pelo revisor o que é direto e pede o sim de quem
 * marcou para cancelar ou trocar o dia/sentido. `simular` devolve o plano sem gravar nem enviar.
 */
export async function tratarReservaDeOutro(
  entrada: { telefone: string; chatwootConversationId: number; conversationId: string },
  opcoes: { simular?: boolean } = {},
) {
  const simular = opcoes.simular === true;
  // pedido já reconhecido: um erro depois disso vira pendência, não silêncio
  let reconhecido: string | null = null;
  let aberta: Linha | null = null;
  try {
    if (!simular && !(await reservaDeOutroLigada())) return { resultado: "desligado" };
    if ((await reservasDoTelefone(entrada.telefone)).reservas.length) return { resultado: "tem_reserva" };
    if (await conversaTemReservaFutura(entrada.conversationId)) return { resultado: "tem_reserva" };

    const tickets = await pendenciasDeOutro(entrada.chatwootConversationId);
    aberta = tickets.find((t) => t.status === "aberta" && travaVale(t)) ?? null;
    if (aberta && aberta.meta?.aguardando !== "cliente") return { resultado: "em_andamento" };
    // o que já foi aplicado não conta de novo ("mais uma" não soma duas vezes)
    const aplicadoEm = Math.max(0, ...tickets.map((t) => Date.parse(t.meta?.aplicado_em ?? 0) || 0));
    const desde = new Date(Math.max(Date.now() - JANELA_MS, aplicadoEm)).toISOString();
    const falas = (await conversaDoCliente(entrada.telefone, desde)).falas.filter((f) => f.quem === "cliente");
    if (!falas.length) return { resultado: "sem_falas" };
    const informado = telefoneInformado(falas, entrada.telefone);
    const numero = informado && informado !== "dois" ? informado.telefone : informado;

    if (!simular) {
      const { data: conv } = await supabaseAdmin.from("whatsapp_conversations").select("state").eq("id", entrada.conversationId).maybeSingle();
      const triagens = proximaTriagem(conv?.state?.triagem_outro, numero);
      if (!triagens) return { resultado: "sem_triagem" };
      await supabaseAdmin
        .from("whatsapp_conversations")
        .update({ state: { ...(conv?.state ?? {}), triagem_outro: triagens } })
        .eq("id", entrada.conversationId);
    }
    const lida = await chamarRevisor(
      sistemaComCache(INSTRUCOES_TRIAGEM, ""),
      `MENSAGENS DO CLIENTE (mais antiga primeiro):\n${falas.map((f) => f.texto.slice(0, 600)).join("\n")}`,
      TRIAGEM || MODELOS.rapido,
      FERRAMENTA_TRIAGEM,
    );
    // fora de revisoes_reservas: o custo desta chamada só fica em ia_custos (a revisão abaixo grava o dela lá)
    await registrarCustoDaIa("revisor", TRIAGEM || MODELOS.rapido, lida.uso, {
      conversationId: entrada.chatwootConversationId,
      operacaoId: crypto.randomUUID(),
      latenciaMs: lida.latenciaMs,
    });
    const triagem = triagemValida(lida.entrada);
    evento("reserva_de_outro_triagem", { conversa: entrada.chatwootConversationId, acao: triagem?.acao ?? null, custo: lida.custo });
    if (!triagem || triagem.acao === "outro") return { resultado: "nao_e", custo: lida.custo };
    const pedido = `Pediram (${triagem.acao}): "${triagem.trecho}".`;
    reconhecido = pedido;
    // o que foi lido até aqui; o que chegar durante o processamento continua valendo
    const lidoAte = new Date(Date.parse(falas[falas.length - 1].em) + 1).toISOString();

    if (!numero || numero === "dois") {
      const perguntas = Number(aberta?.meta?.perguntas ?? 0);
      // sem número, uma pergunta; com dois números, mais uma. Depois é da equipe.
      if (perguntas >= (numero === "dois" ? 2 : 1)) return { resultado: "ja_perguntou" };
      if (simular) return { resultado: "perguntaria", triagem, envia: PERGUNTA_QUEM_MARCOU };
      const foi = await avisarTexto(entrada.chatwootConversationId, PERGUNTA_QUEM_MARCOU);
      await salvarEstado(aberta, entrada, ASSUNTO_DE_OUTRO, `${pedido}${foi ? " Perguntei quem marcou." : naoEnviado(PERGUNTA_QUEM_MARCOU)}`, {
        perguntas: perguntas + 1,
        aguardando: "cliente",
      });
      return { resultado: "perguntou" };
    }

    const dono = await reservasDoTelefone(numero);
    const passagens = dono.reservas.filter((r) => r.tipo === "passagem");
    if (passagens.length !== 1 || !dono.clienteId) {
      if (simular) return { resultado: "equipe", triagem, telefone: numero, reservas: passagens.length };
      await salvarEstado(aberta, entrada, ASSUNTO_DE_OUTRO, `${pedido} Há ${passagens.length} passagens futuras no telefone ${numero}: ajuste pela Agenda.`, {
        telefone_dono: numero,
        aguardando: "equipe",
      });
      return { resultado: "equipe" };
    }
    const r = passagens[0];
    const estado = { telefone_dono: numero, reserva_id: r.id };
    if (triagem.acao === "consultar") {
      if (simular) return { resultado: "consultaria", triagem, envia: passagemMarcada(r) };
      const foi = await avisarTexto(entrada.chatwootConversationId, passagemMarcada(r));
      await salvarEstado(
        aberta,
        entrada,
        ASSUNTO_DE_OUTRO,
        `${pedido}${foi ? "" : naoEnviado(passagemMarcada(r))}`,
        { ...estado, aplicado_em: lidoAte, aguardando: "equipe" },
        foi,
      );
      return { resultado: "consultou" };
    }

    // marca "em andamento" antes do modelo capaz: outra leva ao mesmo tempo não soma de novo
    if (!simular) aberta = await salvarEstado(aberta, entrada, ASSUNTO_DE_OUTRO, `${pedido} O bot está conferindo; se isto ficar aqui, confira pela Agenda.`, { ...estado, aguardando: "bot" });
    const { data: assinatura } = await supabaseAdmin.rpc("fn_assinatura_revisao", { p_customer_id: dono.clienteId });
    const revisao = await revisarCliente(dono.clienteId, String(assinatura ?? ""), {
      simular,
      pedidoDeOutro: { telefone: entrada.telefone, reservaId: r.id, desde },
    });
    if (revisao.resultado === "erro") throw new Error("o revisor falhou");
    const mudanca = revisao.aConfirmar ?? null;
    const diretas = revisao.diretas ?? [];
    const doDono = await conversaDoCliente(numero);
    const ultima = doDono.falas.filter((f) => f.quem === "cliente").at(-1)?.em;
    // fora da janela de 24 h do WhatsApp (ou sem conversa) não dá para perguntar: vai para a equipe
    let podePerguntar = (await avisoLigado()) && !!doDono.chatwoot && doDono.chatwoot !== entrada.chatwootConversationId &&
      !!ultima && Date.now() - Date.parse(ultima) < 24 * 3600 * 1000;
    if (simular) {
      return { resultado: "simulacao", triagem, telefone: numero, revisao, pergunta: mudanca && podePerguntar ? pedidoAoDono(mudanca, r) : null };
    }

    const aplicado = diretas.length ? { aplicado_em: lidoAte } : {};
    let faltou = "";
    if (diretas.length) {
      const nova = diretas.find((c) => c.quantidade != null)?.quantidade;
      const depois = (await reservasDoTelefone(numero)).reservas.find((x) => x.id === r.id) ?? r;
      await chatwootClient
        .postMessage(entrada.chatwootConversationId, `🤖 Bot alterou a reserva do telefone ${numero}: ${diretas.flatMap((c) => c.motivos).join("; ")}`, { private: true })
        .catch((err) => evento("bot_aviso", { aviso: "nota_do_bot", erro: String(err).slice(0, 200) }));
      const texto = nova ? mensagemDeSoma(depois, nova) : passagemMarcada(depois);
      if (!(await avisarTexto(entrada.chatwootConversationId, texto))) faltou += naoEnviado(texto);
      if (!(await avisoLigado())) faltou += " Quem marcou também não recebeu o resumo.";
    }
    if (mudanca) {
      if (podePerguntar) podePerguntar = await avisarTexto(doDono.chatwoot as number, pedidoAoDono(mudanca, r));
      if (!(await avisarTexto(entrada.chatwootConversationId, VOU_CONFIRMAR))) faltou += naoEnviado(VOU_CONFIRMAR);
      await salvarEstado(
        aberta,
        entrada,
        podePerguntar ? ASSUNTO_DE_OUTRO : ASSUNTO_CONFIRMAR,
        `${pedido} Reserva do telefone ${numero}. ${podePerguntar ? "Perguntei a quem marcou; aguardando." : "Confirme com quem marcou antes de mudar."}${faltou}`,
        {
          ...estado,
          ...aplicado,
          mudanca,
          aguardando: podePerguntar ? "dono" : "equipe",
          conversa_dono: podePerguntar ? doDono.chatwoot : null,
          pedido_em: new Date().toISOString(),
        },
      );
      return { resultado: podePerguntar ? "perguntou_ao_dono" : "equipe" };
    }
    const resolvido = diretas.length > 0 && !revisao.pendencias && !faltou;
    await salvarEstado(
      aberta,
      entrada,
      ASSUNTO_DE_OUTRO,
      `${pedido} Reserva do telefone ${numero}. ${resolvido ? "Alterada pelo bot." : "Confira pela Agenda."}${faltou}`,
      { ...estado, ...aplicado, aguardando: "equipe" },
      resolvido,
    );
    return { resultado: resolvido ? "alterou" : "equipe" };
  } catch (err) {
    evento("bot_erro", { etapa: "reserva_de_outro", erro: String(err).slice(0, 300) });
    if (reconhecido && !simular) {
      await salvarEstado(aberta, entrada, ASSUNTO_DE_OUTRO, `${reconhecido} O bot falhou: confira pela Agenda e responda ao cliente.`, { aguardando: "equipe" })
        .catch((e) => evento("bot_erro", { etapa: "reserva_de_outro_pendencia", erro: String(e).slice(0, 300) }));
    }
    return { resultado: "erro" };
  }
}

/**
 * Quem marcou respondeu à pergunta: a IA lê se concordou; com um sim claro, aplica SÓ aquela mudança
 * naquela reserva. `true` = a mensagem era a resposta (sim ou não).
 */
export async function responderPedidoAoDono(chatwoot: number): Promise<boolean> {
  try {
    if (!(await reservaDeOutroLigada())) return false;
    const { data: tickets } = await supabaseAdmin
      .from("support_tickets")
      .select("id, phone, meta")
      .eq("status", "aberta")
      .eq("meta->>reserva_de_outro", "true")
      .eq("meta->>aguardando", "dono")
      .eq("meta->>conversa_dono", String(chatwoot))
      .limit(2);
    // duas perguntas em aberto para a mesma pessoa: um "sim" não diz qual; fica com a equipe
    if (tickets?.length !== 1) return false;
    const t = tickets[0] as Linha;
    // pergunta com mais de 2 h: um "sim" solto não vale mais; fica a pendência
    if (!travaVale({ status: "aberta", meta: t.meta })) return false;
    const m = t.meta as Linha;
    const mudanca = m.mudanca as Mudanca;
    const { reservas, botId } = await reservasDoTelefone(String(m.telefone_dono));
    const desdeAPergunta = await conversaDoCliente(String(m.telefone_dono), String(m.pedido_em));
    if (!desdeAPergunta.falas.some((f) => f.quem === "cliente")) return false;
    const r = reservas.find((x) => x.id === m.reserva_id);
    const entrada = { telefone: String(t.phone), chatwootConversationId: Number(m.chatwoot_conversation_id) };
    const paraEquipe = async (detalhe: string) => {
      await salvarEstado(t, entrada, ASSUNTO_CONFIRMAR, `${detalhe} Reserva do telefone ${m.telefone_dono}.`, { aguardando: "equipe" });
      return true;
    };
    if (!r) return await paraEquipe("A reserva não está mais ativa.");
    const lida = await chamarRevisor(
      sistemaComCache(INSTRUCOES_RESPOSTA, ""),
      `PERGUNTA: ${pedidoAoDono(mudanca, r)}\n\nCONVERSA DEPOIS DA PERGUNTA:\n${desdeAPergunta.texto}`,
      TRIAGEM || MODELOS.rapido,
      FERRAMENTA_RESPOSTA,
    );
    await registrarCustoDaIa("revisor", TRIAGEM || MODELOS.rapido, lida.uso, {
      conversationId: chatwoot,
      operacaoId: crypto.randomUUID(),
      latenciaMs: lida.latenciaMs,
    });
    const resposta = lida.entrada?.resposta;
    evento("reserva_de_outro_resposta", { conversa: chatwoot, resposta: resposta ?? null, custo: lida.custo });
    if (resposta === "nao") return await paraEquipe("Quem marcou NÃO autorizou: a reserva fica como está. Avise quem pediu.");
    if (resposta !== "sim") return false;
    const mexida = (await mexidaPelaEquipe([r.id], botId))[r.id];
    if (mexida && Date.parse(mexida) > Date.parse(m.pedido_em)) {
      return await paraEquipe("Autorizado, mas a equipe mexeu na reserva depois do pedido: confira.");
    }
    const hoje = diaCivil(new Date());
    if (mudanca.cancelar) {
      if ((await reservasPagas([r.id])).length) return await paraEquipe("Autorizado o cancelamento, mas a reserva está paga.");
      const { data, error } = await supabaseAdmin.rpc("rpc_cancel_reservation", { p_reservation_id: r.id, p_actor: botId });
      if (error || data?.success === false) return await paraEquipe("Autorizado, mas não consegui cancelar.");
      const texto = mensagemDeCancelamento([r], { hoje }) as string;
      for (const c of [chatwoot, entrada.chatwootConversationId]) {
        if (!(await avisarTexto(c, texto))) return await paraEquipe(`Cancelada com autorização.${naoEnviado(texto)}`);
      }
    } else {
      try {
        await aplicarCorrecao(mudanca as Correcao, r, { botId, deOutro: true });
      } catch (err) {
        return await paraEquipe(`Autorizado, mas não consegui mudar: ${String(err).slice(0, 120)}.`);
      }
      const depois = (await reservasDoTelefone(String(m.telefone_dono))).reservas.find((x) => x.id === r.id);
      if (depois) {
        await avisarCliente(chatwoot, [depois], null, hoje).catch(() => {});
        if (!(await avisarTexto(entrada.chatwootConversationId, passagemMarcada(depois)))) {
          return await paraEquipe(`Mudança feita com autorização.${naoEnviado(passagemMarcada(depois))}`);
        }
      }
    }
    await salvarEstado(t, entrada, ASSUNTO_DE_OUTRO, "Quem marcou autorizou; mudança feita pelo bot.", { aplicado_em: new Date().toISOString() }, true);
    return true;
  } catch (err) {
    evento("bot_erro", { etapa: "resposta_de_quem_marcou", erro: String(err).slice(0, 300) });
    return false;
  }
}
