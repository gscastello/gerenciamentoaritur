import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Arion, fase 4 (#841, passo 4.6): categoria, risco, teste, replay e conflito de cada lição, e a
// aprovação pelo banco (rpc_licao_decidir): crítica sem replay não ativa.

const agora = new Date().toISOString();
const base = { needs_review: true, evidence_count: 2, last_seen_at: agora, origem: "equipe" };
const REPLAY_OK = { veredito: "aprovado", em: agora, codigo: "c".repeat(64) };

const LICOES = [
  {
    ...base,
    id: "c-sem",
    kind: "situacao",
    title: "Cliente pede desconto",
    content: "Explica que o valor é o da tabela.",
    status: "proposta",
    risco: "critico",
    teste: { aprovado: true, exige_dono: true, motivos: ["fala de desconto"], replay: "nao_feito" },
  },
  {
    ...base,
    id: "c-ok",
    kind: "operacao",
    title: "Parada no posto",
    content: "A van para dez minutos no posto.",
    status: "proposta",
    risco: "critico",
    teste: { aprovado: true, motivos: [], replay: REPLAY_OK },
  },
  {
    ...base,
    id: "c-erro",
    kind: "fato",
    title: "Bagagem extra",
    content: "Bagagem extra é aceita.",
    status: "proposta",
    risco: "critico",
    teste: {
      aprovado: false,
      motivos: ["duplica outra lição"],
      replay: { veredito: "erro_novo", em: agora, codigo: "d".repeat(64) },
    },
  },
  {
    ...base,
    id: "b-estilo",
    kind: "estilo_atendente",
    title: "Cumprimenta com bom dia",
    content: "Começa com bom dia ou boa tarde.",
    status: "proposta",
    risco: "baixo",
    teste: { aprovado: true, motivos: [], replay: "nao_feito" },
  },
  {
    ...base,
    id: "c-conf",
    kind: "negocio",
    title: "Horário da van",
    content: "A van sai às 6 da manhã.",
    proposed_content: "A van agora sai às 5h30 da manhã.",
    status: "ativa",
    needs_review: false,
    risco: "critico",
    teste: { aprovado: true, motivos: [], replay: REPLAY_OK },
  },
];

async function abrir(page, role = "admin") {
  await mockSupabase(page, { role, botLearnings: LICOES });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  const sistema = page.getByRole("button", { name: /^Sistema$/ });
  if ((await sistema.count()) === 0) await page.getByRole("button", { name: "Mais" }).click();
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  await page.getByRole("button", { name: "Bot", exact: true }).click();
  await expect(page.getByText("Aprendizado do bot")).toBeVisible();
}

test("mostra categoria, risco em palavras, teste, replay e o que falta", async ({ page }) => {
  await abrir(page);
  const sem = page.locator("div.rounded-lg", { hasText: "Cliente pede desconto" }).last();
  await expect(sem.getByText("Regra operacional", { exact: true })).toBeVisible();
  await expect(sem.getByText("Ensinada pela equipe · Risco crítico")).toBeVisible();
  await expect(sem.getByText(/só vale com sua aprovação, teste e replay/)).toBeVisible();
  await expect(sem.getByText(/Teste: exige o dono/)).toBeVisible();
  await expect(sem.getByText("Replay não feito")).toBeVisible();
  await expect(sem.getByText(/Ainda não dá para aprovar: falta o replay\./)).toBeVisible();

  const erro = page.locator("div.rounded-lg", { hasText: "Bagagem extra" }).last();
  await expect(erro.getByText("Teste: reprovada")).toBeVisible();
  await expect(erro.getByText("duplica outra lição")).toBeVisible();
  await expect(erro.getByText("Replay reprovado: erro novo")).toBeVisible();
  await expect(erro.getByText(/relatório dddddddd/)).toBeVisible();
});

test("crítica sem replay não ativa: Aprovar fica desabilitado e o banco nunca é chamado", async ({
  page,
}) => {
  const chamadas = [];
  page.on("request", (r) => {
    if (r.url().includes("/rpc/rpc_licao_decidir")) chamadas.push(r.postDataJSON?.());
  });
  await abrir(page);
  await expect(page.getByRole("button", { name: "Aprovar Cliente pede desconto" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Aprovar Bagagem extra" })).toBeDisabled();
  await page.getByRole("button", { name: "Aprovar Cliente pede desconto" }).click({ force: true });
  expect(chamadas).toHaveLength(0);
  await expect(page.getByText("Valendo no bot (0)")).toBeVisible();
});

test("crítica com teste e replay aprovados: Aprovar passa pelo banco e a lição entra em uso", async ({
  page,
}) => {
  const chamadas = [];
  page.on("request", (r) => {
    if (r.url().includes("/rpc/rpc_licao_decidir")) chamadas.push(r.postDataJSON?.());
  });
  await abrir(page);
  const botao = page.getByRole("button", { name: "Aprovar Parada no posto" });
  await expect(botao).toBeEnabled();
  expect(await botao.boundingBox().then((b) => b.height)).toBeGreaterThanOrEqual(44);
  await botao.click();
  await expect.poll(() => chamadas[0]?.p_decisao).toBe("aprovar");
  await expect(page.getByText("Valendo no bot (1)")).toBeVisible();
  await expect(page.getByText("Para você revisar (4)")).toBeVisible();
});

test("erro do banco aparece traduzido, nunca como aprovada", async ({ page }) => {
  await abrir(page);
  await page.route("**/rest/v1/rpc/rpc_licao_decidir", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        codigo: "LICAO_SEM_REPLAY",
        message: "Lição crítica precisa do replay no simulador antes de valer.",
      }),
    }),
  );
  await page.getByRole("button", { name: "Aprovar Parada no posto" }).click();
  await expect(page.getByText("Falta o replay no simulador desta lição.")).toBeVisible();
  await expect(page.getByText("Valendo no bot (0)")).toBeVisible();
});

