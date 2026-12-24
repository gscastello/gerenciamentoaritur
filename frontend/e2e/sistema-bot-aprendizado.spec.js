import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Issue #218: Sistema → Bot → "Aprendizado do bot" — o bot observa as conversas
// (em qualquer modo) e propõe lições; o dono revisa (aprovar, editar, recusar),
// vê o que ele anotou dos clientes recorrentes e pode mandar aprender na hora.

// crítica que já passou no teste e no replay: o portão do banco deixa o dono aprovar
const PRONTA = {
  risco: "critico",
  teste: {
    aprovado: true,
    motivos: [],
    replay: { veredito: "aprovado", em: new Date().toISOString(), codigo: "b".repeat(64) },
  },
};

const LICOES = [
  {
    id: "l-fato",
    ...PRONTA,
    kind: "fato",
    title: "Bagagem de mão sem custo",
    content: "O atendente informa que uma bolsa de mão não é cobrada.",
    status: "proposta",
    needs_review: true,
    evidence_count: 3,
    last_seen_at: new Date(Date.now() - 3600 * 1000).toISOString(),
  },
  {
    id: "l-ling",
    kind: "linguagem_cliente",
    title: "Pedem 'pra amanhã cedo'",
    content: "Dizem 'pra amanhã cedo' querendo a viagem do dia seguinte de manhã.",
    status: "ativa",
    needs_review: true,
    evidence_count: 5,
    last_seen_at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
  },
  {
    id: "l-uso",
    kind: "estilo_atendente",
    title: "Confirma repetindo o resumo",
    content: "Antes de fechar, o atendente repete data, ponto e quantidade.",
    status: "ativa",
    needs_review: false,
    evidence_count: 8,
    last_seen_at: new Date(Date.now() - 5 * 3600 * 1000).toISOString(),
  },
  {
    id: "l-neg",
    ...PRONTA,
    kind: "negocio",
    title: "Busca em casa antes da rodoviária",
    content: "A van passa nas casas dos clientes e depois segue para a rodoviária.",
    status: "proposta",
    needs_review: true,
    evidence_count: 2,
    last_seen_at: new Date(Date.now() - 6 * 3600 * 1000).toISOString(),
  },
  {
    id: "l-sit",
    kind: "situacao",
    title: "Cliente pede desconto",
    content: "O atendente explica que o valor é fixo e oferece a viagem de ida e volta.",
    status: "ativa",
    needs_review: true,
    evidence_count: 4,
    last_seen_at: new Date(Date.now() - 7 * 3600 * 1000).toISOString(),
  },
  {
    id: "l-rec",
    kind: "fluxo_agendamento",
    title: "Pede o CPF",
    content: "Lição recusada pelo dono em outra revisão.",
    status: "recusada",
    needs_review: false,
    evidence_count: 1,
    last_seen_at: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
  },
];

const STATS = {
  success: true,
  observacoes: 128,
  pendentes: 12,
  ultima_observacao: new Date().toISOString(),
  ultimo_aprendizado: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
  dias_guardados: 90,
};

const NOTAS = [
  {
    id: "n-1",
    customer_id: "c-1",
    customer_name: "Dona Raimunda",
    notes: "Costuma embarcar na Rodoviária às sextas, quase sempre com duas pessoas.",
    status: "ativa",
    evidence_count: 3,
    last_seen_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  },
];

