import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Tela ARION (issue #841, passo 4.10): folha "Memória do Arion". Só leitura: Corrigir, Esquecer e
// Lembrar algo preenchem a entrada e NUNCA chamam escrita (a gravação é proposta confirmada no cartão).

test.skip(({ isMobile }) => isMobile, "o tamanho de tela é fixado no próprio teste");

const FUTURO = new Date(Date.now() + 5 * 864e5).toISOString();
const MEMORIAS = [
  {
    id: "m1",
    conteudo: "A van para dez minutos no posto da entrada",
    categoria: "procedimento",
    origem: "conversa",
    escopo: "global",
    estado: "ativa",
    risco: "baixo",
    relevancia: 4,
    expira_em: null,
    atualizado_em: "2026-12-20T10:00:00Z",
  },
  {
    id: "m2",
    conteudo: "Dona Maria prefere ser chamada de Marica",
    categoria: "apelido",
    origem: "tela",
    escopo: "pessoal",
    estado: "revisao",
    risco: "baixo",
    relevancia: 2,
    expira_em: FUTURO,
    atualizado_em: "2026-12-21T10:00:00Z",
  },
];

const json = (route, corpo, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });

async function preparar(page, { role = "admin", memorias = MEMORIAS, falhar = 0 } = {}) {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSupabase(page, { role, settings: [{ key: "arion_tela", value: { papeis: [role] } }] });
  const escritas = [];
  let falhas = falhar;
  await page.route("**/rest/v1/arion_memoria**", (route) => {
    const metodo = route.request().method();
    if (metodo !== "GET") {
      escritas.push(metodo);
      return json(route, {});
    }
    if (falhas > 0) {
      falhas -= 1;
      return json(route, { message: "falhou" }, 400);
    }
    return json(route, memorias);
  });
  await page.route("**/rest/v1/assistente_propostas**", (route) => json(route, []));
  await page.route("**/functions/v1/assistente", (route) => {
    escritas.push("assistente");
    return json(route, { success: true });
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  let botao = page.getByRole("button", { name: /^Arion/ }).filter({ visible: true });
  if ((await botao.count()) === 0) {
    await page.getByRole("button", { name: "Mais", exact: true }).click();
    botao = page.getByRole("button", { name: /^Arion/ }).filter({ visible: true });
  }
  await botao.first().click();
  await expect(page.locator(".arion-tela.ar-tela")).toBeVisible();
  escritas.length = 0;
  return escritas;
}

const folha = (page) => page.getByTestId("arion-memoria");
const abrir = (page) => page.getByRole("button", { name: "Memória", exact: true }).click();

test("lista as memórias em palavras, com validade e relevância", async ({ page }) => {
  await preparar(page);
  await abrir(page);
  const f = folha(page);
  await expect(f.getByText("A van para dez minutos no posto da entrada")).toBeVisible();
  await expect(f.getByText("Procedimento · Ativa · Da equipe")).toBeVisible();
  await expect(f.getByText("Conversa · Sem validade · Relevância alta")).toBeVisible();
  await expect(f.getByText("Apelido · Em revisão · Só minha")).toBeVisible();
  await expect(f.getByText(/Tela · Expira em \d+ dias · Relevância baixa/)).toBeVisible();
});

test("filtra por categoria e por estado", async ({ page }) => {
  await preparar(page);
  await abrir(page);
  const f = folha(page);
  await f.getByLabel("Categoria").selectOption("apelido");
  await expect(f.getByText("Marica")).toBeVisible();
  await expect(f.getByText("posto da entrada")).toHaveCount(0);
  await f.getByLabel("Estado").selectOption("ativa");
  await expect(f.getByText("Nenhuma memória com esse filtro")).toBeVisible();
});

test("Corrigir e Esquecer preenchem a entrada e não gravam nada", async ({ page }) => {
  const escritas = await preparar(page);
  await abrir(page);
  await folha(page).getByRole("button", { name: "Corrigir" }).first().click();
  await expect(folha(page)).toHaveCount(0);
  await expect(page.getByLabel("Pedido para o Arion")).toHaveValue(
    'Corrija a memória "Dona Maria prefere ser chamada de Marica": ',
  );
  await abrir(page);
  await folha(page).getByRole("button", { name: "Esquecer" }).last().click();
  await expect(page.getByLabel("Pedido para o Arion")).toHaveValue(
    'Esqueça a memória "A van para dez minutos no posto da entrada"',
  );
  await abrir(page);
  await folha(page).getByRole("button", { name: "Lembrar algo" }).click();
  await expect(page.getByLabel("Pedido para o Arion")).toHaveValue("Lembre que: ");
  expect(escritas).toEqual([]);
});

test("financeiro só lê: sem Corrigir, Esquecer nem Lembrar", async ({ page }) => {
  await preparar(page, { role: "financeiro" });
  await abrir(page);
  const f = folha(page);
  await expect(f.getByText("Marica")).toBeVisible();
  for (const nome of ["Corrigir", "Esquecer", "Lembrar algo"])
    await expect(f.getByRole("button", { name: nome })).toHaveCount(0);
});

test("estado vazio e erro com Tentar de novo", async ({ page }) => {
  await preparar(page, { memorias: [] });
  await abrir(page);
  await expect(folha(page).getByText("Nada guardado ainda")).toBeVisible();
});

test("erro de leitura mostra Tentar de novo e recarrega", async ({ page }) => {
  await preparar(page, { falhar: 1 });
  await abrir(page);
  await expect(folha(page).getByRole("alert")).toContainText("Não consegui carregar a memória");
  await folha(page).getByRole("button", { name: "Tentar de novo" }).click();
  await expect(folha(page).getByText("Marica")).toBeVisible();
});

test("sem rolagem lateral em 320 px", async ({ page }) => {
  await preparar(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await abrir(page);
  await expect(folha(page).getByText("Marica")).toBeVisible();
  const largura = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(largura).toBeLessThanOrEqual(320);
});
