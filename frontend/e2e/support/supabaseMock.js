// e2e/support/supabaseMock.js
//
// Harness de e2e sem backend (issue #4). Não existe projeto Supabase de
// teste no CI, então este helper:
//   1) injeta uma sessão de auth válida no localStorage antes do app subir
//      (o AuthGate acha que já tem login);
//   2) intercepta as chamadas PostgREST / RPC / realtime com respostas
//      controladas por cenário.
//
// O objetivo NÃO é reimplementar o Postgres — é dar dados estáveis o
// suficiente para dirigir os fluxos de tela (Reservar, Lista/embarque) e
// verificar o que a UI faz com a resposta do banco (confirmação, viagem
// lotada -> lista de espera, marcar embarcado).

const PROJECT_REF = "e2e-placeholder"; // casa com playwright.config.js
const AUTH_STORAGE_KEY = `sb-${PROJECT_REF}-auth-token`;

// retrato de um dia no formato de fn_assemble_reservas_do_dia (database/60)
export const SNAPSHOT_BACKUP_DIA = {
  versao: 1,
  dia: "2026-10-23",
  reservas: [
    {
      reserva: {
        quantity: 2,
        status: "confirmada",
        type: "passagem",
        pickup_neighborhood: "Cohatrac",
        street: "Rua 7",
        deleted_at: null,
      },
      cliente: { nome: "Maria Backup", telefone: "98987654321" },
      viagem: { direcao: "ida" },
      ponto: { nome: "Buscar em Casa" },
    },
  ],
};

const FAKE_USER = {
  id: "00000000-0000-4000-8000-000000000001",
  aud: "authenticated",
  role: "authenticated",
  email: "e2e@rota-pirapemas.local",
  user_metadata: {},
  app_metadata: { provider: "email" },
};

// vence em 2100: o relógio da página é fixado (`hora`) e pode estar horas à frente do da máquina
const SESSAO_VENCE_EM = 4102444800;

function fakeSession() {
  return {
    access_token: "e2e-access-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: SESSAO_VENCE_EM,
    refresh_token: "e2e-refresh-token",
    user: FAKE_USER,
  };
}

const ROUTE_POINTS = [
  {
    id: "rp-busca",
    direction: "ida",
    code: "busca",
    name: "Buscar em Casa",
    base_time: "05:00:00",
    price: null,
    requires_detail: true,
    detail_label: "Bairro",
    boarding_window: null,
    is_core: true,
    display_order: 0,
    active: true,
    deleted_at: null,
  },
  {
    id: "rp-rodoviaria",
    direction: "ida",
    code: "rodoviaria",
    name: "Rodoviária",
    base_time: "05:40:00",
    price: 60,
    requires_detail: false,
    detail_label: null,
    boarding_window: null,
    is_core: true,
    display_order: 1,
    active: true,
    deleted_at: null,
  },
  {
    id: "rp-outro",
    direction: "ida",
    code: "outro",
    name: "Outros",
    base_time: "06:30:00",
    price: 60,
    requires_detail: true,
    detail_label: "Local de embarque",
    boarding_window: null,
    is_core: true,
    display_order: 2,
    active: true,
    deleted_at: null,
  },
  {
    id: "rp-pirapemas",
    direction: "volta",
    code: "pirapemas",
    name: "Pirapemas centro",
    base_time: "13:00:00",
    price: 60,
    requires_detail: false,
    detail_label: null,
    boarding_window: "12:00 – 13:00",
    is_core: true,
    display_order: 1,
    active: true,
    deleted_at: null,
  },
];

const SETTINGS = [
  { key: "attendance_mode", value: { mode: "ia" } },
  { key: "monday_adjustment", value: { active: true, hours: 1 } },
  { key: "pix", value: { key: "98981012388", name: "A O Castelo Transporte e Turismo" } },
  { key: "served_cities", value: ["sao luis", "cantanhede", "pirapemas"] },
  { key: "intermediate_cities", value: ["bacabeira", "santa rita"] },
  { key: "chatwoot", value: { url: "https://chatwoot.e2e.local/app/accounts/1" } },
  { key: "auto_revenue", value: { enabled: false } },
];

function json(body, status = 200, headers = null) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
    headers: headers || undefined,
  };
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {object} [opts]
 * @param {string} [opts.role="atendente"] papel do usuário de teste
 * @param {Array}  [opts.reservations=[]]  linhas de v_reservations_flat
 * @param {object} [opts.occupancy]        { [`${data}|${direcao}`]: {capacity, occupied, available} }
 * @param {object} [opts.createResult]     resposta de rpc_create_reservation
 * @param {(route)=>void} [opts.onCreate]  callback quando rpc_create_reservation é chamado
 * @param {(route)=>void} [opts.onEdit]    callback quando rpc_edit_reservation é chamado
 * @param {object} [opts.costumes={}]       endereço de costume por cliente: { [customer_id]: { ida, volta, sentido_sugerido } }
 * @param {Array}  [opts.notifications=[]]  linhas de v_app_notifications
 * @param {Array}  [opts.pendencias=[]]     linhas de v_pendencias_atendimento
 * @param {Array}  [opts.notes=[]]          linhas iniciais de notes (bloco de notas)
 */
