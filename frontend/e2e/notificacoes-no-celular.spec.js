import { expect, test } from "@playwright/test";
import { abrirMenu } from "./support/navegar.js";
import { mockSupabase } from "./support/supabaseMock.js";

// Notificações no celular (issue #570): o admin escolhe em Equipe o que chega no celular de cada
// pessoa; vencimento só aparece para quem o vê no sino (admin e financeiro).

test("Equipe: admin desliga um tipo de aviso no celular do motorista", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  const pedidos = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/rpc/rpc_definir_aviso_no_celular")) {
      pedidos.push(r.postDataJSON());
    }
  });
  await page.goto("/");
  await abrirMenu(page, "Sistema");
  await page
    .getByRole("button", { name: /Equipe/ })
    .first()
    .click();
  await expect(page.getByText("Notificações no celular")).toBeVisible();
  await expect(page.getByLabel("Vencimento")).toBeChecked();

  await page.getByLabel("Pessoa").selectOption("u-motorista");
  await expect(page.getByLabel("Vencimento")).toHaveCount(0);
  await expect(page.getByLabel("Pendência urgente")).toBeChecked();
  await page.getByLabel("Cancelamento").uncheck();
  await expect.poll(() => pedidos.length).toBe(1);
  expect(pedidos[0]).toEqual({ p_user: "u-motorista", p_kind: "cancelamento", p_ativo: false });
});
