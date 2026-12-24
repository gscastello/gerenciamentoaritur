import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Sistema → Arion (fase 6): carga, cartões, erro com nova tentativa e leitura em celular.

const agora = Date.now();
const iso = (min) => new Date(agora - min * 60000).toISOString();
const PAINEL = {
  success: true,
  dias: 7,
  pedidos: { aberto: 1, esperando_sim: 1, gravado: 6, com_equipe: 2, desistiu: 1, expirado: 0 },
  operacoes: {
    concluida: 8,
    falhou: 1,
    interrompida: 1,
    parcialmente_concluida: 0,
    em_execucao: 1,
  },
  mensagens: { concluida: 74, ignorada: 413, em_processamento: 2, sem_estado: 100 },
  latencia_s: { p50: 0.1, p90: 0.9, amostra: 74 },
  ultima_recebida: iso(5),
  ultima_concluida: iso(8),
  transferencias_para_humano: 3,
};
const OPERACOES = [
  { id: "o-1", acao: "alterar", estado: "falhou", erro: "tempo esgotado", criado_em: iso(30) },
  { id: "o-2", acao: "criar", estado: "interrompida", erro: null, criado_em: iso(120) },
];
const TAREFAS = [
  {
    id: "t-1",
    tipo: "reconciliar_operacao",
    estado: "aguardando_humano",
    prioridade: 1,
    tentativas: 3,
    max_tentativas: 3,
    criado_em: iso(60),
  },
];

const dia = (n) => new Date(agora - n * 86400000).toISOString().slice(0, 10);
const QUALIDADE = {
  success: true,
  dias: 3,
  por_dia: [2, 1, 0].map((n, i) => ({
    dia: dia(n),
    revisor: { ok: 8, pendencia: i + 1, corrigida: 0, erro: 0, taxa_pendencia: 10 * (i + 1) },
  })),
  total: {
    revisor: {
      ok: 24,
      pendencia: 6,
      corrigida: 3,
      erro: 0,
      taxa_pendencia: 18.2,
      taxa_correcao: 9.1,
    },
    correcoes_registradas: 3,
    ops_criadas: 0,
    canceladas_24h: 0,
    taxa_cancelada_24h: null,
    divergencias: 0,
    reservas_criadas: 10,
    custo_por_reserva: 0.5,
    resposta_s: null,
  },
};

async function abrir(page, opts = {}) {
  const mock = await mockSupabase(page, {
    role: "admin",
    hora: null,
    arionPainel: PAINEL,
    arionOperacoes: OPERACOES,
    arionCorrecoesAbertas: 4,
    arionQualidade: QUALIDADE,
    botTarefas: TAREFAS,
    ...opts,
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Início$/ }).first()).toBeVisible();
  if ((await page.getByRole("button", { name: /^Sistema$/ }).count()) === 0) {
    await page.getByRole("button", { name: "Mais" }).click();
  }
  await page.getByRole("button", { name: /^Sistema$/ }).click();
  // o menu também tem "Arion" (tela ARION): a sub-aba é a que tem aria-pressed
  await page.locator("button[aria-pressed]", { hasText: /^Arion$/ }).click();
  return mock;
}

test("carrega os cartões com os números do banco", async ({ page }) => {
  await abrir(page);
  await expect(page.getByTestId("arion-modo")).toContainText("IA automática");
  await expect(page.getByTestId("arion-operacoes")).toContainText("80%");
  await expect(page.getByTestId("arion-pedidos")).toContainText("66,7%");
  await expect(page.getByTestId("arion-atendimento")).toContainText("mediana 0,1 s");
  await expect(page.getByTestId("arion-atendimento")).toContainText("Última recebida: há 5 min");
  await expect(page.getByTestId("arion-transferencias")).toContainText("3");
  await expect(page.getByTestId("arion-incidentes")).toContainText("4");
  await expect(page.getByTestId("arion-tarefas")).toContainText("1");
  await expect(page.getByTestId("arion-custo-acerto")).toContainText("US$ 0,40");
  await expect(page.getByTestId("arion-operacao")).toHaveCount(2);
  await expect(page.getByText("tempo esgotado")).toBeVisible();
  await expect(page.getByText(/Não aparece neste painel: consumo de tokens/)).toBeVisible();
});

test("cartão de qualidade mostra os números e o que não existe", async ({ page }) => {
  await abrir(page);
  const q = page.getByTestId("arion-qualidade");
  await expect(q).toContainText("18,2% pendência, 9,1% correção");
  await expect(q).toContainText("sem reserva criada pelo bot no período");
  await expect(q).toContainText("sem resposta do bot no período");
  await expect(q).toContainText("US$ 0,50");
});

test("qualidade sem dado do banco avisa só naquele cartão", async ({ page }) => {
  await abrir(page, { arionQualidade: null });
  await expect(page.getByTestId("arion-modo")).toBeVisible();
  await expect(page.getByTestId("arion-qualidade")).toContainText("Não foi possível ler este dado");
});

test("link das tarefas leva ao Bot", async ({ page }) => {
  await abrir(page);
  await page.getByRole("button", { name: "Ver as tarefas" }).click();
  await expect(page.getByText("Tarefas do Arion", { exact: true })).toBeVisible();
});

test("erro mostra o aviso e tentar de novo recupera", async ({ page }) => {
  const mock = await abrir(page);
  await expect(page.getByTestId("arion-modo")).toBeVisible();
  mock.arionPainelFalha(true);
  await page.getByRole("button", { name: "Atualizar o painel do Arion" }).click();
  await expect(page.getByText(/Sem permissão|Não foi possível ler o painel/)).toBeVisible();
  mock.arionPainelFalha(false);
  await page.getByRole("button", { name: /Tentar de novo/ }).click();
  await expect(page.getByTestId("arion-modo")).toBeVisible();
});

test("celular de 320 px sem rolar de lado", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await abrir(page);
  await expect(page.getByTestId("arion-atendimento")).toBeVisible();
  const largura = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(largura).toBeLessThanOrEqual(320);
});

test("bairros sem mapeamento: cobertura, lista e apelidos órfãos", async ({ page }) => {
  await abrir(page, {
    bairrosSemMapeamento: {
      success: true,
      dias: 90,
      cobertura: {
        total: 200,
        pela_tabela: 150,
        pelo_apelido: 10,
        sem_bairro: 10,
        fora_da_tabela: 30,
      },
      sem_mapeamento: [{ bairro: "Dunas", reservas: 2, sem_valor: 2, ultima: "2026-12-13" }],
      apelidos_orfaos: [{ apelido: "Terminal X", bairro: "Distrito Y", confirmado: false }],
    },
  });
  const cartao = page.getByTestId("arion-bairros");
  await expect(cartao).toContainText("75%");
  await expect(page.getByTestId("arion-bairro-sem-mapa")).toContainText("Dunas");
  await expect(page.getByTestId("arion-apelidos-orfaos")).toContainText("Terminal X");
  await page.getByRole("button", { name: /Ensinar/ }).click();
  await expect(page.getByTestId("arion-modo")).toBeVisible();
});

test("bairros sem mapeamento: falha só esconde o cartão", async ({ page }) => {
  await abrir(page, { bairrosSemMapeamento: null });
  await expect(page.getByTestId("arion-modo")).toBeVisible();
  await expect(page.getByTestId("arion-bairros")).toContainText("Não foi possível ler este dado.");
});
