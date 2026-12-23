import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { MICROFONE_FALSO } from "./support/microfone.js";
import { mockSupabase } from "./support/supabaseMock.js";

// Tela ARION (issue #841, passo 4.1): conversa, cartão de operação, histórico, controles, voz,
// movimento reduzido, tamanhos de tela, teclado e paleta. Os mocks seguem o contrato da Edge Function
// `assistente` (por `modo`) e da tabela assistente_propostas.
// Capturas de tela: com ARION_SHOTS=<pasta> o teste também salva PNGs (revisão visual); sem a variável, nada é salvo.

test.skip(({ isMobile }) => isMobile, "os tamanhos de tela são fixados no próprio teste");

const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
// a conversa da sessão é guardada por usuário: a chave leva o id do usuário falso do mock
const CHAVE_DA_CONVERSA = "assistente.conversa.v1:00000000-0000-4000-8000-000000000001";
const FUTURO = "2100-01-01T00:00:00.000Z";
const DESCRICAO = [
  "Passageiro: Zequinha",
  "Reserva: Volta 11/11 · 1 lugar",
  "Viagem: Cantanhede → São Luís",
  "Campo: Ponto de embarque",
  "Atual: Rua do Sol",
  "Novo: Rua do Cajueiro",
  "Campo: Forma de pagamento",
  "Atual: dinheiro",
  "Novo: Pix",
].join("\n");

const proposta = (extra = {}) => ({
  proposta_id: ID,
  estado: "aguardando",
  expira_em: FUTURO,
  tipo: "mudar",
  descricao: DESCRICAO,
  aviso: null,
  ...extra,
});
const RESPOSTA = (extra = {}) => ({
  success: true,
  texto: "Preparei a alteração. Confira o cartão.",
  acoes: [proposta()],
  ...extra,
});
const CONCLUIDA = {
  success: true,
  codigo: "CONCLUIDA",
  estado: "concluida",
  message: "Reserva alterada na Agenda.",
  replay: false,
};

const MSG_SEM_CONEXAO_DECIDIR =
  "Sem conexão. Se você já confirmou, confira o cartão antes de tentar de novo.";

const liberar = (papeis) => [{ key: "arion_tela", value: { papeis } }];
const json = (route, corpo, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corpo) });

/** Uma porta que o teste abre quando quer: segura a resposta do servidor para ver o estado "no meio". */
function porta() {
  let abrir;
  const espera = new Promise((r) => {
    abrir = r;
  });
  return { espera, abrir };
}

/** Mock da Edge Function `assistente` por modo + leitura das propostas. Devolve o que o servidor recebeu. */
async function mockArion(page, h = {}) {
  const recebido = { conversar: [], decidir: [], historico: 0, transcrever: 0, corpos: [] };
  await page.route("**/functions/v1/assistente", async (route) => {
    const corpo = route.request().postDataJSON();
    recebido.corpos.push(corpo);
    const modo = corpo.modo;
    if (modo === "conversar") recebido.conversar.push(corpo);
    if (modo === "decidir") recebido.decidir.push(corpo);
    if (modo === "historico") recebido.historico += 1;
    if (modo === "transcrever") recebido.transcrever += 1;
    const tratador = h[modo];
    if (tratador) return tratador(route, corpo, recebido);
    if (modo === "conversar") return json(route, RESPOSTA());
    if (modo === "decidir") return json(route, CONCLUIDA);
    if (modo === "historico")
      return json(route, { success: true, grupos: [], conversas: [], conversas_ok: true });
    if (modo === "transcrever") return json(route, { success: true, texto: "agenda de hoje" });
    return json(route, { success: true });
  });
  await page.route("**/rest/v1/assistente_propostas**", (route) =>
    h.propostas ? h.propostas(route) : json(route, []),
  );
  return recebido;
}

async function abrirArion(page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: /^Agenda/ })
    .first()
    .waitFor();
  // as chaves (settings) chegam depois do menu: o item "Arion" pode mudar de lugar até lá
  await page.waitForLoadState("networkidle");
  let botao = page.getByRole("button", { name: /^Arion/ }).filter({ visible: true });
  if ((await botao.count()) === 0) {
    await page.getByRole("button", { name: "Mais", exact: true }).click();
    botao = page.getByRole("button", { name: /^Arion/ }).filter({ visible: true });
  }
  await botao.first().click();
  await expect(page.locator(".arion-tela.ar-tela")).toBeVisible();
}

async function pedir(page, texto) {
  await page.getByLabel("Pedido para o Arion").fill(texto);
  await page.getByRole("button", { name: "Enviar" }).click();
}

