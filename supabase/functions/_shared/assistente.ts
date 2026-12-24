// supabase/functions/_shared/assistente.ts
//
// Assistente da equipe (issue #288) — a parte com I/O. Lê o app com as
// permissões de QUEM ESTÁ LOGADO (cliente Supabase com o token da pessoa:
// RLS e as travas das RPCs valem igual à Agenda) e só PROPÕE gravações: cada
// ação vira uma proposta no banco (rpc_assistente_propor); quem grava é o banco,
// por id, em decidirProposta (rpc_assistente_decidir) depois do "Confirmar".
// Preço: sempre derivado aqui pela tabela (valorDoPedido), nunca valor_dito nem
// o que o navegador mandou. Regras puras em assistentePuro.ts / propostaPura.ts.

import { avaliarRetomada, resumoDaRetomada, sessaoDaRetomada } from "./retomadaPura.ts";
import { avaliarRetomadaDeOperacao, entradaDeCriacao, type LeituraDaOperacao, resumoDaRetomadaDeOperacao } from "./dadosDaOperacaoPura.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { acharPonto, lugaresNasCidades, valorDoPedido } from "./precoDoPedido.ts";
import {
  areaDoDesembarque,
  calendarioParaOPrompt,
  cronogramaParaTexto,
  cronogramaValido,
  diaCivil,
  somarDias,
} from "./agentePuro.ts";
import { montarFatos } from "./botAnswer.ts";
import { blocoDasLicoes } from "./botLicoes.ts";
import {
  type Acao,
  type AcaoCriar,
  type AcaoMudar,
  custoUsd,
  descreverAcao,
  escolherModelo,
  FERRAMENTAS_DO_ASSISTENTE,
  instrucoesDoAssistente,
  gravarSemDerrubar,
  linhasDaConversa,
  MODELOS,
  type MensagemDoChat,
  palavrasDaBusca,
  reservasParecidas,
  type Uso,
  validarCriacao,
  validarMudanca,
  validarLicao,
  validarLugar,
  validarCorrecao,
  validarCostume,
  validarInstrucaoDoCliente,
  validarMemoria,
  type PreviaDaLicao,
} from "./assistentePuro.ts";
import { comTextoDasMedidas, TEMAS_DE_ANALISE } from "./analisePura.ts";
import { blocoDaMemoria, LIMITES_DO_CONTEXTO } from "./memoriaPura.ts";
import { categoriaDaLicao, riscoDaLicao, riscoDoConhecimento, tiposDaCategoria } from "./conhecimentoPuro.ts";
import { autorizar, ferramentasPermitidas } from "./autorizacaoPura.ts";
import { rotasUsadas, rotear } from "./roteador.ts";
import { estadoPadrao, type RespostaDoMotor } from "./contratoArion.ts";
import { decidirPropostaVia, type Decidida, encerrarPendentesDaCorrecao, gravarPropostaVia, idDaCorrecao } from "./assistenteDecidir.ts";
import { argsDeCriacao, argsDeMudanca, codigoParaTexto, type PropostaParaGravar, resumoEstruturado, valorSolicitado } from "./propostaPura.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { lugaresContraOSentido } from "./ladoDaRota.ts";
import { comRetentativa } from "./retentativaPura.ts";
import { variantesTelefone } from "./telefone.ts";
import { whatsappService } from "./whatsappService.ts";

// biome-ignore lint/suspicious/noExplicitAny: linhas do banco e respostas da API
type Linha = Record<string, any>;

export type Contexto = {
  /** cliente Supabase com o token de quem está logado */
  db: SupabaseClient;
  userId: string;
  papel: string;
  hoje: string;
  pontos: { ida: string[]; volta: string[] };
  pontosCompletos: { ida: Linha[]; volta: Linha[] };
  areas: { ida: { code: string; label: string }[]; volta: { code: string; label: string }[] };
  nomesDosPontos: Record<string, string>;
  acoes: Acao[];
  /** erros registrados nesta resposta para o Claude corrigir (issue #516) */
  correcoes: { id: string; o_que_errou: string; o_certo: string }[];
  /** lido como servidor (Siri): as RPCs não veem auth.uid(), a autoria vai em p_actor/p_created_by */
  servidor: boolean;
  /** o que o assistente sabe da empresa (issue #295) */
  conhecimento: { fatos: string; licoes: string; cronograma: string };
  /** canal do pedido e id que liga logs, proposta e operação (um por pedido) */
  origem: "web" | "voz";
  correlationId: string;
  /** proposta que o usuário está corrigindo (web): a PRIMEIRA proposta criada no turno a substitui */
  corrigePropostaId: string | null;
  /** nomes das ferramentas que passaram por rotear + autorizar nesta resposta (vira `rotas`) */
  ferramentas: string[];
};

/** Dados do sistema, lições aprovadas e cronograma — o mesmo que o bot do WhatsApp sabe. Nunca derruba o assistente. */
async function carregarConhecimento(): Promise<Contexto["conhecimento"]> {
  const [fatos, licoes, cfg] = await Promise.all([
    montarFatos().then((f) => f.fatos).catch(() => ""),
    blocoDasLicoes(["operacao", "fato", "negocio", "fluxo_agendamento", "situacao"], { max: 30, maxChars: 5000 }).catch(() => ""),
    supabaseAdmin.from("settings").select("key, value").in("key", ["trip_schedule", "monday_adjustment", "driver_contact"]),
  ]);
  const valor = (k: string) => (cfg.data ?? []).find((c: Linha) => c.key === k)?.value;
  const segunda = valor("monday_adjustment");
  const motorista = valor("driver_contact");
  const contato = motorista?.phone || motorista?.telefone || (typeof motorista === "string" ? motorista : "");
  const cronograma = [
    cronogramaParaTexto(cronogramaValido(valor("trip_schedule")), segunda?.active ? Number(segunda.hours) || 0 : 0),
    contato ? `Contato do motorista (para passar ao cliente que insistir em saber onde a van está): ${motorista?.name ?? ""} ${contato}`.trim() : "",
  ].filter(Boolean).join("\n");
  return { fatos, licoes, cronograma };
}

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

export async function montarContexto(
  db: SupabaseClient,
  userId: string,
  papel: string,
  canal: { origem: "web" | "voz"; correlationId: string },
): Promise<Contexto> {
  const [ida, volta, areasIda, areasVolta, conhecimento] = await Promise.all([
    whatsappService.listRoutePoints("ida"),
    whatsappService.listRoutePoints("volta"),
    whatsappService.listDropoffAreas("ida"),
    whatsappService.listDropoffAreas("volta"),
    carregarConhecimento(),
  ]);
  const ativos = (l: Linha[] | null) => (l ?? []).filter((p) => p.active !== false);
  const nomes: Record<string, string> = {};
  for (const p of [...ativos(ida), ...ativos(volta)]) nomes[String(p.code)] = String(p.name);
  return {
    db,
    userId,
    papel,
    hoje: diaCivil(new Date()),
    pontos: { ida: ativos(ida).map((p) => String(p.code)), volta: ativos(volta).map((p) => String(p.code)) },
    pontosCompletos: { ida: ativos(ida), volta: ativos(volta) },
    areas: {
      ida: (areasIda ?? []) as { code: string; label: string }[],
      volta: (areasVolta ?? []) as { code: string; label: string }[],
    },
    nomesDosPontos: nomes,
    acoes: [],
    correcoes: [],
    servidor: db === supabaseAdmin,
    conhecimento,
    origem: canal.origem,
    correlationId: canal.correlationId,
    corrigePropostaId: null,
    ferramentas: [],
  };
}

const telefonesDe = (t: string) => {
  const v = variantesTelefone(t).filter(Boolean);
  return { semDdi: v, comDdi: v.map((x) => `55${x}`) };
};
const CAMPOS_RESERVA =
  "id, customer_id, data, direcao, pontoId, bairro, localExato, desembarque, quantidade, valorUnit, valorTotal, status, tipo, nome, telefone, pago, extra";
const resumoDaReserva = (r: Linha, nomes: Record<string, string>) =>
  `${r.direcao === "ida" ? "Ida" : "Volta"} ${String(r.data).split("-").reverse().slice(0, 2).join("/")} · ${r.nome || "(sem nome)"} · ${
    nomes[r.pontoId] ?? r.pontoId ?? "encomenda"
  }${r.localExato ? `, ${r.localExato}` : ""}`;