async function abrirAprendizado(page, opts = {}) {
  await mockSupabase(page, {
    role: "admin",
    botLearnings: LICOES,
    botCustomerNotes: NOTAS,
    botStats: STATS,
    ...opts,
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  const sistema = page.getByRole("button", { name: /^Sistema$/ });
  if ((await sistema.count()) === 0) {
    await page.getByRole("button", { name: "Mais" }).click();
  }
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  // a tela Sistema tem abas (issue #397)
  await page.getByRole("button", { name: "Bot", exact: true }).click();
  await expect(page.getByText("Aprendizado do bot")).toBeVisible();
}

test("mostra os números e separa 'para revisar' de 'valendo no bot'", async ({ page }) => {
  await abrirAprendizado(page);
  await expect(page.getByText("mensagens observadas", { exact: false })).toContainText("128");
  await expect(page.getByText("Para você revisar (4)")).toBeVisible();
  await expect(page.getByText("Valendo no bot (1)")).toBeVisible();
  await expect(page.getByText("Bagagem de mão sem custo")).toBeVisible();
  // funcionamento da empresa e respostas por situação também aparecem para conferir
  await expect(page.getByText("Busca em casa antes da rodoviária")).toBeVisible();
  await expect(page.getByText("Cliente pede desconto")).toBeVisible();
  await expect(page.getByText("Confirma repetindo o resumo")).toBeVisible();
  // recusadas ficam escondidas até pedir
  await expect(page.getByText("Pede o CPF")).toHaveCount(0);
  await page.getByRole("button", { name: /Ver recusadas e desativadas \(1\)/ }).click();
  await expect(page.getByText("Pede o CPF")).toBeVisible();
});

test("aprovar uma informação (fato) grava status ativa e ela passa a valer", async ({ page }) => {
  const decisoes = [];
  page.on("request", (r) => {
    if (r.url().includes("/rpc/rpc_licao_decidir")) decisoes.push(r.postDataJSON?.());
  });
  await abrirAprendizado(page);
  await page.getByRole("button", { name: "Aprovar Bagagem de mão sem custo" }).click();

  // a aprovação passa pelo banco (rpc_licao_decidir), nunca por update direto de status
  await expect.poll(() => decisoes[0]?.p_decisao).toBe("aprovar");
  expect(decisoes[0].p_licao).toBe("l-fato");
  await expect(page.getByText("Valendo no bot (2)")).toBeVisible();
  await expect(page.getByText("Para você revisar (3)")).toBeVisible();
});

test("aprovar o funcionamento da empresa (negócio) faz a lição passar a valer", async ({
  page,
}) => {
  await abrirAprendizado(page);
  await page.getByRole("button", { name: "Aprovar Busca em casa antes da rodoviária" }).click();
  await expect(page.getByText("Valendo no bot (2)")).toBeVisible();
});

test("'Está certo' confirma uma lição que já valia; recusar tira de uso", async ({ page }) => {
  await abrirAprendizado(page);
  await page.getByRole("button", { name: "Está certo: Pedem 'pra amanhã cedo'" }).click();
  await expect(page.getByText("Valendo no bot (2)")).toBeVisible();

  await page.getByRole("button", { name: "Recusar Bagagem de mão sem custo" }).click();
  await expect(page.getByText("Para você revisar (2)")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Ver recusadas e desativadas \(2\)/ }),
  ).toBeVisible();
});

test("editar o texto da lição salva e mantém ela valendo", async ({ page }) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/rest/v1/bot_learnings")) {
      gravacoes.push(r.postDataJSON?.());
    }
  });
  await abrirAprendizado(page);
  await page.getByRole("button", { name: "Editar Confirma repetindo o resumo" }).click();
  await page
    .getByLabel("O que o bot aprendeu")
    .fill("Antes de fechar, o atendente repete data, ponto, quantidade e valor.");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();

  await expect.poll(() => gravacoes[0]?.content).toContain("quantidade e valor");
  expect(gravacoes[0].status).toBe("ativa");
  await expect(page.getByText(/quantidade e valor/)).toBeVisible();
});

test("mostra o que o bot anotou dos clientes recorrentes e deixa editar e desativar", async ({
  page,
}) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/rest/v1/bot_customer_notes")) {
      gravacoes.push(r.postDataJSON?.());
    }
  });
  await abrirAprendizado(page);
  await expect(page.getByText("Dona Raimunda")).toHaveCount(0);
  await page.getByRole("button", { name: /Ver clientes recorrentes \(1\)/ }).click();
  await expect(page.getByText("Dona Raimunda")).toBeVisible();
  await expect(page.getByText(/Costuma embarcar na Rodoviária às sextas/)).toBeVisible();

  await page.getByRole("button", { name: "Editar anotação de Dona Raimunda" }).click();
  await page
    .getByLabel("Anotação sobre Dona Raimunda")
    .fill("Costuma embarcar na Rodoviária às sextas, sempre com duas pessoas e uma encomenda.");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect.poll(() => gravacoes[0]?.notes).toContain("uma encomenda");
  await expect(page.getByText(/uma encomenda/)).toBeVisible();

  await page.getByRole("button", { name: "Desativar anotação de Dona Raimunda" }).click();
  await expect.poll(() => gravacoes[1]?.status).toBe("arquivada");
  await expect(
    page.getByRole("button", { name: "Reativar anotação de Dona Raimunda" }),
  ).toBeVisible();
});

