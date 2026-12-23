import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Arion, fase 4 (#841, plano 4.4): o dono cola o relatório do replay na tela de lições e o servidor o grava
// (modo registrar_replay da Edge Function assistente). Sucesso, JSON inválido, veredito que não libera,
// erro do servidor e quem não é admin.

const agora = new Date().toISOString();
const ID = "11111111-2222-4333-8444-555555555555";
const RELATORIO = {
  veredito: "aprovado",
  base_sha: "abc1234",
  rodada: "replay-aaaaaaaaaaaa",
  casos: 12,
  erros_base: 2,
  erros_nova: 1,
  rep: 5,
  em: agora,
  codigo: "a".repeat(64),
};
const licoes = () => [
  {
    id: ID,
    kind: "situacao",
    title: "Cliente pede desconto",
    content: "Explica que o valor é o da tabela.",
    status: "proposta",
    risco: "critico",
    needs_review: true,
    evidence_count: 2,
    last_seen_at: agora,
    origem: "equipe",
    teste: { aprovado: true, motivos: [], replay: "nao_feito" },
  },
  {
    id: "b-estilo",
    kind: "estilo_atendente",
    title: "Cumprimenta com bom dia",
    content: "Começa com bom dia ou boa tarde.",
    status: "proposta",
    risco: "baixo",
    needs_review: true,
    evidence_count: 2,
    last_seen_at: agora,
    origem: "equipe",
    teste: { aprovado: true, motivos: [], replay: "nao_feito" },
  },
];
const json = (route, corpo, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });

async function abrir(page, { role = "admin", resposta } = {}) {
  const lista = licoes();
  const pedidos = [];
  await mockSupabase(page, { role, botLearnings: lista });
  // o mock copia a lista: a releitura depois do envio devolve a nossa, já com o replay gravado
  await page.route("**/rest/v1/bot_learnings*", (route) =>
    route.request().method() === "GET" ? json(route, lista) : route.fallback(),
  );
  await page.route("**/functions/v1/assistente", (route) => {
    const corpo = route.request().postDataJSON?.() ?? {};
    if (corpo.modo !== "registrar_replay") return json(route, { success: true });
    pedidos.push(corpo);
    return resposta(route, corpo, lista);
  });
  await page.goto("/");
  if (role !== "admin") {
    await expect(page.getByRole("button", { name: /^Agenda/ }).first()).toBeVisible();
    return pedidos;
  }
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  const sistema = page.getByRole("button", { name: /^Sistema$/ });
  if ((await sistema.count()) === 0) await page.getByRole("button", { name: "Mais" }).click();
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  await page.getByRole("button", { name: "Bot", exact: true }).click();
  await expect(page.getByText("Aprendizado do bot")).toBeVisible();
  return pedidos;
}

const abrirCampo = async (page) => {
  await page
    .getByRole("button", { name: "Colar relatório do replay de Cliente pede desconto" })
    .click();
  return page.getByRole("textbox", { name: /Relatório do replay/ });
};
const enviar = (page) =>
  page.getByRole("button", { name: "Enviar relatório do replay de Cliente pede desconto" }).click();

test("sucesso: envia o relatório, mostra o veredito do banco e a lista é relida", async ({
  page,
}) => {
  const pedidos = await abrir(page, {
    resposta: (route, corpo, lista) => {
      lista[0].teste = { ...lista[0].teste, replay: { ...corpo.relatorio, hash: "x" } };
      return json(route, {
        success: true,
        veredito: "aprovado",
        liberado: true,
        motivo_texto: null,
        message: "Replay aprovado e gravado.",
      });
    },
  });
  const campo = await abrirCampo(page);
  expect((await campo.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await campo.fill(JSON.stringify(RELATORIO));
  await enviar(page);
  await expect(page.getByText("Replay aprovado e gravado.")).toBeVisible();
  expect(pedidos).toHaveLength(1);
  expect(pedidos[0]).toEqual({ modo: "registrar_replay", licao_id: ID, relatorio: RELATORIO });
  await expect(page.getByText(/Replay aprovado em/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: /Relatório do replay/ })).toHaveCount(0);
});

test("JSON inválido: avisa na tela e nada vai ao servidor", async ({ page }) => {
  const pedidos = await abrir(page, { resposta: (route) => json(route, { success: true }) });
  const campo = await abrirCampo(page);
  await campo.fill("{veredito: aprovado");
  await enviar(page);
  await expect(page.getByText(/não é um JSON válido/)).toBeVisible();
  await campo.fill("[1,2]");
  await enviar(page);
  await expect(page.getByText(/precisa ser um objeto/)).toBeVisible();
  expect(pedidos).toHaveLength(0);
});

test("veredito que não libera: grava, mas diz que a lição continua bloqueada", async ({ page }) => {
  await abrir(page, {
    resposta: (route) =>
      json(route, {
        success: true,
        veredito: "sem_efeito_no_simulador",
        liberado: false,
        motivo_texto:
          "CADERNO_INDISPONIVEL: o simulador não tinha o caderno do atendente; refaça o passo 2 do replay.",
        message: "Replay gravado, mas não libera a lição (sem_efeito_no_simulador).",
      }),
  });
  const campo = await abrirCampo(page);
  await campo.fill(
    JSON.stringify({
      ...RELATORIO,
      veredito: "sem_efeito_no_simulador",
      motivo: "caderno_indisponivel",
    }),
  );
  await enviar(page);
  await expect(page.getByText(/não libera a lição/)).toBeVisible();
  await expect(page.getByText(/CADERNO_INDISPONIVEL/)).toBeVisible();
});

test("erro do servidor: mensagem em português, campo continua aberto com o texto", async ({
  page,
}) => {
  await abrir(page, {
    resposta: (route) =>
      json(route, {
        success: false,
        codigo: "REPLAY_INVALIDO",
        message: "O banco recusou o relatório: Aprovado exige casos e nenhum erro novo.",
      }),
  });
  const campo = await abrirCampo(page);
  await campo.fill(JSON.stringify(RELATORIO));
  await enviar(page);
  await expect(page.getByText(/O banco recusou o relatório: Aprovado exige casos/)).toBeVisible();
  await expect(campo).toHaveValue(JSON.stringify(RELATORIO));
});

test("falha 500 do servidor aparece como erro, nunca como replay gravado", async ({ page }) => {
  await abrir(page, {
    resposta: (route) => json(route, { success: false, message: "Falha interna." }, 500),
  });
  const campo = await abrirCampo(page);
  await campo.fill(JSON.stringify(RELATORIO));
  await enviar(page);
  await expect(page.getByText("Falha interna.")).toBeVisible();
  await expect(page.getByText("Replay aprovado e gravado.")).toHaveCount(0);
});

test("lição não crítica não tem o botão; cabe na tela de 320 a 430 px", async ({ page }) => {
  await abrir(page, { resposta: (route) => json(route, { success: true }) });
  await expect(
    page.getByRole("button", { name: /Colar relatório do replay de Cumprimenta/ }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 700 });
  const campo = await abrirCampo(page);
  await campo.fill(JSON.stringify(RELATORIO));
  const sobra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(sobra).toBeLessThanOrEqual(0);
});

test("quem não é admin não vê o botão e nada vai ao servidor", async ({ page }) => {
  const pedidos = await abrir(page, {
    role: "financeiro",
    resposta: (route) => json(route, { success: true }),
  });
  await expect(page.getByRole("button", { name: /Colar relatório do replay/ })).toHaveCount(0);
  expect(pedidos).toHaveLength(0);
});