async function buscarReserva(ctx: Contexto, id: string): Promise<Linha | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await ctx.db.from("v_reservations_flat").select(CAMPOS_RESERVA).eq("id", id).maybeSingle();
  return data ?? null;
}

/** Preço de uma reserva nova pela tabela (mesma regra do bot). null = sem valor. */
async function precoDaCriacao(ctx: Contexto, a: Omit<AcaoCriar, "valor_unitario" | "aviso">) {
  if (a.tipo_reserva === "encomenda") return { valor: null, aviso: null };
  if (a.sentido === "ida" && /a confirmar/i.test(a.embarque ?? "")) {
    return { valor: null, aviso: "Sem endereço: entra sem valor até o cliente confirmar onde embarca." };
  }
  const ponto = acharPonto(ctx.pontosCompletos[a.sentido], a.ponto);
  if (!ponto) return { valor: null, aviso: "Ponto não reconhecido para calcular o valor." };
  const v = await valorDoPedido(ponto, { bairro: a.bairro, endereco: a.embarque, desembarque: a.desembarque ?? "" });
  if (v.ok) return { valor: v.preco, aviso: v.trecho ? `Valor do trecho ${v.trecho}.` : null };
  return { valor: null, aviso: `Sem valor na tabela: ${String(v.erro?.erro ?? "confira o preço").slice(0, 160)}` };
}

/** Novo valor de uma mudança que mexe no embarque/desembarque (null = mantém o atual). */
async function precoDaMudanca(ctx: Contexto, atual: Linha, m: Omit<AcaoMudar, "tipo" | "reserva_id" | "resumo_atual" | "valor_unitario">) {
  if (atual.tipo === "encomenda") return null;
  // só conta como mudança de ponto/sentido o que difere da reserva (o mesmo vale na releitura da confirmação)
  const mudaPonto = !!m.novo_ponto && m.novo_ponto !== atual.pontoId;
  const mudaSentido = !!m.novo_sentido && m.novo_sentido !== atual.direcao;
  if (!(mudaPonto || mudaSentido || m.bairro || m.embarque || m.desembarque)) return null;
  const sentido = (m.novo_sentido ?? atual.direcao) as "ida" | "volta";
  const ponto = acharPonto(ctx.pontosCompletos[sentido], m.novo_ponto ?? atual.pontoId);
  if (!ponto) return null;
  const v = await valorDoPedido(ponto, {
    bairro: m.bairro ?? atual.bairro,
    endereco: m.embarque ?? atual.localExato,
    desembarque: m.desembarque ?? atual.desembarque ?? "",
  });
  return v.ok ? v.preco : null;
}

/** Prévia do ensino pelo banco (rpc_licao_previa, com o ator); o risco só sobe: se o banco falha, vale o espelho puro. Nunca derruba o pedido. */
async function previaDaLicao(ctx: Contexto, a: { licao_tipo: string; titulo: string; conteudo: string }): Promise<PreviaDaLicao> {
  const local: PreviaDaLicao = { categoria: categoriaDaLicao(a.licao_tipo), risco: riscoDaLicao(a.licao_tipo, a.titulo, a.conteudo), parecidas: [], mesmo_titulo: null };
  let previa = local;
  let origem = "local";
  try {
    const { data } = await supabaseAdmin.rpc("rpc_licao_previa", { p_actor: ctx.userId, p_tipo: a.licao_tipo, p_titulo: a.titulo, p_conteudo: a.conteudo });
    if (data?.success) {
      origem = "banco";
      const m = data.mesmo_titulo as Linha | null;
      previa = {
        categoria: String(data.categoria ?? local.categoria),
        risco: data.risco === "critico" || local.risco === "critico" ? "critico" : "baixo",
        parecidas: ((data.conflitos ?? []) as Linha[]).map((l) => ({ id: String(l.id), title: String(l.title) })),
        mesmo_titulo: m ? { id: String(m.id), status: String(m.status), conflito: m.conflito === true } : null,
      };
    }
  } catch { /* fica o espelho puro */ }
  evento("assistente_licao_previa", { correlation_id: ctx.correlationId, risco: previa.risco, conflitos: previa.parecidas.length + (previa.mesmo_titulo?.conflito ? 1 : 0), origem });
  return previa;
}

// ---------------------------------------------------------------------------
// Ferramentas
// ---------------------------------------------------------------------------