test("conflito mostra texto atual e sugerido; aceitar volta para proposta, nunca sobrescreve", async ({
  page,
}) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().includes("/rest/v1/bot_learnings")) {
      gravacoes.push(r.postDataJSON?.());
    }
  });
  await abrir(page);
  const caixa = page.locator("div.rounded-md", { hasText: "Conflito: há uma sugestão" });
  await expect(caixa.getByText("Texto atual")).toBeVisible();
  await expect(caixa.getByText("A van sai às 6 da manhã.")).toBeVisible();
  await expect(caixa.getByText("Texto sugerido")).toBeVisible();
  await expect(caixa.getByText("A van agora sai às 5h30 da manhã.")).toBeVisible();
  await page.getByRole("button", { name: "Aceitar a sugestão para Horário da van" }).click();
  await expect.poll(() => gravacoes[0]?.status).toBe("proposta");
  expect(gravacoes[0].content).toBe("A van agora sai às 5h30 da manhã.");
  expect(gravacoes[0].needs_review).toBe(true);
  await expect(page.getByText("Conflito: há uma sugestão")).toHaveCount(0);
});

test("filtra por categoria", async ({ page }) => {
  await abrir(page);
  await page.getByRole("button", { name: "Preferência de atendimento", exact: true }).click();
  await expect(page.getByText("Cumprimenta com bom dia")).toBeVisible();
  await expect(page.getByText("Cliente pede desconto")).toHaveCount(0);
  await page.getByRole("button", { name: "Fato", exact: true }).click();
  await expect(page.getByText("Bagagem extra", { exact: true })).toBeVisible();
  await expect(page.getByText("Cumprimenta com bom dia")).toHaveCount(0);
});

test("financeiro não chega às lições: o Sistema nem é oferecido e nada grava", async ({ page }) => {
  const gravacoes = [];
  page.on("request", (r) => {
    if (r.url().includes("bot_learnings") && r.method() !== "GET") gravacoes.push(r.url());
    if (r.url().includes("/rpc/rpc_licao_decidir")) gravacoes.push(r.url());
  });
  await mockSupabase(page, { role: "financeiro", botLearnings: LICOES });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Agenda/ }).first()).toBeVisible();
  const mais = page.getByRole("button", { name: "Mais" });
  if ((await mais.count()) > 0) await mais.click();
  await expect(page.getByRole("button", { name: /^Sistema$/ })).toHaveCount(0);
  await expect(page.getByText("Aprendizado do bot")).toHaveCount(0);
  expect(gravacoes).toEqual([]);
});
