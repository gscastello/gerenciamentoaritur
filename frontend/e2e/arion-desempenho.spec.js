import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Sistema → Arion → Desempenho (issue #841, passo 5.5): Arion e Assistente separados, "sem dados" e "não medido"
// com motivo (nunca 0), pendentes e sugestões que só PREPARAM (abrem o Arion com o pedido na entrada, sem gravar).

test.skip(({ isMobile }) => isMobile, "o tamanho de tela é fixado no próprio teste");

const med = (valor, amostra, extra = {}) => ({ valor, amostra, ...extra });
const VAZIA = { valor: null, amostra: 0 };

const METRICAS = {
  success: true,
  dias: 7,
  arion: {
    motor: "arion",
    mensagens_recebidas: med(120, 120),
    operacoes: { iniciadas: med(10, 10), concluidas: med(8, 10), falhas: med(1, 10) },
    taxa_de_sucesso_pct: med(88.9, 9),
    transferencias_para_humano: med(3, 3),
    tempo_de_processamento_s: { p50: med(1.2, 50), p90: med(4, 50) },
    custo_usd: med(1.5, 40),
    custo_por_operacao_usd: med(0.05, 6),
    recuperacao_de_falhas_pct: VAZIA,
  },
  assistente: {
    motor: "assistente",
    mensagens_recebidas: VAZIA,
    operacoes: { iniciadas: VAZIA, concluidas: VAZIA, falhas: VAZIA },
    propostas: { aguardando: med(2, 5) },
    taxa_de_sucesso_pct: VAZIA,
    transferencias_para_humano: {
      ...VAZIA,
      motivo: "o Assistente não transfere: quem usa já é da equipe",
    },
    tempo_de_processamento_s: { ...VAZIA, motivo: "o banco não guarda o tempo do Assistente" },
    custo_usd: med(0.2, 5),
    custo_por_operacao_usd: VAZIA,
    recuperacao_de_falhas_pct: { ...VAZIA, motivo: "o Assistente não tem rotina de recuperação" },
  },
};
const PENDENTES = {
  success: true,
  contagens: {
    arion: { em_execucao_parada_mais_de_10_min: med(1, 4), interrompidas_na_janela: VAZIA },
    assistente: {
      em_execucao_parada_mais_de_10_min: VAZIA,
      interrompidas_na_janela: VAZIA,
      propostas_que_falharam_em_24h: VAZIA,
    },
    tarefas_aguardando_humano: med(2, 2),
    tarefas_que_falharam: VAZIA,
  },
  itens: [
    {
      tipo: "operacao",
      motor: "arion",
      estado: "em_execucao",
      desde: new Date(Date.now() - 3600000).toISOString(),
      id: "op-77",
      proximo_passo: "conferir_reserva_e_reconciliar",
    },
  ],
};
const SUGESTOES = [
  {
    tipo: "ensinar_lugar",
    titulo: "Ensinar lugares ao Arion",
    motivo: "4 correções de leitura de endereço no período.",
    frase: "Mostre os endereços mais corrigidos e prepare uma proposta para ensinar o lugar certo.",
    executa: false,
  },
];
const PAINEL_VAZIO = { success: true, dias: 7, operacoes: {}, mensagens: {}, pedidos: {} };

const json = (route, corpo, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });

async function preparar(page, { role = "admin", resposta } = {}) {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSupabase(page, { role, arionPainel: PAINEL_VAZIO });
  const pedidos = [];
  await page.route("**/functions/v1/assistente", (route) => {
    const corpo = route.request().postDataJSON?.() ?? {};
    pedidos.push(corpo.modo ?? "conversar");
    if (corpo.modo === "painel") {
      return json(
        route,
        resposta ?? {
          success: true,
          dias: 7,
          metricas: { dados: METRICAS },
          pendentes: { dados: PENDENTES },
          sugestoes: SUGESTOES,
        },
      );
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
  return pedidos;
}

test("Arion e Assistente separados, com 'sem dados' e 'não medido' com motivo (nunca 0)", async ({
  page,
}) => {
  await preparar(page);
  const arion = page.getByTestId("arion-motor-arion");
  const assist = page.getByTestId("arion-motor-assistente");
  await expect(arion).toContainText("Mensagens recebidas");
  await expect(arion).toContainText("120");
  await expect(arion).toContainText("88,9");
  await expect(arion).toContainText("US$ 1,50");
  await expect(arion).toContainText("Recuperação de falhas");
  await expect(arion.locator('[data-semdado="sim"]').first()).toContainText("sem dados");
  await expect(assist).toContainText("US$ 0,20");
  await expect(assist).not.toContainText("US$ 1,50");
  await expect(assist).toContainText("não medido: o banco não guarda o tempo do Assistente");
  await expect(assist).toContainText("não medido: o Assistente não tem rotina de recuperação");
  await expect(assist.locator('[data-semdado="sim"]').first()).toBeVisible();
  // amostra vazia nunca vira zero
  await expect(assist.getByText(/^0(\s|$)/)).toHaveCount(0);
  await expect(page.getByTestId("arion-desempenho")).not.toContainText("sem dados 0");
});

test("pendentes: contagens, 'sem dados' no lugar do zero e próximo passo do item", async ({
  page,
}) => {
  await preparar(page);
  const p = page.getByTestId("arion-pendentes");
  await expect(p).toContainText("Propostas aguardando decisão");
  await expect(p).toContainText("2 (amostra 5)");
  await expect(p).toContainText("Tarefas que falharam");
  await expect(p.getByTestId("arion-pendente")).toHaveCount(1);
  await expect(p.getByTestId("arion-pendente")).toContainText("Operação em execução travada");
  await expect(p.getByTestId("arion-pendente")).toContainText(
    "Próximo passo: Conferir a reserva e reconciliar a operação",
  );
});

test("sugestão e recuperação abrem o Arion com o pedido preenchido e não gravam", async ({
  page,
}) => {
  const pedidos = await preparar(page);
  await page
    .getByTestId("arion-sugestao")
    .getByRole("button", { name: "Preparar com o Arion" })
    .click();
  const campo = page.getByLabel("Pedido para o assistente");
  await expect(campo).toHaveValue(/prepare uma proposta para ensinar o lugar certo/);
  await page
    .getByRole("button", { name: /Fechar/ })
    .first()
    .click();
  await page
    .getByTestId("arion-pendente")
    .getByRole("button", { name: "Preparar a recuperação" })
    .click();
  await expect(page.getByLabel("Pedido para o assistente")).toHaveValue(
    /operação op-77 \(Arion\).*Não execute nada sozinho/,
  );
  // só o painel e as exceções foram lidos: nada foi enviado nem decidido
  expect(pedidos.filter((m) => m !== "painel" && m !== "excecoes")).toEqual([]);
});

test("sem amostra suficiente: nenhuma sugestão; fonte fora do ar só avisa naquele bloco", async ({
  page,
}) => {
  await preparar(page, {
    resposta: {
      success: true,
      dias: 7,
      metricas: { erro: "indisponível" },
      pendentes: { dados: { success: true, contagens: {}, itens: [] } },
      sugestoes: [],
    },
  });
  await expect(page.getByTestId("arion-desempenho")).toContainText(
    "Não foi possível ler este dado",
  );
  await expect(page.getByTestId("arion-sugestoes")).toContainText("Nenhuma sugestão agora");
  await expect(page.getByTestId("arion-pendentes")).toContainText(
    "Nenhuma operação, tarefa ou proposta parada",
  );
  await expect(page.getByTestId("arion-sugestao")).toHaveCount(0);
});

test("celular de 320 px sem rolar de lado", async ({ page }) => {
  await preparar(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(page.getByTestId("arion-motor-arion")).toBeVisible();
  const largura = await page.evaluate(() => ({
    corpo: document.documentElement.scrollWidth,
    janela: window.innerWidth,
  }));
  expect(largura.corpo).toBeLessThanOrEqual(largura.janela);
});

test("atendente e financeiro não chegam ao desempenho nem chamam o painel", async ({ page }) => {
  for (const role of ["atendente", "financeiro"]) {
    const modos = [];
    await mockSupabase(page, { role, arionPainel: PAINEL_VAZIO });
    await page.route("**/functions/v1/assistente", (route) => {
      modos.push(route.request().postDataJSON?.()?.modo);
      return json(route, { success: true });
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Mais", exact: true }).click();
    await page.waitForTimeout(500); // o menu anima; no admin o Sistema aparece aqui (testes acima)
    // a aba Sistema é do admin: sem ela não há como abrir o cartão
    await expect(page.getByRole("button", { name: /^Sistema$/ })).toHaveCount(0);
    await expect(page.getByTestId("arion-desempenho")).toHaveCount(0);
    expect(modos).not.toContain("painel");
  }
});