const personagem = (page) => page.locator(".ar-cabecalho .arion-personagem");
const cartao = (page) => page.locator("article[data-acao]");

const PASTA_DE_FOTOS = process.env.ARION_SHOTS;
async function foto(page, nome) {
  if (!PASTA_DE_FOTOS) return;
  mkdirSync(PASTA_DE_FOTOS, { recursive: true });
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(PASTA_DE_FOTOS, `${nome}.png`), animations: "disabled" });
}

const TAMANHOS = [
  { nome: "320x640", width: 320, height: 640 },
  { nome: "375x812", width: 375, height: 812 },
  { nome: "430x932", width: 430, height: 932 },
  { nome: "1280x800", width: 1280, height: 800 },
];

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
});

test("pedido → pensando → cartão aguardando (resumo estruturado) → Confirmar → executando → concluída", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  const conversar = porta();
  const decidir = porta();
  const recebido = await mockArion(page, {
    conversar: async (route) => {
      await conversar.espera;
      return json(route, RESPOSTA());
    },
    decidir: async (route) => {
      await decidir.espera;
      return json(route, CONCLUIDA);
    },
  });
  await abrirArion(page);
  await foto(page, "01-boas-vindas-375");

  await pedir(page, "troque o ponto do Zequinha");
  await expect(personagem(page)).toHaveAttribute("data-estado", "pensando");
  await expect(page.getByTestId("arion-estado")).toHaveText("Pensando");
  conversar.abrir();

  await expect(cartao(page)).toHaveAttribute("data-acao", "aguardando");
  await expect(personagem(page)).toHaveAttribute("data-estado", "aguardando");
  const c = cartao(page);
  for (const [rotulo, valor] of [
    ["Passageiro", "Zequinha"],
    ["Reserva", "Volta 11/11 · 1 lugar"],
    ["Viagem", "Cantanhede → São Luís"],
  ]) {
    await expect(c.locator("dt", { hasText: new RegExp(`^${rotulo}$`) })).toBeVisible();
    await expect(c.locator("dd", { hasText: valor })).toBeVisible();
  }
  const campo = c.locator('li[data-campo="Ponto de embarque"]');
  await expect(campo).toContainText("Rua do Sol");
  await expect(campo).toContainText("Rua do Cajueiro");
  await expect(c.locator('li[data-campo="Forma de pagamento"]')).toContainText("Pix");
  expect(recebido.decidir).toHaveLength(0);
  await foto(page, "02-cartao-aguardando-375");

  await c.getByRole("button", { name: "Confirmar" }).click();
  await expect(c).toHaveAttribute("data-acao", "executando");
  await expect(personagem(page)).toHaveAttribute("data-estado", "executando");
  await expect(c.getByRole("progressbar")).toBeVisible();
  for (const nome of ["Confirmar", "Corrigir", "Cancelar"])
    await expect(c.getByRole("button", { name: nome })).toBeDisabled();
  await foto(page, "03-executando-375");
  decidir.abrir();

  await expect(c).toHaveAttribute("data-acao", "concluida");
  await expect(c).toContainText("Reserva alterada na Agenda.");
  await expect(c.getByRole("button")).toHaveCount(0);
  await expect(personagem(page)).toHaveAttribute("data-estado", "concluido");
  expect(recebido.decidir).toEqual([{ modo: "decidir", proposta_id: ID, decisao: "confirmar" }]);
  await foto(page, "04-concluida-375");
});

test("2º toque = replay: um cartão só e nenhuma gravação em dobro", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  let n = 0;
  const recebido = await mockArion(page, {
    decidir: (route) => {
      n += 1;
      // a 1ª resposta se perde (rede); a 2ª é o resultado guardado
      return n === 1 ? route.abort("failed") : json(route, { ...CONCLUIDA, replay: true });
    },
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  const c = cartao(page);
  await c.getByRole("button", { name: "Confirmar" }).click();
  await expect(c).toHaveAttribute("data-acao", "aguardando");
  await expect(c.getByText(MSG_SEM_CONEXAO_DECIDIR, { exact: true })).toBeVisible();
  await c.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(c).toHaveAttribute("data-acao", "concluida");
  await expect(c).toContainText("Já estava concluída");
  await expect(cartao(page)).toHaveCount(1);
  expect(recebido.decidir).toHaveLength(2);
  expect(recebido.decidir.every((d) => d.proposta_id === ID && d.decisao === "confirmar")).toBe(
    true,
  );
});

test("Corrigir preenche a Entrada, marca o cartão e mostra o chip; cancelar o chip desfaz a marca", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  const recebido = await mockArion(page);
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await cartao(page).getByRole("button", { name: "Corrigir" }).click();
  await expect(page.getByLabel("Pedido para o Arion")).toHaveValue("Corrija a proposta: ");
  await expect(page.getByLabel("Pedido para o Arion")).toBeFocused();
  await expect(cartao(page)).toHaveAttribute("data-acao", "aguardando");
  await expect(cartao(page).getByRole("button", { name: "Confirmar" })).toBeVisible();
  await expect(page.getByTestId("arion-cartao-corrigindo")).toHaveText("Corrigindo esta proposta");
  const chip = page.getByTestId("arion-corrigindo");
  await expect(chip).toContainText("Corrigindo: Zequinha");
  expect(recebido.decidir).toHaveLength(0);

  await chip.getByRole("button", { name: "Cancelar a correção" }).click();
  await expect(chip).toHaveCount(0);
  await expect(page.getByTestId("arion-cartao-corrigindo")).toHaveCount(0);
});

