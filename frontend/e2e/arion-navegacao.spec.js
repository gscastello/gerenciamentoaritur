import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Tela ARION (issue #841, passo 2.2): item no fim do "Mais", liberado pela chave arion_tela.

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const BARRA = ["Início", "Agenda", "Rota", "Atendimento"];
const liberar = (papeis) => [{ key: "arion_tela", value: { papeis } }];

async function abrirMais(page) {
  await page.getByRole("button", { name: "Mais", exact: true }).click();
  return page.getByTestId("folha-mais").getByRole("navigation", { name: "Mais telas" });
}

test("sem a chave: admin vê o Arion no Mais; atendente não", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await page.goto("/");
  const telas = await abrirMais(page);
  await expect(telas.getByRole("button", { name: "Arion" })).toContainText(
    "Converse, confirme e acompanhe",
  );
  await telas.getByRole("button", { name: "Arion" }).click();
  await expect(page.locator(".arion-tela")).toBeVisible();
  await expect(page.getByTestId("botao-assistente")).toHaveCount(0);
});

test("sem a chave: atendente não vê o Arion", async ({ page }) => {
  await mockSupabase(page, { role: "atendente" });
  await page.goto("/");
  const telas = await abrirMais(page);
  await expect(telas.getByRole("button", { name: "Arion" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Arion" })).toHaveCount(0);
});

test("com papeis [admin, atendente]: atendente vê o Arion", async ({ page }) => {
  await mockSupabase(page, { role: "atendente", settings: liberar(["admin", "atendente"]) });
  await page.goto("/");
  const telas = await abrirMais(page);
  await expect(telas.getByRole("button", { name: "Arion" })).toBeVisible();
});

// a barra de baixo (as 5 primeiras telas) é a mesma com e sem a chave, e nunca traz o Arion
for (const role of ["admin", "atendente"]) {
  test(`a barra de baixo do ${role} não muda`, async ({ page }) => {
    const barra = async (settings) => {
      await mockSupabase(page, { role, settings });
      await page.goto("/");
      const itens = page.getByRole("navigation", { name: "Menu" }).getByRole("button");
      await expect(itens.first()).toBeVisible();
      return itens.allInnerTexts();
    };
    const antes = await barra(undefined);
    const depois = await barra(liberar(["admin", "atendente", "financeiro"]));
    expect(depois).toEqual(antes);
    expect(depois).not.toContain("Arion");
  });
}