test("'Aprender agora' roda o aprendizado e resume o que foi lido", async ({ page }) => {
  await abrirAprendizado(page, {
    botAprendizadoResumo: {
      observacoes: 40,
      novas: 3,
      reforcos: 2,
      atualizadas: 1,
      clientes: 2,
      ignoradas: 0,
    },
  });
  await page.getByRole("button", { name: "Aprender agora" }).click();
  await expect(
    page.getByText(
      "Li 40 mensagem(ns). 3 lição(ões) nova(s), 2 reforçada(s), 1 atualizada(s), 2 cliente(s) anotado(s).",
    ),
  ).toBeVisible();
});

test("lição já aprovada com sugestão do bot: aceitar volta para proposta, manter descarta a sugestão", async ({
  page,
}) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/rest/v1/bot_learnings")) {
      gravacoes.push({ url: r.url(), corpo: r.postDataJSON?.() });
    }
  });
  const agora = new Date().toISOString();
  const base = { kind: "negocio", status: "ativa", needs_review: false, evidence_count: 3 };
  await abrirAprendizado(page, {
    botLearnings: [
      {
        ...base,
        id: "l-a",
        title: "Horário da van",
        content: "A van sai às 6 da manhã.",
        proposed_content: "A van agora sai às 5h30 da manhã.",
        last_seen_at: agora,
      },
      {
        ...base,
        id: "l-b",
        title: "Forma de pagamento",
        content: "Aceita Pix e dinheiro.",
        proposed_content: "Aceita Pix, dinheiro e cartão.",
        last_seen_at: agora,
      },
    ],
  });
  await expect(page.getByText("Para você revisar (2)")).toBeVisible();
  await expect(page.getByText("A van agora sai às 5h30 da manhã.")).toBeVisible();

  await page.getByRole("button", { name: "Aceitar a sugestão para Horário da van" }).click();
  await expect.poll(() => gravacoes[0]?.corpo?.content).toBe("A van agora sai às 5h30 da manhã.");
  expect(gravacoes[0].corpo.proposed_content).toBeNull();
  // o texto sugerido nunca vale direto: volta para proposta e espera teste, replay e aprovação
  expect(gravacoes[0].corpo.status).toBe("proposta");
  expect(gravacoes[0].corpo.needs_review).toBe(true);
  await expect(page.getByText("Valendo no bot (0)")).toBeVisible();

  await page.getByRole("button", { name: "Manter Forma de pagamento como está" }).click();
  await expect.poll(() => gravacoes[1]?.corpo?.proposed_content).toBeNull();
  expect(gravacoes[1].corpo.content).toBeUndefined();
  await expect(page.getByText("Para você revisar (1)")).toBeVisible();
  await expect(page.getByText("Aceita Pix e dinheiro.")).toBeVisible();
});

// Arion 2.0, fase 4 (P4): estado, teste, histórico, reversão e "Testar todas".
const LICOES_P4 = [
  {
    id: "p-1",
    kind: "linguagem_cliente",
    title: "Chamam a van de topique",
    content: "Texto atual da lição de teste.",
    status: "ativa",
    needs_review: true,
    evidence_count: 4,
    origem: "dono",
    risco: "baixo",
    teste: { aprovado: true, motivos: [], replay: "nao_feito", versao: 1 },
    last_seen_at: new Date().toISOString(),
  },
  {
    id: "p-2",
    kind: "situacao",
    title: "Pede para trocar o dia",
    content: "Explica como trocar o dia da viagem.",
    status: "ativa",
    needs_review: false,
    evidence_count: 3,
    origem: "aprendizado_ia",
    risco: "critico",
    teste: { aprovado: false, motivos: ["duplica outra lição"], replay: "nao_feito", versao: 1 },
    last_seen_at: new Date().toISOString(),
  },
];