test("Corrigir envia corrige_proposta_id e o cartão antigo vira Substituída (um só com botões)", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  let n = 0;
  const recebido = await mockArion(page, {
    conversar: (route) => {
      n += 1;
      return json(route, RESPOSTA({ acoes: [proposta(n === 1 ? {} : { proposta_id: ID2 })] }));
    },
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await cartao(page).getByRole("button", { name: "Corrigir" }).click();
  await page.getByLabel("Pedido para o Arion").fill("Corrija a proposta: rua do Sol, 20");
  await page.getByRole("button", { name: "Enviar" }).click();

  await expect(cartao(page)).toHaveCount(2);
  await expect(page.getByTestId("arion-corrigindo")).toHaveCount(0);
  expect(recebido.conversar[0].corrige_proposta_id).toBeUndefined();
  expect(recebido.conversar[1].corrige_proposta_id).toBe(ID);
  await expect(cartao(page).first()).toHaveAttribute("data-acao", "substituida");
  await expect(cartao(page).first().getByRole("button")).toHaveCount(0);
  await expect(cartao(page).last()).toHaveAttribute("data-acao", "aguardando");
  await expect(page.getByRole("button", { name: "Confirmar" })).toHaveCount(1);
  // o pedido seguinte não carrega a correção
  await pedir(page, "obrigado");
  expect(recebido.conversar[2].corrige_proposta_id).toBeUndefined();
});

test("servidor recusa a correção: 'Essa proposta já foi decidida; nada foi alterado.' e o cartão vem do banco", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  let n = 0;
  await mockArion(page, {
    conversar: (route) => {
      n += 1;
      return n === 1
        ? json(route, RESPOSTA())
        : json(
            route,
            { success: false, codigo: "PROPOSTA_JA_DECIDIDA", message: "Proposta já decidida." },
            409,
          );
    },
    propostas: (route) =>
      json(route, [{ id: ID, estado: "concluida", expira_em: FUTURO, motivo: null }]),
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await cartao(page).getByRole("button", { name: "Corrigir" }).click();
  await page.getByLabel("Pedido para o Arion").fill("Corrija a proposta: rua do Sol, 20");
  await page.getByRole("button", { name: "Enviar" }).click();
  const aviso = page.locator(".ar-falha");
  await expect(aviso.locator(".ar-falha-texto")).toHaveText(
    "Essa proposta já foi decidida; nada foi alterado.",
  );
  await expect(aviso.getByRole("button", { name: "Tentar de novo" })).toHaveCount(0);
  await expect(cartao(page)).toHaveAttribute("data-acao", "concluida");
  await expect(cartao(page).getByRole("button")).toHaveCount(0);
});

test("rede caída no conversar: 'Sem conexão. Nada foi enviado.' e a fala segue para reenviar", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  let n = 0;
  const recebido = await mockArion(page, {
    conversar: (route) => {
      n += 1;
      return n === 1 ? route.abort("failed") : json(route, RESPOSTA());
    },
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  const aviso = page.locator(".ar-falha");
  await expect(aviso.locator(".ar-falha-texto")).toHaveText("Sem conexão. Nada foi enviado.");
  await expect(page.getByTestId("arion-estado")).toHaveText("Precisa da sua atenção");
  await expect(page.getByTestId("arion-estado-aviso")).toHaveText("Precisa da sua atenção");
  await aviso.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(cartao(page)).toHaveAttribute("data-acao", "aguardando");
  expect(recebido.conversar).toHaveLength(2);
});

test("um único aviso automático: o estado só anuncia o que pede atenção e o cartão não usa alert dentro da conversa", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  await mockArion(page, { decidir: (route) => route.abort("failed") });
  await abrirArion(page);
  const aviso = page.getByTestId("arion-estado-aviso");
  await expect(aviso).toBeEmpty();
  await expect(page.getByTestId("arion-estado")).not.toHaveAttribute("aria-live", /.+/);
  await pedir(page, "troque o ponto do Zequinha");
  await expect(aviso).toHaveText("Aguardando sua confirmação");
  await cartao(page).getByRole("button", { name: "Confirmar" }).click();
  await expect(cartao(page).getByText(MSG_SEM_CONEXAO_DECIDIR, { exact: true })).toBeVisible();
  await expect(page.getByRole("log").getByRole("alert")).toHaveCount(0);
});

test("320x640: a última sugestão das boas-vindas fica alcançável e visível acima da entrada", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await mockSupabase(page, { role: "admin" });
  await mockArion(page);
  await abrirArion(page);
  const ultima = page.locator(".ar-sugestao").last();
  await ultima.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 2000);
  await expect
    .poll(() =>
      ultima.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const entrada = document.querySelector(".ar-entrada").getBoundingClientRect();
        const alvo = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return {
          livre: b.bottom <= entrada.top - 16,
          visivel: b.top >= 0 && b.bottom <= window.innerHeight,
          toca: el === alvo || el.contains(alvo),
        };
      }),
    )
    .toEqual({ livre: true, visivel: true, toca: true });
});