async function executarFerramenta(nome: string, a: Linha, ctx: Contexto): Promise<unknown> {
  // o roteador diz o que é a ferramenta; autorizar é o ÚNICO ponto que confere o papel (o banco continua a autoridade)
  const rota = rotear(nome);
  if (!rota.ok) return { ok: false, erro: rota.erro };
  if (rota.rota.natureza === "execucao") return { ok: false, erro: "Gravar só acontece por proposta confirmada." };
  const aut = autorizar(ctx.papel, nome, { servidor: ctx.servidor });
  if (!aut.ok) return { ok: false, erro: aut.erro };
  ctx.ferramentas.push(nome);
  evento("assistente_ferramenta", { correlation_id: ctx.correlationId, ferramenta: nome, motor: rota.rota.motor, natureza: rota.rota.natureza });
  switch (nome) {
    case "buscar_cliente": {
      let q = ctx.db.from("customers").select("id, name, phone, phone_secondary, bot_instructions").is("deleted_at", null).limit(8);
      if (a.telefone) {
        const { semDdi } = telefonesDe(String(a.telefone));
        if (!semDdi.length) return { ok: false, erro: "telefone inválido" };
        q = q.or(`phone.in.(${semDdi.join(",")}),phone_secondary.in.(${semDdi.join(",")})`);
      } else if (a.nome) {
        // o nome inteiro; se não achar, cada palavra ("Iara Santo Antônio" acha a Iara)
        const palavras = palavrasDaBusca(String(a.nome));
        const filtro = [String(a.nome), ...palavras]
          .map((p) => p.replace(/[%_,()]/g, " ").trim())
          .filter(Boolean)
          .map((p) => `name.ilike.%${p}%`)
          .join(",");
        q = q.or(filtro);
      } else return { ok: false, erro: "informe telefone ou nome" };
      const { data: clientes, error } = await q;
      if (error) return { ok: false, erro: error.message };
      if (!clientes?.length) return { ok: true, clientes: [], nota: "Nenhum cliente com esse telefone/nome." };
      const { data: reservas } = await ctx.db
        .from("v_reservations_flat")
        .select(CAMPOS_RESERVA)
        .in("customer_id", clientes.map((c: Linha) => c.id))
        .gte("data", ctx.hoje)
        .in("status", ["confirmada", "pendente"])
        .order("data")
        .limit(30);
      return {
        ok: true,
        clientes: clientes.map((c: Linha) => ({
          id: c.id,
          nome: c.name,
          telefone: c.phone,
          // o que a equipe ensinou sobre o passageiro (issue #328): siga
          instrucoes_da_equipe: c.bot_instructions ?? null,
          proximas_reservas: (reservas ?? []).filter((r: Linha) => r.customer_id === c.id).map((r: Linha) => ({
            id: r.id,
            resumo: resumoDaReserva(r, ctx.nomesDosPontos),
            status: r.status,
            valor: r.valorUnit,
          })),
        })),
      };
    }
    case "ler_conversa": {
      const { comDdi, semDdi } = telefonesDe(String(a.telefone ?? ""));
      if (!semDdi.length) return { ok: false, erro: "telefone inválido" };
      const { data: convs } = await ctx.db
        .from("whatsapp_conversations")
        .select("id, last_message_preview, last_message_at")
        .in("phone", [...comDdi, ...semDdi])
        .is("deleted_at", null);
      if (!convs?.length) return { ok: true, mensagens: [], nota: "Sem conversa no WhatsApp com esse número." };
      const { data: obs, error } = await ctx.db
        .from("bot_observations")
        .select("author, content, created_at")
        .in("conversation_id", convs.map((c: Linha) => c.id))
        .in("author", ["cliente", "equipe"])
        .order("created_at", { ascending: false })
        .limit(40);
      if (error || (!obs?.length && ctx.papel !== "admin")) {
        return { ok: false, erro: "Ler a conversa do WhatsApp é só para admin." };
      }
      const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Fortaleza", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      const ultima = convs[0]?.last_message_preview;
      return {
        ok: true,
        mensagens: (obs ?? []).reverse().map((o: Linha) => `[${fmt.format(new Date(o.created_at))}] ${o.author}: ${String(o.content).slice(0, 500)}`),
        nota: /áudio|audio|liga/i.test(String(ultima ?? ""))
          ? "A última mensagem foi áudio ou ligação: o conteúdo não aparece aqui. Pergunte ao sócio o que foi combinado."
          : null,
      };
    }
    case "procurar_reserva": {
      // sempre de hoje a 3 semanas: "para amanhã" costuma ser o dia NOVO, não o da reserva (issue #293)
      const { data: rs, error } = await ctx.db
        .from("v_reservations_flat")
        .select(CAMPOS_RESERVA)
        .gte("data", ctx.hoje)
        .lte("data", somarDias(ctx.hoje, 21))
        .neq("status", "cancelada")
        .order("data")
        .limit(800);
      if (error) return { ok: false, erro: error.message };
      // o sentido dito ajuda a ordenar; se filtrar e não achar nada, vale a lista toda
      const todas = (rs ?? []) as Linha[];
      const doSentido = a.sentido === "ida" || a.sentido === "volta" ? todas.filter((r) => r.direcao === a.sentido) : todas;
      const campos = (r: Linha) => ({
        nome: r.nome,
        outros: [r.localExato, r.bairro, r.desembarque, ctx.nomesDosPontos[r.pontoId] ?? r.pontoId],
      });
      let achadas = reservasParecidas(String(a.texto ?? ""), doSentido, campos);
      if (!achadas.length && doSentido !== todas) achadas = reservasParecidas(String(a.texto ?? ""), todas, campos);
      if (!achadas.length) return { ok: true, reservas: [], nota: "Nada parecido nas reservas de hoje em diante." };
      return {
        ok: true,
        reservas: achadas.map(({ reserva: r, pontos }) => ({
          id: r.id,
          resumo: resumoDaReserva(r, ctx.nomesDosPontos),
          telefone: r.telefone,
          status: r.status,
          pontos,
        })),
      };
    }
    case "reservas_do_dia": {
      const data = String(a.data ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return { ok: false, erro: "data AAAA-MM-DD" };
      let q = ctx.db.from("v_reservations_flat").select(CAMPOS_RESERVA).eq("data", data).neq("status", "cancelada").limit(120);
      if (a.sentido === "ida" || a.sentido === "volta") q = q.eq("direcao", a.sentido);
      const { data: rs, error } = await q;
      if (error) return { ok: false, erro: error.message };
      return {
        ok: true,
        total: rs?.length ?? 0,
        reservas: (rs ?? []).map((r: Linha) => ({
          id: r.id,
          sentido: r.direcao,
          nome: r.nome,
          telefone: r.telefone,
          tipo: r.tipo,
          ponto: r.pontoId,
          bairro: r.bairro,
          embarque: r.localExato,
          desembarque: r.desembarque,
          quantidade: r.quantidade,
          valor_unitario: r.valorUnit,
          status: r.status,
          pago: r.pago,
          a_confirmar: r.extra?.a_confirmar ?? null,
        })),
      };
    }
    case "vagas": {
      const { data, error } = await ctx.db
        .from("v_trip_occupancy")
        .select("direction, capacity, occupied, available")
        .eq("trip_date", String(a.data ?? ""));
      if (error) return { ok: false, erro: error.message };
      return { ok: true, viagens: data?.length ? data : "Nenhuma viagem cadastrada nesse dia (o app cria ao reservar; capacidade padrão)." };
    }
    case "calcular_valor": {
      const sentido = a.sentido === "volta" ? "volta" : "ida";
      const ponto = acharPonto(ctx.pontosCompletos[sentido], a.ponto);
      if (!ponto) return { ok: false, erro: `ponto desconhecido; pontos: ${ctx.pontos[sentido].join(", ")}` };
      return await valorDoPedido(ponto, { bairro: a.bairro ?? null, endereco: a.embarque ?? null, desembarque: a.desembarque ?? "" });
    }
    case "pendencias": {
      const [pend, prontas, pendentes] = await Promise.all([
        ctx.db.from("v_pendencias_atendimento").select("id, assunto, detail, phone, cliente, created_at").eq("status", "aberta").order("created_at", { ascending: false }).limit(20),
        ctx.db.from("reservation_drafts").select("id, trip_date, direction, customer_name, phone, route_point_code, pickup_neighborhood, pickup_detail, quantity, type, notes").eq("status", "pronta").gte("trip_date", ctx.hoje).limit(20),
        ctx.db.from("v_reservations_flat").select(CAMPOS_RESERVA).eq("status", "pendente").gte("data", ctx.hoje).limit(20),
      ]);
      return {
        ok: true,
        pendencias_abertas: pend.data ?? [],
        reservas_prontas_para_lancar: prontas.data ?? [],
        reservas_pendentes: (pendentes.data ?? []).map((r: Linha) => ({ id: r.id, resumo: resumoDaReserva(r, ctx.nomesDosPontos) })),
      };
    }
    case "onde_fica": {
      const texto = String(a.texto ?? "");
      const [cidades, saoLuis] = await Promise.all([
        lugaresNasCidades(texto),
        supabaseAdmin.rpc("fn_bairro_pelo_endereco", { p_texto: texto }),
      ]);
      return {
        ok: true,
        pirapemas_e_cantanhede: cidades,
        sao_luis_bairros: (saoLuis.data ?? []).slice(0, 8),
        nota: "São Luís: lugar → bairro aprendido das buscas em casa confirmadas (confirmado = equipe). Só ajuda a confirmar.",
      };
    }
    case "financeiro": {
      const de = String(a.de ?? "");
      const ate = String(a.ate ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || ate < de || ate > somarDias(de, 400)) {
        return { ok: false, erro: "período inválido (AAAA-MM-DD, até 400 dias)" };
      }
      // a conta é uma só (database/102): o fechamento do mês usa a mesma
      const [nums, enc] = await Promise.all([
        ctx.db.rpc("rpc_numeros_do_financeiro", { p_de: de, p_ate: ate }),
        ctx.db
          .from("v_reservations_flat")
          .select("id", { count: "exact", head: true })
          .gte("data", de)
          .lte("data", ate)
          .eq("tipo", "encomenda")
          .in("status", ["confirmada", "embarcado"]),
      ]);
      if (nums.error) return { ok: false, erro: nums.error.message };
      return { ok: true, ...(nums.data as Linha), encomendas: enc.count ?? null };
    }
    case "propor_reserva": {
      const v = validarCriacao(a, { hoje: ctx.hoje, pontos: ctx.pontos });
      if (!v.ok) return { ok: false, erro: v.erro };
      const avisos: string[] = [];
      const { valor, aviso } = await precoDaCriacao(ctx, v.acao);
      if (aviso) avisos.push(aviso);
      const pedido = valorSolicitado(v.acao.valor_dito, valor);
      if (pedido != null) {
        avisos.push(`Você pediu R$ ${pedido}, mas a tabela diz ${valor == null ? "sem valor" : `R$ ${valor}`}: vale a tabela; para outro valor, peça a exceção ao admin.`);
      }
      const [{ data: ocup }, { semDdi }] = [
        await ctx.db.from("v_trip_occupancy").select("available").eq("trip_date", v.acao.data).eq("direction", v.acao.sentido).maybeSingle(),
        telefonesDe(v.acao.telefone),
      ];
      if (ocup && Number(ocup.available) < v.acao.quantidade && v.acao.tipo_reserva === "passagem") {
        avisos.push(`Só ${ocup.available} vaga(s) livre(s) nessa viagem.`);
      }
      const { data: jaTem } = await ctx.db
        .from("v_reservations_flat")
        .select("id")
        .in("telefone", semDdi)
        .eq("data", v.acao.data)
        .eq("direcao", v.acao.sentido)
        .in("status", ["confirmada", "pendente"])
        .limit(1);
      if (jaTem?.length) avisos.push("Esse cliente já tem reserva nesse dia e sentido.");
      // o lugar diz o sentido (issue #426): avisa no cartão antes do "Confirmar"
      const [{ data: bairrosSl }, { data: locaisBr }] = await Promise.all([
        ctx.db.from("neighborhood_pricing").select("neighborhood"),
        ctx.db.from("boarding_spot_prices").select("local"),
      ]);
      const contra = lugaresContraOSentido(
        {
          direction: v.acao.sentido,
          route_point_code: v.acao.ponto,
          pickup_detail: v.acao.embarque,
          pickup_neighborhood: v.acao.bairro,
          dropoff_location: v.acao.desembarque,
          type: v.acao.tipo_reserva,
        },
        { bairros: (bairrosSl ?? []) as { neighborhood: string }[], locaisDeOutros: ((locaisBr ?? []) as { local: string }[]).map((l) => l.local) },
      );
      if (contra) avisos.push(`Atenção: ${contra}. Confira se é Ida ou Volta.`);
      const acao: Acao = { ...v.acao, valor_unitario: valor, aviso: avisos.join(" ") || null, id: crypto.randomUUID() };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos), avisos };
    }
    case "propor_mudanca": {
      const atual = await buscarReserva(ctx, String(a.reserva_id ?? ""));
      if (!atual || atual.status === "cancelada") return { ok: false, erro: "Reserva não encontrada (use o id de reservas_do_dia ou buscar_cliente)." };
      const v = validarMudanca(a, { hoje: ctx.hoje });
      if (!v.ok) return { ok: false, erro: v.erro };
      const sentido = (v.mudancas.novo_sentido ?? atual.direcao) as "ida" | "volta";
      if (v.mudancas.novo_ponto && !ctx.pontos[sentido].includes(v.mudancas.novo_ponto)) {
        return { ok: false, erro: `Ponto não existe na ${sentido}. Pontos: ${ctx.pontos[sentido].join(", ")}.` };
      }
      const acao: Acao = {
        tipo: "mudar",
        reserva_id: atual.id,
        resumo_atual: resumoDaReserva(atual, ctx.nomesDosPontos),
        ...v.mudancas,
        valor_unitario: await precoDaMudanca(ctx, atual, v.mudancas),
        id: crypto.randomUUID(),
      };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
    }
    case "conferir_agendados": {
      const horas = Math.min(Math.max(Number(a.horas) || 30, 1), 96);
      const desde = new Date(Date.now() - horas * 3600_000).toISOString();
      const { data: marcas, error } = await ctx.db
        .from("bot_observations")
        .select("chatwoot_conversation_id, chatwoot_message_id, conversation_id, content, created_at")
        .eq("author", "equipe")
        .gte("created_at", desde)
        .ilike("content", "%agendad%")
        .order("created_at", { ascending: false })
        .limit(40);
      if (error) return { ok: false, erro: error.message };
      const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Fortaleza", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      const itens = await Promise.all(
        (marcas ?? []).map(async (m: Linha) => {
          const [{ data: lancadas }, { data: conv }, { data: rascunhos }] = await Promise.all([
            ctx.db.from("reservations").select("id, status, trip_id").like("whatsapp_source_message_id", `cw-${m.chatwoot_message_id}-agendado-%`),
            ctx.db.from("whatsapp_conversations").select("phone").eq("id", m.conversation_id).maybeSingle(),
            ctx.db.from("reservation_drafts").select("id, status, trip_date, direction, notes").eq("conversation_id", m.conversation_id).gte("updated_at", desde).limit(5),
          ]);
          const telefone = conv?.phone ? String(conv.phone).replace(/^55/, "") : null;
          const { data: proximas } = telefone
            ? await ctx.db.from("v_reservations_flat").select(CAMPOS_RESERVA).in("telefone", telefonesDe(telefone).semDdi).gte("data", ctx.hoje).neq("status", "cancelada").limit(6)
            : { data: [] };
          return {
            quando: fmt.format(new Date(m.created_at)),
            telefone,
            lancou_pelo_agendado: (lancadas ?? []).length,
            reservas_do_cliente: (proximas ?? []).map((r: Linha) => ({ id: r.id, resumo: resumoDaReserva(r, ctx.nomesDosPontos), status: r.status })),
            rascunhos: (rascunhos ?? []).map((d: Linha) => ({ id: d.id, status: d.status, dia: d.trip_date, sentido: d.direction, motivo: String(d.notes ?? "").slice(0, 160) })),
          };
        }),
      );
      return {
        ok: true,
        agendados: itens,
        nota: "Sem reserva lançada pelo Agendado, mas com reserva do cliente no dia: pode ter sido lançada de outro jeito ou o cliente desistiu/cancelou.",
      };
    }
    case "endereco_de_costume": {
      const { semDdi } = telefonesDe(String(a.telefone ?? ""));
      if (!semDdi.length) return { ok: false, erro: "telefone inválido" };
      const { data: cliente } = await ctx.db
        .from("customers")
        .select("id, name, bot_instructions")
        .or(`phone.in.(${semDdi.join(",")}),phone_secondary.in.(${semDdi.join(",")})`)
        .is("deleted_at", null)
        .limit(1)
        .maybeSingle();
      if (!cliente) return { ok: true, costume: null, nota: "Cliente não cadastrado." };
      const { data, error } = await ctx.db.rpc("rpc_endereco_de_costume", { p_customer_id: cliente.id });
      if (error) return { ok: false, erro: error.message };
      return { ok: true, cliente: cliente.name, cliente_id: cliente.id, costume: data, instrucoes_da_equipe: cliente.bot_instructions ?? null };
    }
    case "propor_lancar_rascunho":
    case "propor_descartar_rascunho": {
      const { data: d } = await ctx.db
        .from("reservation_drafts")
        .select("id, trip_date, direction, customer_name, phone, route_point_code, pickup_detail, quantity, type, status")
        .eq("id", String(a.rascunho_id ?? ""))
        .maybeSingle();
      if (!d || d.status !== "pronta") return { ok: false, erro: "Reserva pronta não encontrada (use o id de pendencias)." };
      const resumo = `${d.direction === "ida" ? "Ida" : "Volta"} ${String(d.trip_date).split("-").reverse().slice(0, 2).join("/")} · ${
        d.customer_name || "(sem nome)"
      } · ${ctx.nomesDosPontos[d.route_point_code] ?? d.route_point_code ?? "encomenda"}${d.pickup_detail ? `, ${d.pickup_detail}` : ""}`;
      const acao: Acao = {
        tipo: nome === "propor_lancar_rascunho" ? "lancar_rascunho" : "descartar_rascunho",
        rascunho_id: d.id,
        resumo_atual: resumo,
        id: crypto.randomUUID(),
      };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
    }
    case "registrar_correcao": {
      const v = validarCorrecao(a);
      if (!v.ok) return { ok: false, erro: v.erro };
      const { data, error } = await ctx.db
        .from("bot_correcoes")
        .insert({ ...v.correcao, created_by: ctx.userId })
        .select("id")
        .single();
      if (error) return { ok: false, erro: error.message.slice(0, 200) };
      ctx.correcoes.push({ id: String(data.id), o_que_errou: v.correcao.o_que_errou, o_certo: v.correcao.o_certo });
      evento("assistente_correcao", { correlation_id: ctx.correlationId, area: v.correcao.area, reserva: !!v.correcao.reserva_id });
      return { ok: true, registrada: true };
    }
    case "propor_resolver_pendencia": {
      const { data: p } = await ctx.db
        .from("v_pendencias_atendimento")
        .select("id, assunto, cliente, status")
        .eq("id", String(a.pendencia_id ?? ""))
        .maybeSingle();
      if (!p || p.status !== "aberta") return { ok: false, erro: "Pendência não encontrada ou já resolvida." };
      const acao: Acao = {
        tipo: "resolver_pendencia",
        pendencia_id: p.id,
        resumo_atual: `${p.assunto}${p.cliente ? ` (${p.cliente})` : ""}`,
        id: crypto.randomUUID(),
      };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
    }
    case "propor_costume":
    case "propor_instrucao_cliente": {
      const v = nome === "propor_costume" ? validarCostume(a, ctx.pontos) : validarInstrucaoDoCliente(a);
      if (!v.ok) return { ok: false, erro: v.erro };
      const { data: cliente } = await ctx.db.from("customers").select("id, name").eq("id", v.acao.cliente_id).is("deleted_at", null).maybeSingle();
      if (!cliente) return { ok: false, erro: "Cliente não encontrado: use buscar_cliente." };
      const risco = v.acao.tipo === "instruir_cliente" ? riscoDoConhecimento("instrucao_cliente", v.acao.texto) : null;
      const acao = { ...v.acao, ...(risco ? { risco } : {}), cliente_nome: cliente.name || "o passageiro", id: crypto.randomUUID() } as Acao;
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos), ...(risco === "critico" ? { aviso: "Instrução de risco crítico: só o admin registra." } : {}) };
    }
    case "analisar":
    case "metricas": {
      const dias = Math.min(Math.max(Math.trunc(Number(a.dias)) || 7, 1), 90);
      const tema = String(a.tema ?? "");
      if (nome === "analisar" && !(TEMAS_DE_ANALISE as readonly string[]).includes(tema)) return { ok: false, erro: `tema inválido; use: ${TEMAS_DE_ANALISE.join(", ")}` };
      // o ator verificado vai em p_actor; a RPC confere admin de novo. O texto das medidas ("sem dados") chega pronto ao modelo.
      const { data, error } = await supabaseAdmin.rpc(nome === "analisar" ? "rpc_arion_analise" : "rpc_arion_metricas", nome === "analisar" ? { p_tema: tema, p_dias: dias, p_actor: ctx.userId } : { p_dias: dias, p_actor: ctx.userId });
      if (error || !data || data.success === false) return { ok: false, erro: String(data?.message ?? error?.message ?? "análise indisponível").slice(0, 200) };
      evento("assistente_analise", { correlation_id: ctx.correlationId, tema: nome === "analisar" ? tema : "metricas", medidas: Object.keys(data.contagens ?? data.arion ?? {}).length });
      return { ok: true, ...(comTextoDasMedidas(data) as Linha) };
    }
    case "consultar_licoes": {
      // só leitura do que o atendente aprendeu; o papel já passou por autorizar (admin e atendente)
      const id = String(a.licao_id ?? "");
      if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { ok: false, erro: "licao_id inválido: use o id de uma consulta anterior." };
      let q = supabaseAdmin
        .from("bot_learnings")
        .select("id, kind, title, content, status, origem, risco, proposed_content, testado_em, teste, last_seen_at")
        .order("last_seen_at", { ascending: false })
        .limit(id ? 1 : 60);
      if (id) q = q.eq("id", id);
      else {
        if (a.categoria) {
          const tipos = tiposDaCategoria(String(a.categoria));
          if (!tipos.length) return { ok: true, licoes: [], nota: "Essa categoria não vive em lição (lugares, endereços e apelidos têm tela própria)." };
          q = q.in("kind", tipos);
        }
        if (a.so_com_conflito === true) q = q.not("proposed_content", "is", null);
        const t = String(a.busca ?? "").replace(/[%_,()]/g, " ").trim().slice(0, 80);
        if (t) q = q.or(`title.ilike.%${t}%,content.ilike.%${t}%`);
      }
      const { data: ls, error } = await q;
      if (error) return { ok: false, erro: error.message.slice(0, 200) };
      const quer = a.risco === "baixo" || a.risco === "critico" ? a.risco : null;
      const itens = ((ls ?? []) as Linha[])
        .map((l) => {
          const oculta = l.status === "recusada"; // o texto de lição recusada não volta
          const replay = l.teste?.replay;
          return {
            id: l.id,
            tipo: l.kind,
            categoria: categoriaDaLicao(String(l.kind)),
            titulo: l.title,
            texto: oculta ? null : String(l.content ?? "").slice(0, 400),
            status: l.status,
            origem: l.origem,
            risco: l.risco ?? riscoDaLicao(String(l.kind), String(l.title ?? ""), String(l.content ?? "")),
            conflito: !!l.proposed_content,
            sugestao: !oculta && l.proposed_content ? String(l.proposed_content).slice(0, 400) : null,
            replay: typeof replay === "string" ? replay : (replay?.veredito ?? "nao_feito"),
            testada_em: l.testado_em,
          };
        })
        .filter((l) => !quer || l.risco === quer)
        .slice(0, 20);
      if (!id) return { ok: true, licoes: itens };
      const { data: hist } = await supabaseAdmin.from("bot_transicoes").select("de, para, motivo, em").eq("entidade", "licao").eq("entidade_id", id).order("em", { ascending: true }).limit(30);
      return { ok: true, licoes: itens, historico: (hist ?? []).map((h: Linha) => ({ de: h.de, para: h.para, motivo: h.motivo ? String(h.motivo).slice(0, 160) : null, em: h.em })) };
    }
    case "consultar_memoria": {
      // só leitura, escopada ao ator: RPC só de service_role com o usuário já verificado em p_actor
      const { data, error } = await supabaseAdmin.rpc("rpc_memoria_listar", {
        p_actor: ctx.userId,
        p_busca: a.busca ? String(a.busca).slice(0, 100) : null,
        p_categoria: a.categoria ? String(a.categoria) : null,
        p_estado: null,
        p_limite: 20,
      });
      if (error || !data?.success) return { ok: false, erro: codigoParaTexto(String(data?.codigo ?? "FALHOU")) };
      return {
        ok: true,
        memorias: (data.itens as Linha[]).map((m) => ({
          id: m.id, texto: m.conteudo, categoria: m.categoria, escopo: m.escopo, estado: m.estado, relevancia: m.relevancia, vale_ate: m.expira_em,
        })),
      };
    }
    case "propor_memoria_salvar":
    case "propor_memoria_corrigir":
    case "propor_memoria_remover": {
      let item: Linha | null = null;
      if (nome !== "propor_memoria_salvar") {
        const id = String(a.memoria_id ?? "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { ok: false, erro: "Use consultar_memoria e passe o memoria_id." };
        const { data } = await supabaseAdmin.rpc("rpc_memoria_obter", { p_actor: ctx.userId, p_id: id });
        if (!data?.success) return { ok: false, erro: codigoParaTexto(String(data?.codigo ?? "MEMORIA_NAO_ENCONTRADA")) };
        item = data.item as Linha;
      }
      if (nome === "propor_memoria_remover" && item) {
        const acao: Acao = { tipo: "memoria_remover", memoria_id: item.id, categoria: item.categoria, anterior: item.conteudo, versao: item.atualizado_em, id: crypto.randomUUID() };
        ctx.acoes.push(acao);
        return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
      }
      const v = validarMemoria(item ? { ...a, escopo: item.escopo } : a, ctx.papel, new Date());
      if (!v.ok) return { ok: false, erro: v.erro };
      const acao: Acao = item
        ? { ...v.acao, tipo: "memoria_corrigir", memoria_id: item.id, anterior: item.conteudo, versao: item.atualizado_em, id: crypto.randomUUID() }
        : { ...v.acao, tipo: "memoria_salvar", id: crypto.randomUUID() };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
    }
    case "propor_licao":
    case "propor_lugar": {
      const v = nome === "propor_licao" ? validarLicao(a) : validarLugar(a);
      if (!v.ok) return { ok: false, erro: v.erro };
      const previa = v.acao.tipo === "ensinar" ? await previaDaLicao(ctx, v.acao) : null;
      const acao: Acao = { ...v.acao, ...(previa ? { previa } : {}), id: crypto.randomUUID() };
      ctx.acoes.push(acao);
      return {
        ok: true,
        proposta: descreverAcao(acao, ctx.nomesDosPontos),
        ...(previa
          ? {
            categoria: previa.categoria,
            risco: previa.risco,
            parecidas: previa.parecidas.map((l) => l.title),
            conflito_de_titulo: previa.mesmo_titulo?.conflito ?? false,
            ...(previa.risco === "critico" ? { aviso: "Lição de risco crítico: só vale depois da aprovação do dono, do teste e do replay. Diga isso ao sócio." } : {}),
          }
          : {}),
      };
    }
    case "propor_retomar_operacao": {
      if (a.operacao_id) return await retomarOperacaoDoAtendente(ctx, String(a.operacao_id));
      const id = String(a.proposta_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, erro: "Falta o id da proposta que falhou." };
      const { data: antiga } = await ctx.db.from("assistente_propostas")
        .select("id, user_id, tipo, estado, resumo, args, reserva_id, alvo_id, preco_oficial, valor_solicitado, operacao_id").eq("id", id).maybeSingle();
      let operacao: string | null = null;
      if (antiga?.operacao_id) {
        const { data: o } = await ctx.db.from("bot_operacoes").select("estado").eq("id", antiga.operacao_id).maybeSingle();
        operacao = o?.estado ?? null;
      }
      const { data: ja } = await ctx.db.from("assistente_propostas").select("id").eq("sessao", sessaoDaRetomada(id)).in("estado", ["aguardando", "concluida"]).limit(1);
      const av = avaliarRetomada({ proposta: antiga ?? null, operacao, usuario: { id: ctx.userId, papel: ctx.papel }, jaRetomada: !!ja?.length });
      if (!av.ok || !antiga) return { ok: false, erro: av.ok ? "Proposta não encontrada." : av.erro };
      const acao: Acao = {
        tipo: "retomar_operacao",
        origem_id: id,
        tipo_original: antiga.tipo,
        resumo: resumoDaRetomada(antiga, av.aviso),
        args: antiga.args,
        reserva_id: antiga.reserva_id,
        alvo_id: antiga.alvo_id,
        preco_oficial: antiga.preco_oficial,
        valor_solicitado: antiga.valor_solicitado,
        id: crypto.randomUUID(),
      };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos), ...(av.aviso ? { aviso: av.aviso } : {}) };
    }
    case "propor_cancelamento": {
      const atual = await buscarReserva(ctx, String(a.reserva_id ?? ""));
      if (!atual || atual.status === "cancelada") return { ok: false, erro: "Reserva não encontrada ou já cancelada." };
      const acao: Acao = { tipo: "cancelar", reserva_id: atual.id, resumo_atual: resumoDaReserva(atual, ctx.nomesDosPontos), id: crypto.randomUUID() };
      ctx.acoes.push(acao);
      return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos) };
    }
    default:
      return { ok: false, erro: `ferramenta sem implementação: ${nome}` };
  }
}

