import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Sistema → Arion → Exceções de preço (issue #841, §3.2): o admin vê valor oficial, valor pedido, justificativa e quem pediu,
// e aprova ou recusa. Vazio, erro, aprovar e recusar.

test.skip(({ isMobile }) => isMobile, "o tamanho de tela é fixado no próprio teste");

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const PENDENTE = (id, extra = {}) => ({
  id,
  estado: "pendente",
  valor_oficial: 120,
  valor_solicitado: 90,
  justificativa: "cliente de toda semana",
  pediu: "Ana Atendente",
  decidiu: null,
  criada_em: new Date(Date.now() - 600000).toISOString(),
  decidida_em: null,
  ...extra,
});
const PAINEL_VAZIO = { success: true, dias: 7, operacoes: {}, mensagens: {}, pedidos: {} };
const json = (route, corpo, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });

async function preparar(page, { lista, falhaNaLista = false, aoDecidir } = {}) {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSupabase(page, { role: "admin", arionPainel: PAINEL_VAZIO });
  const decisoes = [];
  let atual = lista ?? { pendentes: [], decididas: [] };
  await page.route("**/functions/v1/assistente", (route) => {
    const corpo = route.request().postDataJSON?.() ?? {};
    if (corpo.modo === "excecoes") {
      return falhaNaLista
        ? json(
            route,
            { success: false, message: "Não consegui ler as exceções de preço agora." },
            500,
          )
        : json(route, { success: true, ...atual });
    }
    if (corpo.modo === "decidir_excecao") {
      decisoes.push(corpo);
      const resp = aoDecidir?.(corpo, (nova) => {
        atual = nova;
      }) ?? { success: true, codigo: "APROVADA", estado: "aprovada", replay: false };
      return json(route, resp);
    }
    if (corpo.modo === "painel") {
      return json(route, {
        success: true,
        dias: 7,
        metricas: { erro: "x" },
        pendentes: { erro: "x" },
        sugestoes: [],
      });
    }
    return json(route, { success: true });
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  if ((await page.getByRole("button", { name: /^Sistema$/ }).count()) === 0) {
    await page.getByRole("button", { name: "Mais" }).click();
  }
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  await page.locator("button[aria-pressed]", { hasText: /^Arion$/ }).click();
  return decisoes;
}

test("vazio: diz que não há exceção esperando decisão", async ({ page }) => {
  await preparar(page);
  const c = page.getByTestId("arion-excecoes");
  await expect(c).toContainText("Nenhuma exceção de preço esperando decisão.");
  await expect(c.getByRole("button", { name: "Aprovar" })).toHaveCount(0);
});

test("erro na leitura: aviso com tentar de novo, sem lista", async ({ page }) => {
  await preparar(page, { falhaNaLista: true });
  const c = page.getByTestId("arion-excecoes");
  await expect(c.getByRole("button", { name: /Tentar de novo/ })).toBeVisible();
  await expect(c.getByTestId("excecao-pendente")).toHaveCount(0);
});

test("mostra valor oficial, pedido, motivo e quem pediu; aprovar manda a decisão e a lista se atualiza", async ({
  page,
}) => {
  const decisoes = await preparar(page, {
    lista: { pendentes: [PENDENTE(ID1), PENDENTE(ID2, { valor_oficial: null })], decididas: [] },
    aoDecidir: (_corpo, trocar) => {
      trocar({
        pendentes: [PENDENTE(ID2, { valor_oficial: null })],
        decididas: [PENDENTE(ID1, { estado: "aprovada", decidiu: "Admin Dono" })],
      });
      return { success: true, codigo: "APROVADA", estado: "aprovada", replay: false };
    },
  });
  const itens = page.getByTestId("excecao-pendente");
  await expect(itens).toHaveCount(2);
  await expect(itens.first()).toContainText("Valor oficial: R$");
  await expect(itens.first()).toContainText("120,00");
  await expect(itens.first()).toContainText("90,00");
  await expect(itens.first()).toContainText("cliente de toda semana");
  await expect(itens.first()).toContainText("Pediu: Ana Atendente");
  await expect(itens.nth(1)).toContainText("Valor oficial: sem preço na tabela");
  await itens.first().getByRole("button", { name: "Aprovar" }).click();
  await expect(page.getByTestId("excecao-pendente")).toHaveCount(1);
  const feita = page.getByTestId("excecao-decidida");
  await expect(feita).toContainText("Aprovada");
  await expect(feita).toContainText("Aprovou: Admin Dono");
  expect(decisoes).toEqual([{ modo: "decidir_excecao", excecao_id: ID1, aprovar: true }]);
});

test("recusar manda aprovar=false; recusa do servidor aparece como aviso", async ({ page }) => {
  const decisoes = await preparar(page, {
    lista: { pendentes: [PENDENTE(ID1)], decididas: [] },
    aoDecidir: () => ({
      success: false,
      codigo: "PROPOSTA_ENCERRADA",
      message: "A proposta não está mais aguardando.",
    }),
  });
  await page.getByTestId("excecao-pendente").getByRole("button", { name: "Recusar" }).click();
  await expect(page.getByTestId("arion-excecoes")).toContainText(
    "A proposta não está mais aguardando.",
  );
  expect(decisoes).toEqual([{ modo: "decidir_excecao", excecao_id: ID1, aprovar: false }]);
});