test("Cancelar → 'Nada foi alterado.' e some o botão", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  const recebido = await mockArion(page, {
    decidir: (route) =>
      json(route, {
        success: true,
        codigo: "RECUSADA",
        estado: "recusada",
        message: "Nada foi alterado.",
      }),
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await cartao(page).getByRole("button", { name: "Cancelar" }).click();
  await expect(cartao(page)).toHaveAttribute("data-acao", "recusada");
  await expect(cartao(page)).toContainText("Nada foi alterado.");
  await expect(cartao(page).getByRole("button")).toHaveCount(0);
  expect(recebido.decidir).toEqual([{ modo: "decidir", proposta_id: ID, decisao: "recusar" }]);
});

test("cartão restaurado da sessão que o servidor diz 'concluida' fica sem botões", async ({
  page,
}) => {
  await mockSupabase(page, { role: "admin" });
  await page.addInitScript(
    ([id, descricao, chave]) => {
      window.sessionStorage.setItem(
        chave,
        JSON.stringify([
          { id: "m1", papel: "usuario", texto: "troque o ponto" },
          {
            id: "m2",
            papel: "assistente",
            texto: "Preparei a alteração.",
            acoes: [
              {
                id,
                proposta_id: id,
                estado: "aguardando",
                expira_em: "2100-01-01T00:00:00.000Z",
                tipo: "mudar",
                descricao,
              },
            ],
          },
        ]),
      );
    },
    [ID, DESCRICAO, CHAVE_DA_CONVERSA],
  );
  await mockArion(page, {
    propostas: (route) =>
      json(route, [{ id: ID, estado: "concluida", expira_em: FUTURO, motivo: null }]),
  });
  await abrirArion(page);
  await expect(cartao(page)).toHaveAttribute("data-acao", "concluida");
  await expect(cartao(page).getByRole("button")).toHaveCount(0);
});

test("expira_em passa → 'expirou' e os botões somem", async ({ page }) => {
  await mockSupabase(page, { role: "admin", hora: null });
  await mockArion(page, {
    conversar: (route) =>
      json(
        route,
        RESPOSTA({ acoes: [proposta({ expira_em: new Date(Date.now() + 2500).toISOString() })] }),
      ),
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await expect(cartao(page).getByRole("button", { name: "Confirmar" })).toBeVisible();
  await expect(cartao(page)).toHaveAttribute("data-acao", "expirada", { timeout: 8000 });
  await expect(cartao(page)).toContainText("expirou");
  await expect(cartao(page).getByRole("button")).toHaveCount(0);
});

test("500 no conversar → aviso e a fala continua para reenviar", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  let n = 0;
  const recebido = await mockArion(page, {
    conversar: (route) => {
      n += 1;
      return n === 1
        ? json(route, { success: false, message: "O Arion não respondeu agora." }, 500)
        : json(route, RESPOSTA());
    },
  });
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  const aviso = page.getByRole("alert").filter({ hasText: "O Arion não respondeu agora." });
  await expect(aviso).toBeVisible();
  await expect(page.getByRole("log").getByText("troque o ponto do Zequinha")).toBeVisible();
  await expect(page.getByTestId("arion-estado")).toHaveText("Precisa da sua atenção");
  await foto(page, "08-erro-500-375");
  await aviso.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(cartao(page)).toHaveAttribute("data-acao", "aguardando");
  await expect(aviso).toHaveCount(0);
  expect(recebido.conversar).toHaveLength(2);
  expect(recebido.conversar[1].mensagens).toEqual(recebido.conversar[0].mensagens);
});

test("403 → 'Não tenho permissão…'", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await mockArion(page, {
    conversar: (route) => json(route, { success: false, message: "Negado" }, 403),
  });
  await abrirArion(page);
  await pedir(page, "cancele a reserva do Zequinha");
  await expect(
    page.getByRole("alert").filter({ hasText: "Não tenho permissão para executar essa operação." }),
  ).toBeVisible();
});

test("histórico abre com as seções (e avisa quando as conversas não vieram)", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  const p = (id, tipo, estado, resumo, extra = {}) => ({
    proposta_id: id,
    tipo,
    estado,
    resumo,
    criada_em: new Date(Date.now() - 3600_000).toISOString(),
    decidida_em: new Date(Date.now() - 1800_000).toISOString(),
    ...extra,
  });
  const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Fortaleza" }).format(
    new Date(),
  );
  await mockArion(page, {
    historico: (route) =>
      json(route, {
        success: true,
        conversas_ok: true,
        grupos: [
          {
            correlation_id: "c1",
            propostas: [
              p("p1", "mudar", "aguardando", "Trocar o ponto do Zequinha", {
                expira_em: FUTURO,
              }),
              p("p2", "criar", "concluida", "Nova reserva da Maria"),
              p("p3", "ensinar", "concluida", "Ensino: bairro Anil fica em São Luís"),
              p("p4", "cancelar", "falhou", "Cancelar reserva do João", {
                motivo: "Reserva já cancelada",
              }),
              p("p5", "mudar", "aguardando", "Proposta vencida do Beto", {
                expira_em: "2000-01-01T00:00:00.000Z", // o relógio do navegador é fixado pelo mock
              }),
            ],
          },
        ],
        conversas: [
          {
            dia,
            conversas: [
              {
                correlation_id: "k1",
                inicio: new Date().toISOString(),
                origem: "texto",
                mensagens: [
                  { papel: "usuario", texto: "Como está a agenda de hoje?" },
                  { papel: "assistente", texto: "Hoje há 3 reservas." },
                ],
              },
            ],
          },
        ],
      }),
  });
  await abrirArion(page);
  await page.getByRole("button", { name: "Histórico do Arion" }).click();
  const folha = page.getByRole("dialog", { name: "Histórico" });
  for (const nome of [
    "Esperando confirmação",
    "Operações",
    "Aprendizados",
    "Erros e interrupções",
    "Conversas anteriores",
  ])
    await expect(folha.getByRole("heading", { name: nome })).toBeVisible();
  await expect(folha).toContainText("Reserva já cancelada");
  // aguardando já vencida: Expirada em "Erros e interrupções", nunca em "Esperando confirmação"
  const esperando = folha.locator("section", {
    has: page.getByRole("heading", { name: "Esperando confirmação" }),
  });
  await expect(esperando).toContainText("Trocar o ponto do Zequinha");
  await expect(esperando).not.toContainText("Proposta vencida do Beto");
  const erros = folha.locator("section", {
    has: page.getByRole("heading", { name: "Erros e interrupções" }),
  });
  await expect(erros).toContainText("Proposta vencida do Beto");
  await expect(erros).toContainText("Expirou");
  await folha.getByRole("button", { name: /Como está a agenda de hoje/ }).click();
  await expect(folha).toContainText("Hoje há 3 reservas.");
  await foto(page, "05-historico-375");
  await page.keyboard.press("Escape");
  await expect(folha).toHaveCount(0);
});