/**
 * Retomar a criação do atendente (Arion) que falhou: abre proposta NOVA do Assistente com os dados guardados na operação (236).
 * Nunca executa: vale só no "Confirmar". Preço e data revalidados agora (propostaDaAcao); duplicidade pela chave da reserva
 * e pela sessão "retomada:<id>". Sem dados guardados = continua pendência para a equipe.
 */
async function retomarOperacaoDoAtendente(ctx: Contexto, operacaoId: string): Promise<Linha> {
  if (!/^[0-9a-f-]{36}$/i.test(operacaoId)) return { ok: false, erro: "Falta o id da operação." };
  const { data: leitura } = await supabaseAdmin.rpc("rpc_operacao_dados_para_retomada", { p_user_id: ctx.userId, p_operacao_id: operacaoId });
  const l = (leitura ?? null) as LeituraDaOperacao | null;
  let reservaAtiva = false;
  if (l?.ok) {
    const { data: rs } = await supabaseAdmin.from("reservations").select("id, status").is("deleted_at", null)
      .or(`whatsapp_source_message_id.eq.${l.chave}${l.reservation_id ? `,id.eq.${l.reservation_id}` : ""}`);
    reservaAtiva = (rs ?? []).some((r: Linha) => r.status !== "cancelada");
  }
  const { data: ja } = await ctx.db.from("assistente_propostas").select("id").eq("sessao", sessaoDaRetomada(operacaoId)).in("estado", ["aguardando", "concluida"]).limit(1);
  const av = avaliarRetomadaDeOperacao({ leitura: l, reservaAtiva, jaRetomada: !!ja?.length });
  if (!av.ok) return { ok: false, erro: av.erro };
  const v = validarCriacao(entradaDeCriacao(av.dados), { hoje: ctx.hoje, pontos: ctx.pontos });
  if (!v.ok) return { ok: false, erro: `Os dados guardados não valem mais (${v.erro}) Fica como pendência para a equipe.` };
  const p = await propostaDaAcao({ ...v.acao, valor_unitario: null, aviso: null, id: crypto.randomUUID() }, ctx);
  if ("erro" in p) return { ok: false, erro: p.erro };
  const acao: Acao = {
    tipo: "retomar_operacao",
    origem_id: operacaoId,
    tipo_original: "criar",
    resumo: resumoDaRetomadaDeOperacao(operacaoId, av.aviso, p.resumo),
    args: p.args,
    reserva_id: null,
    alvo_id: null,
    preco_oficial: p.precoOficial,
    valor_solicitado: null,
    id: crypto.randomUUID(),
  };
  ctx.acoes.push(acao);
  return { ok: true, proposta: descreverAcao(acao, ctx.nomesDosPontos), ...(av.aviso ? { aviso: av.aviso } : {}) };
}

