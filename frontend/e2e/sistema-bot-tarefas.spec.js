import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Sistema → Bot → "Tarefas do Arion" (fase 5): lista, filtro, resolver com confirmação e estado vazio.

const agora = Date.now();
const iso = (horas) => new Date(agora + horas * 3600 * 1000).toISOString();
const TAREFAS = [
  {
    id: "t-1",
    tipo: "reconciliar_operacao",
    estado: "aguardando_humano",
    prioridade: 1,
    tentativas: 3,
    max_tentativas: 3,
    prazo: iso(-2),
    erro: "operação sem resposta do WhatsApp",
    criado_em: iso(-6),
  },
  {
    id: "t-2",
    tipo: "revisor_rodada",
    estado: "falhou",
    prioridade: 2,
    tentativas: 1,
    max_tentativas: 3,
    proxima_em: iso(0.5),
    erro: "tempo esgotado",
    criado_em: iso(-3),
  },
  {
    id: "t-3",
    tipo: "rotina_sem_rodar",
    estado: "concluida",
    prioridade: 3,
    tentativas: 1,
    max_tentativas: 3,
    criado_em: iso(-8),
  },
];

async function abrir(page, opts = {}) {
  // hora: null = relógio real; os dados acima são relativos a Date.now()
  await mockSupabase(page, { role: "admin", botTarefas: TAREFAS, hora: null, ...opts });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  if ((await page.getByRole("button", { name: /^Sistema$/ }).count()) === 0) {
    await page.getByRole("button", { name: "Mais" }).click();
  }
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  await page.getByRole("button", { name: "Bot", exact: true }).click();
  await expect(page.getByText("Tarefas do Arion", { exact: true })).toBeVisible();
}

test("lista carrega, destaca quem precisa de você e filtra", async ({ page }) => {
  await abrir(page);
  await expect(page.getByTestId("tarefas-precisam-de-voce")).toHaveText("1 tarefa precisa de você");
  // filtro padrão: só as que precisam de uma pessoa
  await expect(page.getByTestId("tarefa-do-arion")).toHaveCount(1);
  await expect(page.getByText("Operação parada")).toBeVisible();
  await expect(page.getByText("operação sem resposta do WhatsApp")).toBeVisible();
  await page.getByRole("button", { name: /^Em tentativa \(1\)/ }).click();
  await expect(page.getByText("Rodada com falha")).toBeVisible();
  await expect(page.getByText(/próxima tentativa em/)).toBeVisible();
  await page.getByRole("button", { name: /^Todas \(3\)/ }).click();
  await expect(page.getByTestId("tarefa-do-arion")).toHaveCount(3);
});

test("resolver pede confirmação, chama a RPC com a nota e a tarefa some", async ({ page }) => {
  const chamadas = [];
  await abrir(page, { onResolverTarefa: (b) => chamadas.push(b) });
  await page.getByRole("button", { name: "Resolver", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(chamadas).toHaveLength(0);
  await page.getByLabel("Nota (opcional)").fill("conferido");
  await page.getByRole("button", { name: "Marcar como resolvida" }).click();
  await expect
    .poll(() => chamadas[0])
    .toEqual({
      p_id: "t-1",
      p_estado: "concluida",
      p_nota: "conferido",
    });
  await expect(page.getByText("Nenhuma tarefa precisa de você.")).toBeVisible();
  await expect(page.getByTestId("tarefas-precisam-de-voce")).toHaveCount(0);
});

test("cancelar também pede confirmação e 'Voltar' não chama a RPC", async ({ page }) => {
  const chamadas = [];
  await abrir(page, { onResolverTarefa: (b) => chamadas.push(b) });
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: "Voltar" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(chamadas).toHaveLength(0);
  await expect(page.getByTestId("tarefa-do-arion")).toHaveCount(1);
});

test("estado vazio amigável", async ({ page }) => {
  await abrir(page, { botTarefas: [] });
  await expect(page.getByText("Nenhuma tarefa precisa de você.")).toBeVisible();
});