test("histórico com conversas_ok=false mostra a faixa e o resto completo", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await mockArion(page, {
    historico: (route) =>
      json(route, {
        success: true,
        conversas_ok: false,
        conversas: [],
        grupos: [
          {
            correlation_id: "c1",
            propostas: [
              {
                proposta_id: "p2",
                tipo: "criar",
                estado: "concluida",
                resumo: "Nova reserva da Maria",
                criada_em: new Date().toISOString(),
              },
            ],
          },
        ],
      }),
  });
  await abrirArion(page);
  await page.getByRole("button", { name: "Histórico do Arion" }).click();
  const folha = page.getByRole("dialog", { name: "Histórico" });
  await expect(folha).toContainText("As conversas anteriores não puderam ser lidas agora");
  await expect(folha.getByRole("heading", { name: "Operações" })).toBeVisible();
  await expect(folha.getByRole("heading", { name: "Conversas anteriores" })).toHaveCount(0);
});

test("controles abrem com os níveis e a saída para o Assistente antigo", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await mockArion(page);
  await abrirArion(page);
  await page.getByRole("button", { name: "Controles do Arion" }).click();
  const folha = page.getByRole("dialog", { name: "Controles do Arion" });
  await expect(folha.getByRole("heading", { name: "Como o Arion trabalha" })).toBeVisible();
  await expect(folha.getByRole("button", { name: "Usar o Assistente antigo" })).toBeVisible();
  // "(agora)" fica na mesma linha do nome do nível, não numa linha só dele
  const nivel = folha.locator('li[data-atual="sim"]');
  await expect(nivel).toContainText("(agora)");
  const caixas = await nivel.evaluate((li) => {
    const r = (sel) => li.querySelector(sel).getBoundingClientRect();
    const [nome, agora, texto] = [r("strong"), r(".ar-nivel-agora"), r(".ar-nivel-texto")];
    return {
      mesmaLinha: agora.top < nome.bottom && nome.top < agora.bottom,
      textoAbaixo: texto.top >= nome.bottom - 1,
    };
  });
  expect(caixas).toEqual({ mesmaLinha: true, textoAbaixo: true });
  await foto(page, "06-controles-375");
});