// ---------------------------------------------------------------------------
// Conversa com o modelo
// ---------------------------------------------------------------------------

async function chamarModelo(modelo: string, system: string, messages: Linha[], ferramentas: readonly unknown[]): Promise<Linha> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("Falta ANTHROPIC_API_KEY nos secrets da função.");
  const capaz = modelo === MODELOS.capaz;
  const headers: Record<string, string> = {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  };
  // recusa por engano do classificador cai num modelo de reserva (só no Sonnet 5.5)
  if (capaz) headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
  // 429, 5xx e timeout repetem até 3 vezes (retentativaPura.ts); 4xx comum sobe como sempre. Chamada só de leitura: repetir não grava nada.
  const res = await comRetentativa(() => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: modelo,
      max_tokens: 8000,
      system,
      tools: ferramentas,
      messages,
      cache_control: { type: "ephemeral" },
      output_config: { effort: "medium" },
      ...(capaz ? { fallbacks: "default" } : {}),
    }),
    signal: AbortSignal.timeout(90000),
  }));
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

/** Memória ativa e vigente do próprio usuário (e as globais, se admin) para o pedido. Só quem tem memória (admin, atendente); falha nunca derruba o assistente. */
async function memoriaDoContexto(ctx: Contexto): Promise<string> {
  if (ctx.papel !== "admin" && ctx.papel !== "atendente") return "";
  try {
    const { data } = await supabaseAdmin.rpc("rpc_memoria_listar", { p_actor: ctx.userId, p_busca: null, p_categoria: null, p_estado: "ativa", p_limite: LIMITES_DO_CONTEXTO.itens });
    return data?.success ? blocoDaMemoria((data.itens ?? []) as Linha[] as never) : "";
  } catch (err) {
    evento("bot_aviso", { aviso: "assistente_memoria_nao_lida", correlation_id: ctx.correlationId, erro: String(err).slice(0, 200) });
    return "";
  }
}