const TRANSICOES_P4 = [
  {
    id: 11,
    entidade_id: "p-1",
    de: "proposta",
    para: "ativa",
    motivo: null,
    por: "u-1",
    em: new Date(Date.now() - 3600 * 1000).toISOString(),
    dados: {
      content_antes: "Texto antigo da lição.",
      content_depois: "Texto atual da lição de teste.",
    },
  },
  {
    id: 10,
    entidade_id: "p-1",
    de: null,
    para: "proposta",
    motivo: null,
    por: null,
    em: new Date(Date.now() - 7200 * 1000).toISOString(),
    dados: { content_antes: null, content_depois: "Texto antigo da lição." },
  },
];

test("mostra estado, origem, risco e resultado do teste com motivos; filtra nunca revisadas", async ({
  page,
}) => {
  await abrirAprendizado(page, { botLearnings: LICOES_P4, botTransicoes: TRANSICOES_P4 });
  await expect(page.getByText("Ensinada pelo dono · Risco baixo")).toBeVisible();
  await expect(page.getByText("Teste: aprovada")).toBeVisible();
  await expect(page.getByText("Teste: reprovada")).toBeVisible();
  await expect(page.getByText("duplica outra lição")).toBeVisible();
  await expect(page.getByText("Aprendida pela IA · Risco crítico")).toBeVisible();

  await page.getByRole("button", { name: "Ativas nunca revisadas (1)" }).click();
  await expect(page.getByText("Chamam a van de topique")).toBeVisible();
  await expect(page.getByText("Pede para trocar o dia")).toHaveCount(0);
});

test("marcar desatualizada grava o status e tira a lição de uso", async ({ page }) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/rest/v1/bot_learnings")) {
      gravacoes.push(r.postDataJSON?.());
    }
  });
  await abrirAprendizado(page, { botLearnings: LICOES_P4, botTransicoes: TRANSICOES_P4 });
  await page
    .getByRole("button", { name: "Marcar Pede para trocar o dia como desatualizada" })
    .click();
  await expect.poll(() => gravacoes[0]?.status).toBe("desatualizada");
  await expect(page.getByText("Valendo no bot (0)")).toBeVisible();
});

test("histórico abre e reverter pede confirmação mostrando antes e depois", async ({ page }) => {
  let chamouRpc = false;
  page.on("request", (r) => {
    if (r.url().includes("/rpc/rpc_licao_reverter")) chamouRpc = true;
  });
  await abrirAprendizado(page, { botLearnings: LICOES_P4, botTransicoes: TRANSICOES_P4 });
  await page.getByRole("button", { name: "Histórico de Chamam a van de topique" }).click();
  await expect(page.getByText(/Proposta → Em uso/)).toBeVisible();

  await page
    .getByRole("button", { name: "Reverter Chamam a van de topique para esta versão" })
    .click();
  await expect(page.getByText("Reverter para esta versão?")).toBeVisible();
  await expect(page.getByText("Texto antigo da lição.", { exact: true }).last()).toBeVisible();
  expect(chamouRpc).toBe(false);

  await page.getByRole("button", { name: "Sim, reverter" }).click();
  await expect.poll(() => chamouRpc).toBe(true);
  await expect(page.getByText("Reverter para esta versão?")).toHaveCount(0);
  await expect(page.getByText("Texto antigo da lição.").first()).toBeVisible();
});

test("'Testar todas' roda o teste gratuito e mostra o resumo", async ({ page }) => {
  await abrirAprendizado(page, {
    botTesteResumo: { testadas: 5, aprovadas: 3, reprovadas: 2, criticas: 1 },
  });
  await page
    .getByRole("button", { name: /Testar todas \(teste gratuito, offline, sem IA\)/ })
    .click();
  await expect(
    page.getByText("5 lição(ões) testada(s): 3 aprovada(s), 2 reprovada(s), 1 de risco crítico."),
  ).toBeVisible();
});