test("microfone falso: a fala transcrita entra como pedido", async ({ page }) => {
  await page.addInitScript(MICROFONE_FALSO);
  await mockSupabase(page, { role: "admin" });
  const recebido = await mockArion(page, {
    transcrever: (route) => json(route, { success: true, texto: "agenda de hoje" }),
    conversar: (route) => json(route, { success: true, texto: "Hoje há 3 reservas.", acoes: [] }),
  });
  await abrirArion(page);
  await page.getByRole("button", { name: "Falar o pedido" }).click();
  await expect(page.getByRole("status", { name: "Ouvindo" })).toBeVisible();
  await expect(page.getByTestId("arion-estado")).toHaveText("Ouvindo");
  await page.getByRole("button", { name: "Terminar a fala" }).click();
  await expect(page.getByRole("log").getByText("agenda de hoje")).toBeVisible();
  await expect(page.getByText("Hoje há 3 reservas.")).toBeVisible();
  expect(recebido.transcrever).toBe(1);
  expect(recebido.conversar.at(-1).mensagens.at(-1).texto).toBe("agenda de hoje");
});

test("prefers-reduced-motion: personagem sem animação e transições ~0", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockSupabase(page, { role: "admin" });
  const conversar = porta();
  await mockArion(page, {
    conversar: async (route) => {
      await conversar.espera;
      return json(route, RESPOSTA());
    },
  });
  await abrirArion(page);
  const medir = () =>
    page.evaluate(() => {
      const raiz = document.querySelector(".ar-cabecalho .arion-personagem");
      return [raiz, ...raiz.querySelectorAll("*")]
        .map((el) => {
          const s = getComputedStyle(el);
          return { animation: s.animationName, transicao: s.transitionDuration };
        })
        .filter(
          (s) => s.animation !== "none" || /[1-9]/.test(s.transicao.replace(/0(\.0+)?m?s/g, "")),
        );
    });
  expect(await medir()).toEqual([]);
  await pedir(page, "troque o ponto do Zequinha");
  await expect(personagem(page)).toHaveAttribute("data-estado", "pensando");
  expect(await medir()).toEqual([]);
  conversar.abrir();
  await expect(cartao(page)).toBeVisible();
  const cartaoTransicao = await cartao(page).evaluate(
    (el) => getComputedStyle(el).transitionDuration,
  );
  expect(
    Math.max(...cartaoTransicao.split(",").map((t) => Number.parseFloat(t))),
  ).toBeLessThanOrEqual(0.01);
});