export async function conversar(historico: MensagemDoChat[], ctx: Contexto, opcoes: { voz?: boolean } = {}) {
  const ultimo = historico[historico.length - 1]?.texto ?? "";
  const modelo = escolherModelo(ultimo, historico.length);
  const desembarques = (["ida", "volta"] as const).map((d) => `- ${d}: ${ctx.areas[d].map((x) => x.label).join(", ")}`).join("\n");
  const pontos = (["ida", "volta"] as const)
    .flatMap((d) => ctx.pontosCompletos[d].map((p) => `- ${d}: ${p.code} = ${p.name}`))
    .join("\n");
  const system = instrucoesDoAssistente({ pontos, desembarques, voz: opcoes.voz, ...ctx.conhecimento });
  // parte variável (nunca a instrução fixa/cache): o pedido é a correção de um cartão que já existe
  const corrige = ctx.corrigePropostaId ? "\n\nCORREÇÃO: o usuário está corrigindo a proposta anterior; a próxima proposta que você criar SUBSTITUI a indicada." : "";
  const memoria = await memoriaDoContexto(ctx);
  const messages: Linha[] = historico.map((m, i) => ({
    role: m.papel === "usuario" ? "user" : "assistant",
    content: i === historico.length - 1 ? `HOJE (São Luís):\n${calendarioParaOPrompt(new Date())}${corrige}${memoria ? `\n\n${memoria}` : ""}\n\nPEDIDO:\n${m.texto}` : m.texto,
  }));
  // o modelo só enxerga as ferramentas que o papel pode chamar (financeiro não recebe propor_*)
  const ferramentas = ferramentasPermitidas(FERRAMENTAS_DO_ASSISTENTE, ctx.papel, { servidor: ctx.servidor });
  const uso: Required<Omit<Uso, "cache_creation">> = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  let custo = 0;
  let resposta: Linha = {};
  for (let volta = 0; volta < 8; volta++) {
    resposta = await chamarModelo(modelo, system, messages, ferramentas);
    const u = (resposta.usage ?? {}) as Uso;
    for (const k of Object.keys(uso) as (keyof typeof uso)[]) uso[k] += Number(u[k] ?? 0);
    custo += custoUsd(String(resposta.model ?? modelo), u);
    if (resposta.stop_reason !== "tool_use") break;
    messages.push({ role: "assistant", content: resposta.content });
    const chamadas = (resposta.content ?? []).filter((b: Linha) => b.type === "tool_use");
    const resultados = await Promise.all(
      chamadas.map(async (b: Linha) => {
        let saida: unknown;
        try {
          saida = await executarFerramenta(b.name, b.input ?? {}, ctx);
        } catch (err) {
          saida = { ok: false, erro: String(err).slice(0, 200) };
        }
        return { type: "tool_result", tool_use_id: b.id, content: JSON.stringify(saida).slice(0, 30000) };
      }),
    );
    messages.push({ role: "user", content: resultados });
  }
  let texto = (resposta.content ?? []).filter((b: Linha) => b.type === "text").map((b: Linha) => b.text).join("\n").trim();
  if (resposta.stop_reason === "refusal") texto = "Não consegui atender esse pedido. Tente dizer de outro jeito.";
  // cada ação pedida vira uma proposta no banco; na voz a nova vale no lugar das que esperavam (só a primeira do lote substitui)
  const propostas: Proposta[] = [];
  const recusas: string[] = [];
  const substituidas: string[] = [];
  let corrige_id = ctx.corrigePropostaId; // só a primeira proposta do turno substitui; se ela é recusada pelo banco, não se insiste
  for (const a of ctx.acoes) {
    try {
      const g = await gravarProposta(a, ctx, ctx.origem === "voz" && propostas.length === 0, idDaCorrecao(corrige_id, propostas.length));
      if (g.ok) {
        propostas.push(g.proposta);
        substituidas.push(...g.substituidas);
        corrige_id = null;
      } else {
        if (g.codigo === "SUBSTITUICAO_INVALIDA" || g.codigo === "PROPOSTA_JA_DECIDIDA") corrige_id = null;
        recusas.push(g.mensagem);
      }
    } catch (err) {
      evento("bot_erro", { etapa: "assistente_propor", correlation_id: ctx.correlationId, erro: String(err).slice(0, 300) });
      recusas.push(codigoParaTexto("FALHOU"));
    }
  }
  if (recusas.length) texto = propostas.length ? `${texto}\n${recusas.join(" ")}` : recusas.join(" ");
  if (!texto) texto = propostas.length ? "Confira a proposta abaixo." : "Não entendi. Pode dizer de outro jeito?";
  return {
    texto,
    acoes: propostas,
    substituidas,
    correcoes: ctx.correcoes,
    modelo,
    uso,
    custo: Math.round(custo * 100000) / 100000,
    correlation_id: ctx.correlationId,
    rotas: rotasUsadas(ctx.ferramentas),
    resposta: {
      request_id: crypto.randomUUID(),
      correlation_id: ctx.correlationId,
      proposal_id: propostas[0]?.proposta_id ?? null,
      status: propostas.length ? "awaiting_confirmation" : "completed",
      result: { propostas: propostas.map((p) => p.proposta_id) },
      error: null,
    } satisfies RespostaDoMotor,
  };
}