export async function mockSupabase(page, opts = {}) {
  const {
    role = "atendente",
    occupancy = {},
    createResult = {
      success: true,
      reservation_id: "e2e-res-1",
      status: "confirmada",
      message: "created",
    },
    onCreate,
    onEdit,
    backupsDia: backupsIniciais = [],
    botLearnings: botLearningsIniciais = [],
    botCustomerNotes: botCustomerNotesIniciais = [],
    botTransicoes = [], // histórico das lições (bot_transicoes, entidade 'licao')
    botTesteResumo = { testadas: 0, aprovadas: 0, reprovadas: 0, criticas: 0 },
    botStats = {
      success: true,
      observacoes: 0,
      pendentes: 0,
      ultima_observacao: null,
      ultimo_aprendizado: null,
      dias_guardados: 90,
    },
    // acerto do bot (issue #311): sem reservas por padrão
    botAcerto = {
      success: true,
      dias: 30,
      lancadas: 0,
      corrigidas: 0,
      completadas: 0,
      canceladas: 0,
      acerto: null,
      correcoes: [],
    },
    // tarefas do Arion (database/162): linhas de bot_tarefas; rpc_tarefa_resolver muda o estado
    botTarefas: botTarefasIniciais = [],
    onResolverTarefa,
    // tela Arion (database/166): resposta de rpc_arion_painel, operações com problema e correções abertas
    arionPainel = {
      success: true,
      dias: 7,
      pedidos: {},
      operacoes: {},
      mensagens: {},
      latencia_s: { p50: null, p90: null, amostra: 0 },
      ultima_recebida: null,
      ultima_concluida: null,
      transferencias_para_humano: 0,
    },
    arionOperacoes = [],
    // cartão de bairros sem mapeamento (database/172); `null` = a RPC falha
    bairrosSemMapeamento = {
      success: true,
      dias: 90,
      cobertura: {},
      sem_mapeamento: [],
      apelidos_orfaos: [],
    },
    // rpc_arion_qualidade (database/171); `null` = sem dados no período
    arionQualidade = null,
    arionCorrecoesAbertas = 0,
    botAprendizadoResumo = {
      observacoes: 0,
      novas: 0,
      reforcos: 0,
      atualizadas: 0,
      clientes: 0,
      ignoradas: 0,
    },
    notifications = [],
    pendencias = [],
    // relógio dos testes: hoje às 6h em São Luís (antes de a Ida sair). A Agenda abre na Volta
    // depois das 9h (#391); sem isso, os testes da Ida falhavam conforme a hora em que rodavam.
    // `hora: null` usa o relógio de verdade.
    hora = "06:00",
  } = opts;
  if (hora) {
    const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Fortaleza" }).format(
      new Date(),
    );
    await page.clock.setFixedTime(new Date(`${hoje}T${hora}:00-03:00`));
  }
  const botTarefas = botTarefasIniciais.map((t) => ({ ...t }));
  let arionPainelFalha = false;
  // mutável: rpc_edit_reservation aplica mudanças simples no array
  let reservations = (opts.reservations ?? []).map((r) => ({ ...r }));

  await page.addInitScript(
    ([key, session]) => {
      window.localStorage.setItem(key, JSON.stringify(session));
    },
    [AUTH_STORAGE_KEY, fakeSession()],
  );

  // a letra do Google não entra no teste (rede do CI)
  await page.route("**/fonts.googleapis.com/**", (route) =>
    route.fulfill({ contentType: "text/css", body: "" }),
  );

  // realtime: nunca conecta
  await page.route("**/realtime/v1/**", (route) => route.abort());

  // Edge Functions (ex.: create-user da aba Sistema → Equipe)
  await page.route("**/functions/v1/**", (route) =>
    route.fulfill(json({ success: true, id: "e2e-new-user" })),
  );

  // "Aprender agora" (Edge Function bot-aprender, só admin)
  await page.route("**/functions/v1/bot-aprender", (route) => {
    const corpo = route.request().postDataJSON?.() ?? {};
    return route.fulfill(
      json({
        success: true,
        resumo: corpo.acao === "testar" ? botTesteResumo : botAprendizadoResumo,
      }),
    );
  });

  // "Avisar passageiros" (issue #432): a Edge Function avisar-passageiros e o registro dos avisos.
  // opts.avisoForaDaJanela = ids de reserva que não recebem (fora das 24 h); o resto "enviado".
  const avisosRows = [];
  const avisosPedidos = [];
  const avisosTipos = [];
  await page.route("**/functions/v1/avisar-passageiros", (route) => {
    const corpo = route.request().postDataJSON?.() ?? {};
    const itens = corpo.itens ?? [];
    avisosPedidos.push(itens);
    avisosTipos.push(corpo.tipo ?? "horario");
    const fora = new Set(opts.avisoForaDaJanela ?? []);
    const resultados = itens.map((i) => ({
      reservation_id: i.reservation_id,
      status: fora.has(i.reservation_id) ? "fora_da_janela" : "enviado",
    }));
    const doDia = (opts.reservations ?? []).reduce((m, r) => m.set(r.id, r), new Map());
    for (const r of resultados) {
      const res = doDia.get(r.reservation_id);
      avisosRows.push({
        tipo: corpo.tipo ?? "horario",
        reservation_id: r.reservation_id,
        trip_date: res?.data,
        direction: res?.direcao,
        status: r.status,
        modo: r.status === "enviado" ? "texto" : null,
        erro: null,
        criado_em: new Date().toISOString(),
      });
    }
    return route.fulfill(json({ success: true, resultados }));
  });
  page.avisosPedidos = avisosPedidos;
  page.avisosTipos = avisosTipos;

  // auth: getUser / refresh
  await page.route("**/auth/v1/**", (route) => {
    const url = route.request().url();
    if (url.includes("/user")) return route.fulfill(json(FAKE_USER));
    if (url.includes("/token")) return route.fulfill(json(fakeSession()));
    if (url.includes("/logout")) return route.fulfill(json({}, 204));
    return route.fulfill(json({}));
  });

  // bloco de notas (issue #90 → notas soltas) — stateful dentro do cenário
  let notesRows = (opts.notes ?? []).map((n) => ({ ...n }));
  let noteSeq = 0;
  // categorias de despesa (Gestão + Financeiro, database/22 e 43) — stateful,
  // pra testar criar/editar/remover pela aba Categorias.
  let expenseCategories = (
    opts.expenseCategories ?? [
      {
        id: "ec-1",
        slug: "lavagem",
        label: "Lavagem",
        grupo: "Veículo",
        kind: "gestao",
        icon: "Sparkles",
        sort_order: 10,
        active: true,
      },
      {
        id: "ec-2",
        slug: "combustivel",
        label: "Combustível",
        grupo: "Caixa do dia",
        kind: "despesa",
        icon: "Fuel",
        sort_order: 10,
        active: true,
      },
      {
        id: "ec-3",
        slug: "outro",
        label: "Outro",
        grupo: "Caixa do dia",
        kind: "despesa",
        icon: "Receipt",
        sort_order: 50,
        active: true,
      },
    ]
  ).map((c) => ({ ...c }));
  let categorySeq = 0;
  // Frota (database/46) — veículos, manutenção e tipos de manutenção,
  // stateful pra testar criar/remover veículo, editar manutenção etc.
  let vehiclesRows = (
    opts.vehicles ?? [
      {
        id: "veh-1",
        name: "Ônibus",
        plate: "ABC-1234",
        type: "onibus",
        capacity: 31,
        is_default: true,
        active: true,
      },
    ]
  ).map((v) => ({ ...v }));
  let vehicleSeq = 0;
  // viagens com veículo e lugares (issue #408): a van reserva num dia escolhido na Operação
  let tripsRows = (opts.trips ?? []).map((t) => ({ ...t }));
  let maintenanceRows = (opts.maintenance ?? []).map((m) => ({ ...m }));
  let maintenanceSeq = 0;
  let maintenanceTypesRows = (
    opts.maintenanceTypes ?? [
      { id: "mt-1", label: "Troca de óleo", active: true, sort_order: 10 },
      { id: "mt-2", label: "Revisão geral", active: true, sort_order: 20 },
    ]
  ).map((t) => ({ ...t }));
  let maintenanceTypeSeq = 0;
  // log de erros (database/36+47) — stateful pra testar "Resolver"
  let errorLogRows = (opts.errorLog ?? []).map((e) => ({ ...e }));
  // painel de atendimento (database/52): fila espelhada do Chatwoot + perguntas sem resposta
  const atendimentoRows = (opts.atendimento ?? []).map((c) => ({ ...c }));
  // locais de Outros com preço próprio (issue #263)
  const locaisOutrosRows = opts.locaisOutros ?? [
    { id: "lo-aeroporto", local: "Aeroporto", price: 70 },
  ];
  // reservas preparadas pela IA (issue #254)
  let rascunhosRows = (opts.rascunhos ?? []).map((r) => ({ status: "pronta", ...r }));
  let botUnansweredRows = (opts.botUnanswered ?? []).map((q) => ({ resolved_at: null, ...q }));
  // base de conhecimento do bot (database/50) — stateful pra testar o CRUD
  let botKnowledgeRows = (opts.botKnowledge ?? []).map((k) => ({ ...k }));
  let botKnowledgeSeq = 0;
  // passageiros/CRM (database/49) — stateful pra testar remover cadastro
  let customersStatsRows = (opts.customersStats ?? []).map((c) => ({ ...c }));
  // endereço de costume (database/66) — stateful: fixar/soltar mudam o que a tela relê
  const costumes = structuredClone(opts.costumes ?? {});
  // quem busca em casa (issue #96) — override por reserva, stateful
  const buscaOverride = {};
  const seqOverride = {};
  const seqDesembarqueOverride = {};
  const statusOverride = {};
  const extraOverride = {}; // fora_lotacao por reserva (database/61)
  let botLearnings = botLearningsIniciais.map((l) => ({ ...l }));
  let botCustomerNotes = botCustomerNotesIniciais.map((n) => ({ ...n }));
  let financeiroRows = (opts.financialEntries ?? []).map((e) => ({ ...e }));
  // sino de notificações (issue #112) — stateful "lida" por id
  const lidas = new Set();
  const limpadas = new Set();
  // backups diários das reservas (issue #208) — stateful
  let backupsDia = backupsIniciais.map((b) => ({ ...b }));
  // pendências de atendimento (issue #118) — stateful
  let tickets = pendencias.map((p) => ({ ...p }));
  let ticketSeq = 0;

  await page.route("**/rest/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace("/rest/v1/", "");
    const wantsObject = (req.headers().accept || "").includes("pgrst.object");

    if (path === "avisos_passageiros") {
      const data = (url.searchParams.get("trip_date") ?? "").replace(/^eq\./, "");
      const dir = (url.searchParams.get("direction") ?? "").replace(/^eq\./, "");
      const linhas = avisosRows
        .filter((a) => (!data || a.trip_date === data) && (!dir || a.direction === dir))
        .sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)));
      return route.fulfill(json(linhas));
    }
    if (path === "notes") {
      if (req.method() === "GET") {
        const sorted = [...notesRows].sort((a, b) =>
          a.pinned === b.pinned
            ? new Date(b.updated_at) - new Date(a.updated_at)
            : a.pinned
              ? -1
              : 1,
        );
        return route.fulfill(json(wantsObject ? (sorted[0] ?? null) : sorted));
      }
      if (req.method() === "POST") {
        const body = req.postDataJSON?.() ?? {};
        noteSeq += 1;
        const now = new Date().toISOString();
        const row = {
          id: `note-${noteSeq}`,
          content: body.content ?? "",
          pinned: false,
          created_at: now,
          updated_at: now,
          updated_by: FAKE_USER.id,
        };
        notesRows = [row, ...notesRows];
        return route.fulfill(json(wantsObject ? row : [row]));
      }
      if (req.method() === "PATCH") {
        const id = url.searchParams.get("id")?.replace("eq.", "");
        const body = req.postDataJSON?.() ?? {};
        notesRows = notesRows.map((n) =>
          n.id === id ? { ...n, ...body, updated_at: new Date().toISOString() } : n,
        );
        const updated = notesRows.find((n) => n.id === id) ?? null;
        return route.fulfill(json(wantsObject ? updated : [updated]));
      }
      if (req.method() === "DELETE") {
        const id = url.searchParams.get("id")?.replace("eq.", "");
        notesRows = notesRows.filter((n) => n.id !== id);
        return route.fulfill(json([]));
      }
      return route.fulfill(json([]));
    }

    // backup diário das reservas do dia (issue #208) — stateful
    if (path === "reservation_day_backups") {
      if (req.method() === "GET") {
        const id = url.searchParams.get("id")?.replace("eq.", "");
        if (id) {
          const b = backupsDia.find((x) => x.id === id);
          return route.fulfill(json(wantsObject ? { data: b?.data } : [{ data: b?.data }]));
        }
        return route.fulfill(json(backupsDia.map(({ data: _data, ...meta }) => meta)));
      }
      return route.fulfill(json([]));
    }

    // RPCs
    if (path.startsWith("rpc/")) {
      const fn = path.slice(4);
      if (fn === "rpc_create_reservation") {
        onCreate?.(route);
        // opts.duplicada: o banco recusa até a tela reenviar com permitir_duplicada
        if (opts.duplicada && req.postDataJSON?.()?.p_extra_data?.permitir_duplicada !== true) {
          return route.fulfill(
            json({
              success: false,
              status: "duplicate",
              code: "RESERVA_DUPLICADA",
              message:
                "Maria já tem reserva nesta viagem: 1 passagem(ns) em Rodoviária (confirmada).",
            }),
          );
        }
        return route.fulfill(json(createResult));
      }
      if (fn === "rpc_backup_reservas_do_dia") {
        backupsDia = [
          {
            id: `bk-${backupsDia.length + 1}`,
            backup_date: "2026-10-23",
            taken_at: "2026-10-23T15:00:00Z",
            origem: "manual",
            reservas_total: 1,
            reservas_canceladas: 0,
            passagens: 2,
            size_bytes: 900,
            data: SNAPSHOT_BACKUP_DIA,
          },
          ...backupsDia,
        ];
        return route.fulfill(json({ success: true, reservas: 1 }));
      }
      if (fn === "rpc_ensure_trips") return route.fulfill(json({ success: true, created: 0 }));
      if (fn === "rpc_confirmar_veiculo") {
        const b = req.postDataJSON?.() ?? {};
        const t = tripsRows.find(
          (x) => x.trip_date === b.p_trip_date && x.direction === b.p_direction,
        );
        const veiculo = vehiclesRows.find((v) => v.id === b.p_vehicle_id);
        if (t && veiculo)
          Object.assign(t, {
            vehicle_id: veiculo.id,
            capacity: veiculo.capacity,
            vehicle_confirmed_at: new Date().toISOString(),
          });
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_vendas_da_viagem") {
        const b = req.postDataJSON?.() ?? {};
        const t = tripsRows.find((x) => x.id === b.p_trip_id);
        if (t) t.sales_closed_at = b.p_fechar ? new Date().toISOString() : null;
        return route.fulfill(json({ success: true, fechada: b.p_fechar }));
      }
      if (fn === "rpc_veiculo_da_viagem") {
        const b = req.postDataJSON?.() ?? {};
        const veiculo = vehiclesRows.find((v) => v.id === b.p_vehicle_id);
        const ocupados = occupancy[`${b.p_trip_date}|${b.p_direction}`]?.occupied ?? 0;
        if (veiculo && ocupados > veiculo.capacity) {
          return route.fulfill(
            json({
              success: false,
              code: "LOTACAO_MAIOR",
              message: `Essa viagem já tem ${ocupados} passageiros e ${veiculo.name} leva ${veiculo.capacity}. Mova ou cancele ${ocupados - veiculo.capacity} antes de trocar.`,
            }),
          );
        }
        const existe = tripsRows.find(
          (t) => t.trip_date === b.p_trip_date && t.direction === b.p_direction,
        );
        if (existe) {
          existe.vehicle_id = veiculo.id;
          existe.capacity = veiculo.capacity;
        } else {
          tripsRows = [
            ...tripsRows,
            {
              id: `trip-${b.p_trip_date}-${b.p_direction}`,
              trip_date: b.p_trip_date,
              direction: b.p_direction,
              vehicle_id: veiculo.id,
              capacity: veiculo.capacity,
              status: "agendada",
            },
          ];
        }
        opts.onTrocarVeiculo?.(b);
        return route.fulfill(
          json({ success: true, message: "updated", capacity: veiculo.capacity }),
        );
      }
      if (fn === "rpc_set_pickup_transport_many") {
        const b = req.postDataJSON?.() ?? {};
        for (const id of b.p_ids ?? []) buscaOverride[id] = b.p_mode;
        return route.fulfill(
          json({ success: true, mode: b.p_mode, updated: (b.p_ids ?? []).length }),
        );
      }
      if (fn === "rpc_reorder_pickup") {
        const b = req.postDataJSON?.() ?? {};
        (b.p_ids ?? []).forEach((id, i) => {
          seqOverride[id] = i + 1;
        });
        return route.fulfill(json({ success: true, updated: (b.p_ids ?? []).length }));
      }
      if (fn === "rpc_reorder_dropoff") {
        const b = req.postDataJSON?.() ?? {};
        (b.p_ids ?? []).forEach((id, i) => {
          seqDesembarqueOverride[id] = i + 1;
        });
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_set_pickup_transport") {
        const b = req.postDataJSON?.() ?? {};
        if (b.p_reservation_id) buscaOverride[b.p_reservation_id] = b.p_mode;
        return route.fulfill(json({ success: true, mode: b.p_mode }));
      }
      if (fn === "rpc_set_passengers_status" || fn === "rpc_confirm_reservation") {
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_edit_reservation") {
        const b = req.postDataJSON?.() ?? {};
        // aplica o que dá no array em memória — o suficiente pros testes
        // (inclui mover/status/extra_data, usado pra agendar encomenda).
        if (b.p_reservation_id) {
          reservations = reservations.map((r) => {
            if (r.id !== b.p_reservation_id) return r;
            return {
              ...r,
              desembarque: b.p_details?.dropoff_location ?? r.desembarque,
              valorTotal: b.p_details?.unit_price != null ? b.p_details.unit_price : r.valorTotal,
              quantidade: b.p_quantity ?? r.quantidade,
              ...(b.p_move
                ? {
                    data: b.p_move.trip_date,
                    direcao: b.p_move.direction,
                    pontoId: b.p_move.route_point_code,
                  }
                : {}),
              ...(b.p_contact
                ? { nome: b.p_contact.name ?? r.nome, telefone: b.p_contact.phone ?? r.telefone }
                : {}),
              ...(b.p_status ? { status: b.p_status } : {}),
              extra: b.p_extra_data ? { ...r.extra, ...b.p_extra_data } : r.extra,
            };
          });
        }
        onEdit?.(route);
        return route.fulfill(json({ success: true, message: "edited" }));
      }
      if (fn === "rpc_upsert_expense_category") {
        const b = req.postDataJSON?.() ?? {};
        const slug =
          b.p_slug ||
          b.p_label
            .normalize("NFD")
            .replace(/\p{Diacritic}/gu, "")
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "");
        const existente = expenseCategories.find((c) => c.slug === slug);
        if (existente) {
          Object.assign(existente, {
            label: b.p_label,
            grupo: b.p_grupo ?? existente.grupo,
            kind: b.p_kind ?? existente.kind,
            icon: b.p_icon ?? existente.icon,
          });
        } else {
          categorySeq += 1;
          expenseCategories.push({
            id: `ec-novo-${categorySeq}`,
            slug,
            label: b.p_label,
            grupo: b.p_grupo ?? "Estrutura",
            kind: b.p_kind ?? "gestao",
            icon: b.p_icon ?? null,
            sort_order: b.p_sort_order ?? 100,
            active: true,
          });
        }
        return route.fulfill(
          json({ success: true, id: (existente ?? expenseCategories.at(-1)).id, slug }),
        );
      }
      if (fn === "rpc_soft_delete_expense_category") {
        const b = req.postDataJSON?.() ?? {};
        expenseCategories = expenseCategories.filter((c) => c.id !== b.p_id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_soft_delete_vehicle") {
        const b = req.postDataJSON?.() ?? {};
        const alvo = vehiclesRows.find((v) => v.id === b.p_id);
        if (!alvo)
          return route.fulfill(json({ success: false, message: "Veículo não encontrado." }));
        if (alvo.is_default) {
          return route.fulfill(
            json({
              success: false,
              message: "Defina outro veículo como padrão antes de remover este.",
            }),
          );
        }
        vehiclesRows = vehiclesRows.filter((v) => v.id !== b.p_id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_soft_delete_customer") {
        const b = req.postDataJSON?.() ?? {};
        const alvo = customersStatsRows.find((c) => c.customer_id === b.p_id);
        if (!alvo)
          return route.fulfill(json({ success: false, message: "Passageiro não encontrado." }));
        customersStatsRows = customersStatsRows.filter((c) => c.customer_id !== b.p_id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_mark_notifications_read") {
        const b = req.postDataJSON?.() ?? {};
        for (const id of b.p_ids ?? []) lidas.add(id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_mark_all_notifications_read") {
        for (const n of notifications) lidas.add(n.id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_restore_reservation") {
        const b = req.postDataJSON?.() ?? {};
        if (opts.restoreRecusado) {
          return route.fulfill(
            json({ success: false, message: "Não foi possível restaurar: viagem lotada." }),
          );
        }
        statusOverride[b.p_reservation_id] = "confirmada";
        return route.fulfill(json({ success: true, status: "confirmada" }));
      }
      if (fn === "rpc_descartar_rascunho_de_reserva") {
        const id = req.postDataJSON?.()?.p_draft_id;
        rascunhosRows = rascunhosRows.map((r) =>
          r.id === id ? { ...r, status: "descartada" } : r,
        );
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_endereco_de_costume") {
        const c = costumes[req.postDataJSON?.()?.p_customer_id] ?? {};
        return route.fulfill(
          json({
            success: true,
            ida: c.ida ?? null,
            volta: c.volta ?? null,
            sentido_sugerido: c.sentido_sugerido ?? null,
          }),
        );
      }
      if (fn === "rpc_definir_endereco_de_costume") {
        const b = req.postDataJSON?.() ?? {};
        costumes[b.p_customer_id] = {
          ...costumes[b.p_customer_id],
          [b.p_direction]: {
            fonte: "manual",
            route_point_code: b.p_route_point_code,
            route_point_name: b.p_route_point_code,
            neighborhood: b.p_neighborhood,
            detail: b.p_detail,
            dropoff_location: b.p_dropoff_location,
            dropoff_area: b.p_dropoff_area,
          },
        };
        return route.fulfill(json({ success: true, id: "e2e-costume" }));
      }
      if (fn === "rpc_limpar_endereco_de_costume") {
        const b = req.postDataJSON?.() ?? {};
        if (costumes[b.p_customer_id]) costumes[b.p_customer_id][b.p_direction] = null;
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_arion_painel") {
        return route.fulfill(
          json(
            arionPainelFalha ? { success: false, message: "Sem permissão." } : { ...arionPainel },
          ),
        );
      }
      if (fn === "rpc_bairros_sem_mapeamento") {
        return route.fulfill(
          json(bairrosSemMapeamento ?? { success: false, message: "Sem permissão." }),
        );
      }
      if (fn === "rpc_arion_qualidade") {
        return route.fulfill(
          json(
            arionPainelFalha || !arionQualidade
              ? { success: false, message: "Sem permissão." }
              : { ...arionQualidade },
          ),
        );
      }
      if (fn === "rpc_tarefas_painel") {
        const b = req.postDataJSON?.() ?? {};
        return route.fulfill(
          json(botTarefas.filter((t) => !b.p_estado || t.estado === b.p_estado)),
        );
      }
      if (fn === "rpc_tarefa_resolver") {
        const b = req.postDataJSON?.() ?? {};
        onResolverTarefa?.(b);
        const t = botTarefas.find((x) => x.id === b.p_id);
        if (t) t.estado = b.p_estado;
        return route.fulfill(json(t ?? null));
      }
      if (fn === "rpc_bot_learning_stats") return route.fulfill(json(botStats));
      if (fn === "rpc_licao_decidir") {
        // espelha o portão da 204: crítica só ativa com teste aprovado e replay aprovado
        const b = req.postDataJSON?.() ?? {};
        const l = botLearnings.find((x) => x.id === b.p_licao);
        if (!l)
          return route.fulfill(
            json({
              success: false,
              codigo: "LICAO_NAO_ENCONTRADA",
              message: "Lição não encontrada.",
            }),
          );
        if (b.p_decisao === "aprovar" && l.risco === "critico") {
          if (!l.teste?.aprovado)
            return route.fulfill(
              json({
                success: false,
                codigo: "LICAO_SEM_TESTE",
                message: "Lição crítica precisa do teste.",
              }),
            );
          if (l.teste?.replay?.veredito !== "aprovado")
            return route.fulfill(
              json({
                success: false,
                codigo: "LICAO_SEM_REPLAY",
                message: "Lição crítica precisa do replay.",
              }),
            );
        }
        const status = { aprovar: "ativa", recusar: "recusada", arquivar: "arquivada" }[
          b.p_decisao
        ];
        botLearnings = botLearnings.map((x) =>
          x.id === b.p_licao ? { ...x, status, needs_review: false } : x,
        );
        return route.fulfill(json({ success: true, status }));
      }
      if (fn === "rpc_licao_reverter") {
        const b = req.postDataJSON?.() ?? {};
        const t = botTransicoes.find((x) => x.id === b.p_transicao);
        if (!t)
          return route.fulfill(json({ success: false, message: "Transição não encontrada." }));
        botLearnings = botLearnings.map((l) =>
          l.id === b.p_licao ? { ...l, content: t.dados.content_antes, status: t.de } : l,
        );
        return route.fulfill(json({ success: true, status: t.de }));
      }
      if (fn === "rpc_bot_acerto") return route.fulfill(json(botAcerto));
      if (fn === "rpc_custo_da_ia") {
        return route.fulfill(
          json({
            success: true,
            dias: 7,
            hoje: 0.4,
            periodo: 5.95,
            limite_dia: 3,
            por_origem: [{ origem: "revisor", hoje: 0.39, periodo: 5.26 }],
            por_dia: [],
          }),
        );
      }
      if (fn === "rpc_set_reservation_extra") {
        const b = req.postDataJSON?.() ?? {};
        if (opts.extraRecusado && !b.p_extra) {
          return route.fulfill(
            json({
              success: false,
              message: "A viagem já está lotada — não dá para voltar esta passagem às vagas.",
            }),
          );
        }
        extraOverride[b.p_reservation_id] = !!b.p_extra;
        return route.fulfill(json({ success: true, extra: !!b.p_extra }));
      }
      if (fn === "rpc_cancel_reservation") {
        const b = req.postDataJSON?.() ?? {};
        statusOverride[b.p_reservation_id] = "cancelada";
        return route.fulfill(json({ success: true, message: "cancelled" }));
      }
      if (fn === "rpc_remove_financial_entries") {
        const b = req.postDataJSON?.() ?? {};
        const ids = new Set(b.p_ids ?? []);
        const antes = financeiroRows.length;
        financeiroRows = financeiroRows.filter((e) => !ids.has(e.id));
        return route.fulfill(json({ success: true, removed: antes - financeiroRows.length }));
      }
      if (fn === "rpc_clear_notifications") {
        for (const n of notifications) limpadas.add(n.id);
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_resolve_all_support_tickets") {
        tickets = [];
        return route.fulfill(json({ success: true }));
      }
      if (fn === "rpc_open_support_ticket") {
        const b = req.postDataJSON?.() ?? {};
        ticketSeq += 1;
        tickets = [
          {
            id: `tkt-${ticketSeq}`,
            source: b.p_source ?? "manual",
            phone: b.p_phone ?? null,
            customer_id: b.p_customer_id ?? null,
            assunto: b.p_subject ?? "Atendimento",
            detail: b.p_detail ?? "",
            status: "aberta",
            meta: {},
            created_at: new Date().toISOString(),
            cliente: null,
            aberto_por: "Atendente E2E",
          },
          ...tickets,
        ];
        return route.fulfill(json({ success: true, id: `tkt-${ticketSeq}` }));
      }
      // CRM (issue #446, database/118): números do topo e a conversa da ficha
      if (fn === "fn_resumo_dos_passageiros") {
        const n = (f) => customersStatsRows.filter(f).length;
        return route.fulfill(
          json({
            total: customersStatsRows.length,
            viajaram_30d: n((c) => !!c.ultima_viagem),
            novos_no_mes: n((c) => c.novo),
            a_receber: customersStatsRows.reduce((s, c) => s + Number(c.a_receber || 0), 0),
            a_receber_pessoas: n((c) => Number(c.a_receber) > 0),
            grupos: {
              sumiram: n((c) => c.sumiu),
              sem_pagamento: n((c) => Number(c.a_receber) > 0),
              frequentes: n((c) => c.frequente),
              marcada: n((c) => !!c.proxima_data),
              novos: n((c) => c.novo),
              sem_nome: n((c) => c.sem_nome),
            },
          }),
        );
      }
      if (fn === "fn_possiveis_repetidos") {
        const b = req.postDataJSON?.() ?? {};
        return route.fulfill(json(opts.repetidos?.[b.p_customer_id] ?? []));
      }
      if (fn === "rpc_juntar_cadastros") {
        opts.onJuntar?.(req.postDataJSON?.() ?? {});
        return route.fulfill(json({ success: true, reservas: 2 }));
      }
      if (fn === "rpc_conversa_do_passageiro") {
        return route.fulfill(
          json({
            success: true,
            chatwoot_conversation_id: 77,
            mensagens: [
              { autor: "cliente", texto: "Tem vaga pra quarta?", em: "2026-11-16T09:12:00Z" },
              { autor: "equipe", texto: "Tem sim. Agendado ☑️", em: "2026-11-16T09:20:00Z" },
            ],
            avisos: [
              {
                tipo: "confirmacao",
                status: "enviado",
                dia: "2026-11-17",
                sentido: "ida",
                em: "2026-11-16T21:00:00Z",
                resposta: "sim",
              },
            ],
          }),
        );
      }
      if (fn === "rpc_resolve_support_ticket") {
        const b = req.postDataJSON?.() ?? {};
        tickets = tickets.filter((t) => t.id !== b.p_id);
        return route.fulfill(json({ success: true }));
      }
      return route.fulfill(json({ success: true }));
    }

    const table = path;
    let rows;
    if (table === "users")
      rows = [
        {
          id: FAKE_USER.id,
          name: "Atendente E2E",
          phone: null,
          role,
          active: true,
          somente_leitura: opts.somenteLeitura === true,
          deleted_at: null,
        },
        {
          id: "u-motorista",
          name: "Motorista E2E",
          phone: "98999990000",
          role: "motorista",
          active: true,
          deleted_at: null,
        },
      ];
    else if (table === "route_points") rows = ROUTE_POINTS;
    else if (table === "settings") rows = [...SETTINGS, ...(opts.settings ?? [])];
    else if (table === "v_reservations_flat" && url.searchParams.get("customer_id"))
      // histórico do passageiro no CRM (issue #436)
      rows = reservations.filter(
        (r) => r.customer_id === url.searchParams.get("customer_id").replace("eq.", ""),
      );
    else if (table === "v_reservations_flat")
      rows = reservations.map((r) =>
        buscaOverride[r.id] ||
        seqOverride[r.id] ||
        seqDesembarqueOverride[r.id] ||
        statusOverride[r.id] ||
        extraOverride[r.id] !== undefined
          ? {
              ...r,
              buscaPor: buscaOverride[r.id] ?? r.buscaPor,
              buscaSeq: seqOverride[r.id] ?? r.buscaSeq,
              desembarqueSeq: seqDesembarqueOverride[r.id] ?? r.desembarqueSeq,
              status: statusOverride[r.id] ?? r.status,
              extra:
                extraOverride[r.id] === undefined
                  ? r.extra
                  : { ...r.extra, fora_lotacao: extraOverride[r.id] },
            }
          : r,
      );
    else if (table === "v_trip_occupancy") {
      rows = Object.entries(occupancy).map(([k, v]) => {
        const [trip_date, direction] = k.split("|");
        return { trip_id: `trip-${k}`, trip_date, direction, ...v };
      });
    } else if (table === "trips") rows = tripsRows;
    else if (table === "vehicles" && req.method() === "POST") {
      const body = req.postDataJSON?.() ?? {};
      vehicleSeq += 1;
      const row = { id: `veh-novo-${vehicleSeq}`, is_default: false, active: true, ...body };
      vehiclesRows = [...vehiclesRows, row];
      return route.fulfill(json(wantsObject ? row : [row]));
    } else if (table === "vehicles" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      vehiclesRows = vehiclesRows.map((v) => (v.id === id ? { ...v, ...body } : v));
      const updated = vehiclesRows.find((v) => v.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "vehicles") rows = vehiclesRows;
    else if (table === "maintenance" && req.method() === "POST") {
      const body = req.postDataJSON?.() ?? {};
      maintenanceSeq += 1;
      const row = { id: `maint-novo-${maintenanceSeq}`, deleted_at: null, ...body };
      maintenanceRows = [row, ...maintenanceRows];
      return route.fulfill(json(wantsObject ? row : [row]));
    } else if (table === "maintenance" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      maintenanceRows = maintenanceRows.map((m) => (m.id === id ? { ...m, ...body } : m));
      const updated = maintenanceRows.find((m) => m.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "maintenance") rows = maintenanceRows;
    else if (table === "maintenance_types" && req.method() === "POST") {
      const body = req.postDataJSON?.() ?? {};
      maintenanceTypeSeq += 1;
      const row = { id: `mt-novo-${maintenanceTypeSeq}`, active: true, sort_order: 100, ...body };
      maintenanceTypesRows = [...maintenanceTypesRows, row];
      return route.fulfill(json(wantsObject ? row : [row]));
    } else if (table === "maintenance_types" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      maintenanceTypesRows = maintenanceTypesRows.map((t) => (t.id === id ? { ...t, ...body } : t));
      const updated = maintenanceTypesRows.find((t) => t.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "maintenance_types") rows = maintenanceTypesRows;
    else if (table === "v_atendimento_whatsapp") rows = atendimentoRows;
    else if (table === "boarding_spot_prices") rows = locaisOutrosRows;
    else if (table === "reservation_drafts")
      rows = rascunhosRows.filter((r) => r.status === "pronta");
    else if (table === "bot_unanswered" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      botUnansweredRows = botUnansweredRows.map((q) => (q.id === id ? { ...q, ...body } : q));
      return route.fulfill(json([]));
    } else if (table === "bot_unanswered") rows = botUnansweredRows.filter((q) => !q.resolved_at);
    else if (table === "bot_knowledge" && req.method() === "POST") {
      const body = req.postDataJSON?.() ?? {};
      botKnowledgeSeq += 1;
      const row = {
        id: `bk-novo-${botKnowledgeSeq}`,
        active: true,
        sort_order: 100,
        deleted_at: null,
        ...body,
      };
      botKnowledgeRows = [...botKnowledgeRows, row];
      return route.fulfill(json(wantsObject ? row : [row]));
    } else if (table === "bot_knowledge" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      botKnowledgeRows = botKnowledgeRows.map((k) => (k.id === id ? { ...k, ...body } : k));
      const updated = botKnowledgeRows.find((k) => k.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "bot_knowledge") rows = botKnowledgeRows.filter((k) => !k.deleted_at);
    else if (table === "bot_learnings" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      botLearnings = botLearnings.map((l) => (l.id === id ? { ...l, ...body } : l));
      return route.fulfill(json([]));
    } else if (table === "bot_learnings") rows = botLearnings;
    else if (table === "bot_transicoes") {
      const id = url.searchParams.get("entidade_id")?.replace("eq.", "");
      rows = botTransicoes.filter((t) => t.entidade_id === id);
    } else if (table === "bot_customer_notes" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      botCustomerNotes = botCustomerNotes.map((n) => (n.id === id ? { ...n, ...body } : n));
      return route.fulfill(json([]));
    } else if (table === "bot_customer_notes") {
      rows = botCustomerNotes.map((n) => ({ ...n, customer: { name: n.customer_name } }));
    } else if (table === "expense_categories" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      expenseCategories = expenseCategories.map((c) => (c.id === id ? { ...c, ...body } : c));
      const updated = expenseCategories.find((c) => c.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "expense_categories") rows = expenseCategories;
    else if (table === "neighborhood_pricing")
      rows = [
        { id: "np-1", neighborhood: "Cohama", price: 80 },
        { id: "np-2", neighborhood: "Anjo da Guarda", price: 90 },
        // cadastrado sem preço (issue #330): o dono preenche depois
        { id: "np-3", neighborhood: "Planalto Pingão", price: null },
      ];
    else if (table === "dropoff_areas")
      rows = [
        {
          id: "da-1",
          direction: "ida",
          code: "cantanhede",
          label: "Cantanhede",
          detail_label: "Onde em Cantanhede",
          detail_placeholder: "",
          detail_required: false,
          sort_order: 10,
          active: true,
        },
        {
          id: "da-2",
          direction: "ida",
          code: "pirapemas",
          label: "Pirapemas",
          detail_label: "Onde em Pirapemas",
          detail_placeholder: "",
          detail_required: false,
          sort_order: 20,
          active: true,
        },
        {
          id: "da-3",
          direction: "ida",
          code: "outro",
          label: "Outros locais",
          detail_label: "Onde você vai ficar",
          detail_placeholder: "Descreva o local",
          detail_required: true,
          sort_order: 30,
          active: true,
        },
        {
          id: "da-4",
          direction: "volta",
          code: "casa",
          label: "Em casa (bairro)",
          detail_label: "Bairro onde vai ficar",
          detail_placeholder: "Ex.: Cohama",
          detail_required: true,
          sort_order: 40,
          active: true,
          needs_review: false,
        },
        {
          id: "da-2",
          direction: "ida",
          code: "campestre",
          label: "Campestre",
          detail_required: false,
          sort_order: 50,
          active: true,
          needs_review: true,
        },
        {
          id: "da-3",
          direction: "volta",
          code: "retorno",
          label: "Retorno",
          detail_required: false,
          sort_order: 20,
          active: true,
          needs_review: false,
        },
      ];
    else if (table === "customers") rows = opts.customers ?? [];
    else if (table === "financial_entries") rows = financeiroRows;
    else if (table === "v_contas_a_receber") rows = [];
    else if (table === "v_app_notifications")
      rows = notifications
        .filter((n) => !limpadas.has(n.id))
        .map((n) => ({ ...n, lida: n.lida || lidas.has(n.id) }));
    else if (table === "v_pendencias_atendimento") rows = tickets;
    else if (table === "app_error_log" && req.method() === "PATCH" && !url.searchParams.get("id")) {
      // "Limpar todos" (issue #264): resolve todos os abertos
      const body = req.postDataJSON?.() ?? {};
      const abertos = errorLogRows.filter((e) => !e.resolved_at).map((e) => e.id);
      errorLogRows = errorLogRows.map((e) => (abertos.includes(e.id) ? { ...e, ...body } : e));
      return route.fulfill(json(abertos.map((id) => ({ id }))));
    } else if (table === "app_error_log" && req.method() === "PATCH") {
      const id = url.searchParams.get("id")?.replace("eq.", "");
      const body = req.postDataJSON?.() ?? {};
      errorLogRows = errorLogRows.map((e) => (e.id === id ? { ...e, ...body } : e));
      const updated = errorLogRows.find((e) => e.id === id) ?? null;
      return route.fulfill(json(wantsObject ? updated : [updated]));
    } else if (table === "app_error_log") rows = errorLogRows.filter((e) => !e.resolved_at);
    else if (table === "bot_operacoes") rows = arionOperacoes;
    else if (table === "bot_correcoes")
      return route.fulfill(
        json([], 200, {
          "content-range": `*/${arionCorrecoesAbertas}`,
          "access-control-expose-headers": "content-range",
        }),
      );
    else if (table === "v_diagnostico_reservas") rows = opts.diagnostico ?? [];
    else if (table === "v_customers_stats" && url.searchParams.get("customer_id")) {
      // a ficha de UM passageiro (issue #438)
      const id = url.searchParams.get("customer_id").replace("eq.", "");
      return route.fulfill(json(customersStatsRows.find((c) => c.customer_id === id) ?? null));
    } else if (table === "v_customers_stats") {
      // os grupos do CRM (issue #446) chegam como filtros do PostgREST
      rows = customersStatsRows.filter((c) =>
        [...url.searchParams.entries()].every(([k, v]) => {
          if (v === "eq.true") return c[k] === true;
          if (v.startsWith("gt.")) return Number(c[k] || 0) > Number(v.slice(3));
          if (v === "not.is.null") return c[k] != null;
          return true;
        }),
      );
      return route.fulfill(
        json(rows, 200, { "content-range": `0-${Math.max(rows.length - 1, 0)}/${rows.length}` }),
      );
    } else rows = [];

    // como o PostgREST: no máximo 1.000 linhas por pedido, e respeita offset/limit (issue #442)
    if (!wantsObject && Array.isArray(rows)) {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 1000), 1000);
      rows = rows.slice(offset, offset + limit);
    }
    const body = wantsObject ? (rows[0] ?? null) : rows;
    return route.fulfill(json(body));
  });

  // para simular o que OUTRA pessoa gravou no banco sem este aparelho receber o evento (issue #444)
  return {
    adicionarReserva: (r) => reservations.push({ ...r }),
    arionPainelFalha: (v) => {
      arionPainelFalha = v;
    },
  };
}