for (const t of TAMANHOS) {
  test(`tamanho ${t.nome}: sem rolagem lateral e entrada visível`, async ({ page }) => {
    await page.setViewportSize({ width: t.width, height: t.height });
    await mockSupabase(page, { role: "admin" });
    await mockArion(page, {
      conversar: (route) =>
        json(
          route,
          RESPOSTA({
            texto:
              "Preparei a alteração do Zequinha com um texto bem comprido para conferir a quebra de linha em telas estreitas, sem estourar a largura.",
          }),
        ),
    });
    await abrirArion(page);

    const conferir = async (etapa) => {
      const m = await page.evaluate(() => {
        const entrada = document.querySelector('textarea[aria-label="Pedido para o Arion"]');
        const r = entrada.getBoundingClientRect();
        const barra = [...document.querySelectorAll("nav")]
          .filter((n) => n.getAttribute("aria-label") === "Menu")
          .map((n) => n.getBoundingClientRect())
          .find((b) => b.height > 0 && b.top > window.innerHeight / 2);
        const tela = document.querySelector(".arion-tela.ar-tela");
        const excedentes = [...tela.querySelectorAll("*")]
          .filter((el) => {
            const b = el.getBoundingClientRect();
            return b.width > 0 && (b.right > window.innerWidth + 1 || b.left < -1);
          })
          .filter((el) => !el.closest(".ar-acessos"))
          .map((el) => `${el.tagName}.${el.className}`.slice(0, 60));
        return {
          doc: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
          corpo: [document.body.scrollWidth, document.body.clientWidth],
          tela: [tela.scrollWidth, tela.clientWidth],
          entradaBaixo: r.bottom,
          entradaTopo: r.top,
          limite: barra ? barra.top : window.innerHeight,
          altura: window.innerHeight,
          excedentes,
        };
      });
      expect(m.doc[0], `${etapa}: documento`).toBeLessThanOrEqual(m.doc[1]);
      expect(m.corpo[0], `${etapa}: corpo`).toBeLessThanOrEqual(m.corpo[1]);
      expect(m.tela[0], `${etapa}: tela`).toBeLessThanOrEqual(m.tela[1]);
      expect(m.excedentes, `${etapa}: elementos fora da tela`).toEqual([]);
      expect(m.entradaTopo, `${etapa}: entrada abaixo do topo`).toBeGreaterThanOrEqual(0);
      expect(m.entradaBaixo, `${etapa}: entrada acima da barra de baixo`).toBeLessThanOrEqual(
        m.limite + 1,
      );
    };

    await conferir("boas-vindas");
    if ([320, 375, 1280].includes(t.width)) await foto(page, `01-boas-vindas-${t.width}`);
    await pedir(page, "troque o ponto do Zequinha");
    await expect(cartao(page)).toBeVisible();
    await expect(page.getByLabel("Pedido para o Arion")).toBeInViewport();
    await conferir("com cartão");
    if ([375, 1280].includes(t.width)) await foto(page, `02-cartao-aguardando-${t.width}`);
    // o fim da conversa não fica atrás da entrada fixa: Confirmar é o que se toca de fato
    const confirmar = cartao(page).getByRole("button", { name: "Confirmar" });
    await expect
      .poll(() =>
        confirmar.evaluate((el) => {
          const b = el.getBoundingClientRect();
          const alvo = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return el === alvo || el.contains(alvo);
        }),
      )
      .toBe(true);
    // cabeçalho: o estado em palavras não é cortado e o personagem fica dentro dele
    const cab = await page.evaluate(() => {
      const c = document.querySelector(".ar-cabecalho").getBoundingClientRect();
      const e = document.querySelector(".ar-estado");
      const p = document.querySelector(".ar-cabecalho .arion-personagem").getBoundingClientRect();
      return {
        estadoCortado: e.scrollWidth > e.clientWidth + 1,
        personagemFora: p.bottom > c.bottom + 1 || p.top < c.top - 1,
        acessos: document.querySelector(".ar-area-acessos").getBoundingClientRect().height,
      };
    });
    expect(cab.estadoCortado, "estado do cabeçalho cortado").toBe(false);
    expect(cab.personagemFora, "personagem fora do cabeçalho").toBe(false);
    if (t.width < 768) expect(cab.acessos, "faixa de acessos esticada").toBeLessThanOrEqual(70);
    // o menor alvo de toque do cartão e do cabeçalho
    const pequenos = await page.evaluate(() =>
      [...document.querySelectorAll(".arion-tela button")]
        .map((b) => ({
          n: b.getAttribute("aria-label") || b.textContent.trim(),
          h: b.offsetHeight,
          w: b.offsetWidth,
        }))
        .filter((b) => b.h < 44 || b.w < 44),
    );
    expect(pequenos).toEqual([]);
  });
}