// ---------------------------------------------------------------------------
// Propostas (a ação só vira gravação quando o BANCO a executa por id)
// ---------------------------------------------------------------------------

/** Monta a proposta (args no formato das RPCs, preço oficial da tabela) a partir do que o modelo pediu. */
async function propostaDaAcao(a: Acao, ctx: Contexto): Promise<PropostaParaGravar | { erro: string }> {
  const base = { resumo: resumoEstruturado(a, ctx.nomesDosPontos), reservaId: null, alvoId: null, precoOficial: null, valorSolicitado: null };
  switch (a.tipo) {
    case "retomar_operacao":
      return {
        tipo: a.tipo_original as PropostaParaGravar["tipo"],
        args: a.args,
        resumo: a.resumo,
        reservaId: a.reserva_id,
        alvoId: a.alvo_id,
        precoOficial: a.preco_oficial,
        valorSolicitado: a.valor_solicitado,
      };
    case "criar": {
      const v = validarCriacao(a, { hoje: ctx.hoje, pontos: ctx.pontos });
      if (!v.ok) return { erro: v.erro };
      const { valor } = await precoDaCriacao(ctx, v.acao);
      const area = v.acao.desembarque ? areaDoDesembarque(v.acao.desembarque, ctx.areas[v.acao.sentido]) : null;
      const encomenda = v.acao.tipo_reserva === "encomenda";
      return {
        ...base,
        tipo: "criar",
        args: argsDeCriacao(v.acao, valor, `assistente-${a.id}`, area),
        precoOficial: encomenda ? null : valor,
        valorSolicitado: encomenda ? null : valorSolicitado(v.acao.valor_dito, valor),
      };
    }
    case "mudar": {
      const atual = await buscarReserva(ctx, a.reserva_id);
      if (!atual || atual.status === "cancelada") return { erro: "Reserva não encontrada ou já cancelada." };
      const v = validarMudanca(a, { hoje: ctx.hoje });
      if (!v.ok) return { erro: v.erro };
      const preco = await precoDaMudanca(ctx, atual, v.mudancas);
      const { move, edit, valorSolicitado: pedido } = argsDeMudanca(v.mudancas, atual as never, preco);
      return {
        ...base,
        tipo: "mudar",
        resumo: resumoEstruturado(a, ctx.nomesDosPontos, atual),
        args: { move, edit },
        reservaId: atual.id,
        precoOficial: atual.tipo === "encomenda" ? null : preco,
        valorSolicitado: pedido,
      };
    }
    case "cancelar":
      return { ...base, resumo: resumoEstruturado(a, ctx.nomesDosPontos, await buscarReserva(ctx, a.reserva_id)), tipo: "cancelar", args: {}, reservaId: a.reserva_id };
    case "lancar_rascunho":
    case "descartar_rascunho": {
      const { data: d } = await ctx.db.from("reservation_drafts").select("*").eq("id", a.rascunho_id).maybeSingle();
      if (!d || d.status !== "pronta") return { erro: "Essa reserva pronta já foi lançada ou descartada." };
      if (a.tipo === "descartar_rascunho") return { ...base, tipo: "descartar_rascunho", args: {}, alvoId: d.id };
      const c = {
        tipo: "criar" as const,
        data: d.trip_date,
        sentido: d.direction,
        tipo_reserva: d.type,
        nome: d.customer_name ?? "",
        telefone: d.phone ?? "",
        ponto: d.route_point_code,
        quantidade: d.quantity ?? 1,
        bairro: d.pickup_neighborhood,
        embarque: d.pickup_detail,
        desembarque: d.dropoff_location,
        pagamento: "dinheiro" as const,
        valor_dito: null,
      };
      const { valor } = await precoDaCriacao(ctx, c);
      const area = c.desembarque ? areaDoDesembarque(c.desembarque, ctx.areas[c.sentido as "ida" | "volta"]) : null;
      return {
        ...base,
        tipo: "lancar_rascunho",
        args: argsDeCriacao(c, valor, `assistente-rascunho-${d.id}`, area),
        alvoId: d.id,
        precoOficial: c.tipo_reserva === "encomenda" ? null : valor,
      };
    }
    case "resolver_pendencia":
      return { ...base, tipo: "resolver_pendencia", args: {}, alvoId: a.pendencia_id };
    case "costume":
      return {
        ...base,
        tipo: "costume",
        alvoId: a.cliente_id,
        args: {
          p_customer_id: a.cliente_id,
          p_direction: a.sentido,
          p_route_point_code: a.ponto,
          p_neighborhood: a.bairro,
          p_detail: a.embarque,
          p_dropoff_location: a.desembarque,
          p_dropoff_area: null,
        },
      };
    case "instruir_cliente":
      return { ...base, tipo: "instruir_cliente", alvoId: a.cliente_id, args: { p_customer_id: a.cliente_id, p_texto: a.texto, p_substituir: false } };
    case "ensinar":
      return { ...base, tipo: "ensinar", args: { p_tipo: a.licao_tipo, p_titulo: a.titulo, p_conteudo: a.conteudo } };
    case "ensinar_lugar":
      return { ...base, tipo: "ensinar_lugar", args: { p_cidade: a.cidade, p_nome: a.nome, p_bairro: a.bairro } };
    case "memoria_salvar":
      return { ...base, tipo: "memoria_salvar", args: { p_conteudo: a.conteudo, p_categoria: a.categoria, p_escopo: a.escopo, p_relevancia: a.relevancia, p_expira_em: a.expira_em } };
    case "memoria_corrigir":
      return {
        ...base,
        tipo: "memoria_corrigir",
        alvoId: a.memoria_id,
        args: { p_conteudo: a.conteudo, p_categoria: a.categoria, p_escopo: a.escopo, p_relevancia: a.relevancia, p_expira_em: a.expira_em, p_versao: a.versao },
      };
    case "memoria_remover":
      return { ...base, tipo: "memoria_remover", alvoId: a.memoria_id, args: { p_versao: a.versao } };
  }
}

// `id` = proposta_id: o app antigo em cache lê `id` (sem ele o cartão quebrava); ele não confirma mais (400 "Atualize o app").
type Proposta = { id: string; proposta_id: string; estado: "aguardando"; expira_em: string; descricao: string; tipo: Acao["tipo"]; aviso: string | null; valor_solicitado: number | null };

/** Grava a proposta no banco (rpc_assistente_propor com o ator verificado). `substituir`: a nova vale no lugar das que esperavam (voz). */
async function gravarProposta(a: Acao, ctx: Contexto, substituir: boolean, substituiId: string | null = null): Promise<{ ok: true; proposta: Proposta; substituidas: string[] } | { ok: false; codigo: string; mensagem: string }> {
  const p = await propostaDaAcao(a, ctx);
  if ("erro" in p) return { ok: false, codigo: "FALHOU", mensagem: p.erro };
  const g = await gravarPropostaVia(supabaseAdmin, p, {
    userId: ctx.userId,
    origem: ctx.origem,
    sessao: a.tipo === "retomar_operacao" ? sessaoDaRetomada(a.origem_id) : ctx.origem === "voz" ? `voz:${ctx.userId}` : null,
    correlationId: ctx.correlationId,
    substituir,
    substituiId,
  });
  if (!g.ok) return { ok: false, codigo: g.codigo, mensagem: g.mensagem };
  return {
    ok: true,
    substituidas: g.substituidas,
    proposta: {
      id: g.propostaId,
      proposta_id: g.propostaId,
      estado: "aguardando",
      expira_em: g.expiraEm,
      descricao: p.resumo,
      tipo: (a.tipo === "retomar_operacao" ? a.tipo_original : a.tipo) as Acao["tipo"],
      aviso: a.tipo === "criar" ? a.aviso : null,
      valor_solicitado: p.valorSolicitado,
    },
  };
}

/** Preço da tabela de uma proposta de criar/mudar/lançar, recalculado agora (vai em p_preco_conferido). null = sem preço na tabela. */
async function precoDaProposta(ctx: Contexto, linha: Linha): Promise<number | null> {
  const a = (linha.args ?? {}) as Linha;
  if (linha.tipo === "mudar") {
    const atual = await buscarReserva(ctx, String(linha.reserva_id ?? ""));
    if (!atual || atual.tipo === "encomenda") return null;
    const mv = (a.move ?? {}) as Linha;
    const det = (a.edit?.p_details ?? {}) as Linha;
    return await precoDaMudanca(ctx, atual, {
      nova_data: null,
      novo_sentido: mv.p_new_direction ?? null,
      novo_ponto: mv.p_new_route_point_code ?? null,
      embarque: det.pickup_detail ?? null,
      bairro: det.pickup_neighborhood ?? null,
      desembarque: det.dropoff_location ?? null,
      quantidade: null,
      nome: null,
      telefone: null,
      valor_dito: null,
      pagamento: null,
      pago: null,
    });
  }
  if (a.p_type === "encomenda") return null;
  const { valor } = await precoDaCriacao(ctx, {
    tipo: "criar",
    data: String(a.p_trip_date ?? ""),
    sentido: a.p_direction,
    tipo_reserva: "passagem",
    nome: "",
    telefone: "",
    ponto: a.p_route_point_code ?? null,
    quantidade: 1,
    bairro: a.p_pickup_neighborhood ?? null,
    embarque: a.p_pickup_detail ?? null,
    desembarque: a.p_dropoff_location ?? null,
    pagamento: "dinheiro",
    valor_dito: null,
  });
  return valor;
}

/** Confirma ou recusa uma proposta POR ID (o banco executa). Nada de ação vinda do navegador. */
export async function decidirProposta(propostaId: string, decisao: "confirmar" | "recusar", ctx: Contexto): Promise<Decidida> {
  return await decidirPropostaVia(supabaseAdmin, {
    propostaId,
    decisao,
    userId: ctx.userId,
    correlationId: ctx.correlationId,
    precoAtual: (linha) => precoDaProposta(ctx, linha),
  });
}

/** Resposta padronizada de uma decisão (confirmar/recusar), com o estado REAL da proposta no banco. */
export function respostaDaDecisao(d: Decidida, propostaId: string, ctx: Contexto): RespostaDoMotor {
  return {
    request_id: crypto.randomUUID(),
    correlation_id: ctx.correlationId,
    proposal_id: propostaId,
    status: d.estado ? estadoPadrao("proposta", d.estado) : d.ok ? "completed" : "failed",
    result: d.ok ? { mensagem: d.mensagem, replay: d.replay } : null,
    error: d.ok ? null : { codigo: d.codigo, mensagem: d.mensagem },
  };
}

/** Correção ou outro pedido durante o "Confirma?": as propostas pendentes são recusadas no banco (um "sim" depois não as confirma). */
export async function encerrarPendentes(ids: string[], ctx: Contexto): Promise<number> {
  return await encerrarPendentesDaCorrecao(supabaseAdmin, { ids, userId: ctx.userId, correlationId: ctx.correlationId });
}

/** Histórico de propostas/operações da pessoa por correlation_id (rpc 201, só service_role; o ator é o usuário já verificado). */
export async function historicoDoUsuario(
  userId: string,
  limite: number,
): Promise<{ ok: true; grupos: unknown[]; limite: number } | { ok: false; codigo: string; mensagem: string }> {
  const { data, error } = await supabaseAdmin.rpc("rpc_assistente_historico", { p_actor: userId, p_limite: limite });
  if (error || !data || data.success === false) {
    const codigo = String(data?.codigo ?? "FALHOU");
    return { ok: false, codigo, mensagem: codigoParaTexto(codigo) };
  }
  return { ok: true, grupos: Array.isArray(data.grupos) ? data.grupos : Array.isArray(data) ? data : [], limite };
}

/** Grava a fala do usuário e a resposta do Arion (30 dias, só do próprio usuário). Nunca lança: falha vira aviso. */
export async function gravarConversa(
  userId: string,
  origem: "web" | "voz",
  correlationId: string,
  fala: string,
  resposta: string,
): Promise<boolean> {
  const linhas = linhasDaConversa(userId, origem, correlationId, fala, resposta);
  if (!linhas.length) return false;
  return await gravarSemDerrubar(
    () => supabaseAdmin.from("assistente_conversas").insert(linhas),
    (motivo) => evento("bot_aviso", { aviso: "assistente_conversa_nao_gravada", correlation_id: correlationId, erro: motivo }),
  );
}

/** Conversas dos últimos 30 dias do usuário (rpc 202, só service_role; o ator é o usuário já verificado), por dia e correlação. */
export async function conversasDoUsuario(
  userId: string,
  limite = 200,
  dias = 30,
): Promise<{ ok: true; por_dia: unknown[] } | { ok: false; codigo: string; mensagem: string }> {
  const { data, error } = await supabaseAdmin.rpc("rpc_assistente_conversas", { p_actor: userId, p_limite: limite, p_dias: dias });
  if (error || !data || data.success === false) {
    const codigo = String(data?.codigo ?? "FALHOU");
    return { ok: false, codigo, mensagem: codigoParaTexto(codigo) };
  }
  return { ok: true, por_dia: Array.isArray(data.por_dia) ? data.por_dia : [] };
}

// ---------------------------------------------------------------------------
// Uso e teto de gasto
// ---------------------------------------------------------------------------

export async function gastoDoMes(): Promise<{ gasto: number; teto: number }> {
  const inicio = `${diaCivil(new Date()).slice(0, 8)}01`;
  const [{ data: linhas }, { data: cfg }] = await Promise.all([
    supabaseAdmin.from("assistente_uso").select("custo_usd").gte("created_at", `${inicio}T03:00:00Z`),
    supabaseAdmin.from("settings").select("value").eq("key", "assistant_budget").maybeSingle(),
  ]);
  const gasto = (linhas ?? []).reduce((s: number, l: Linha) => s + Number(l.custo_usd ?? 0), 0);
  const teto = Number(cfg?.value?.usd_mensal ?? 20);
  return { gasto: Math.round(gasto * 100) / 100, teto };
}

export async function registrarUso(
  userId: string,
  modelo: string,
  uso: Required<Omit<Uso, "cache_creation">>,
  custo: number,
  correlationId?: string, // ler-documento não tem conversa: fica sem correlação
) {
  const { error } = await supabaseAdmin.from("assistente_uso").insert({
    user_id: userId,
    modelo,
    entrada: uso.input_tokens,
    saida: uso.output_tokens,
    cache_leitura: uso.cache_read_input_tokens,
    cache_escrita: uso.cache_creation_input_tokens,
    custo_usd: custo,
    correlation_id: correlationId ?? null,
  });
  if (error) evento("bot_aviso", { aviso: "assistente_uso_nao_gravado", correlation_id: correlationId, erro: error.message.slice(0, 200) });
}