test("só por teclado: entrada, microfone, enviar, cartão, histórico e controles com foco visível", async ({
  page,
}) => {
  await page.addInitScript(MICROFONE_FALSO);
  await mockSupabase(page, { role: "admin" });
  await mockArion(page);
  await abrirArion(page);
  await pedir(page, "troque o ponto do Zequinha");
  await expect(cartao(page)).toBeVisible();

  const ALVOS = [
    "Pedido para o Arion",
    "Falar o pedido",
    "Confirmar",
    "Corrigir",
    "Cancelar",
    "Histórico do Arion",
    "Controles do Arion",
  ];
  const vistos = new Map();
  await page.evaluate(() => document.activeElement?.blur?.());
  for (let i = 0; i < 150 && !ALVOS.every((n) => vistos.has(n)); i++) {
    await page.keyboard.press("Tab");
    const a = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const forma = el.closest("form");
      const sombra = forma ? getComputedStyle(forma).boxShadow : "none";
      return {
        nome: el.getAttribute("aria-label") || el.textContent.trim(),
        contorno: s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0,
        sombra: sombra !== "none" && /2px/.test(sombra),
        dentro: !!el.closest(".arion-tela"),
      };
    });
    if (a?.dentro && !vistos.has(a.nome)) vistos.set(a.nome, a);
  }
  for (const nome of [
    "Pedido para o Arion",
    "Falar o pedido",
    "Confirmar",
    "Corrigir",
    "Cancelar",
    "Histórico do Arion",
    "Controles do Arion",
  ]) {
    const a = [...vistos.values()].find((v) => v.nome === nome);
    expect(a, `alcançou "${nome}" pelo teclado`).toBeTruthy();
    expect(a.contorno || a.sombra, `"${nome}" tem foco visível`).toBe(true);
  }
  // com texto, o botão de enviar também entra na ordem do teclado
  await page.getByLabel("Pedido para o Arion").fill("oi");
  await page.keyboard.press("Tab");
  const enviar = await page.evaluate(() => {
    const el = document.activeElement;
    const s = getComputedStyle(el);
    return {
      nome: el.getAttribute("aria-label"),
      contorno: s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0,
    };
  });
  expect(enviar).toEqual({ nome: "Enviar", contorno: true });
});

test("financeiro: sem sugestões nem acessos de gravação e sem propor_*", async ({ page }) => {
  await mockSupabase(page, { role: "financeiro", settings: liberar(["admin", "financeiro"]) });
  const recebido = await mockArion(page, {
    conversar: (route) =>
      json(route, { success: true, texto: "O caixa do mês está positivo.", acoes: [] }),
  });
  await abrirArion(page);
  const tela = page.locator(".arion-tela.ar-tela");
  await expect(tela.getByRole("button", { name: "Caixa do mês" })).toBeVisible();
  for (const proibido of ["Agendar", "Ensinar Arion", "Ensine"])
    await expect(tela.getByRole("button", { name: new RegExp(proibido) })).toHaveCount(0);
  await tela.getByRole("button", { name: "Caixa do mês" }).click();
  await expect(page.getByText("O caixa do mês está positivo.")).toBeVisible();
  expect(JSON.stringify(recebido.corpos)).not.toMatch(/propor_/);
  expect(
    await page.evaluate((chave) => window.sessionStorage.getItem(chave), CHAVE_DA_CONVERSA),
  ).not.toMatch(/propor_/);
});

test("a paleta do Arion não vaza para fora de .arion-tela", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await mockArion(page);
  await page.goto("/");
  await page
    .getByRole("button", { name: /^Agenda/ })
    .first()
    .waitFor();
  const leitura = () =>
    page.evaluate(() => {
      const pega = (el) => {
        const s = getComputedStyle(el);
        return {
          fundo: s.backgroundColor,
          cor: s.color,
          ambar: s.getPropertyValue("--arion-ambar").trim(),
        };
      };
      return {
        html: pega(document.documentElement),
        body: pega(document.body),
        raiz: pega(document.querySelector("#root > *") ?? document.body),
      };
    });
  const antes = await leitura();
  expect(antes.body.ambar).toBe("");
  await abrirArion(page);
  const dentro = await page
    .locator(".arion-tela.ar-tela")
    .evaluate((el) => getComputedStyle(el).getPropertyValue("--arion-ambar").trim());
  expect(dentro).not.toBe("");
  // volta para a Agenda: nada do que o Arion definiu pode ter ficado no documento
  let agenda = page.getByRole("button", { name: /^Agenda/ }).filter({ visible: true });
  if ((await agenda.count()) === 0) agenda = page.getByRole("button", { name: /^Agenda/ });
  await agenda.first().click();
  await expect(page.locator(".arion-tela.ar-tela")).toHaveCount(0);
  const depois = await leitura();
  expect(depois).toEqual(antes);
});
