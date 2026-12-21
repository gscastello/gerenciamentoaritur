import { expect, test } from "@playwright/test";
import { abrirTela } from "./support/navegar.js";
import { mockSupabase } from "./support/supabaseMock.js";

// Tela de Pedido: contexto, edição pelas RPCs e sugestão da IA (mockada: nada é pago no teste).

const json = (body) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const RESERVA = {
  id: "res-1",
  customer_id: "cli-1",
  data: "2099-03-10",
  direcao: "ida",
  pontoId: "rodoviaria",
  quantidade: 2,
  valorUnit: 60,
  status: "confirmada",
  tipo: "passagem",
  nome: "Zequinha Teste",
  telefone: "98988887777",
};

const CONTEXTO = {
  success: true,
  telefone: "98988887777",
  reserva_id: "res-1",
  reservas: [RESERVA],
  conversa: [
    { em: "2099-03-09T10:00:00Z", quem: "cliente", texto: "É só uma passagem, tá?" },
    { em: "2099-03-09T10:01:00Z", quem: "equipe", texto: "Agendado" },
  ],
  pedidos: [
    {
      id: "p1",
      itens: [{ acao: "criar", campos: { quantity: 2 }, prova: { quantity: "duas passagens" } }],
    },
  ],
  rascunhos: [],
  operacoes: [],
  auditoria: [{ resultado: "duvida", achado: "Quantidade diverge da conversa", em: "2099-03-09" }],
  pendencias: [{ id: "t1", assunto: "Conferir quantidade", detail: "fictício" }],
};

async function abrirPedido(page) {
  const gravado = { edicoes: [], correcoes: [], execucoes: [] };
  await mockSupabase(page, {
    role: "atendente",
    pendencias: [
      {
        id: "t1",
        source: "whatsapp",
        phone: "5598988887777",
        assunto: "Conferir quantidade",
        status: "aberta",
        meta: {},
        created_at: new Date().toISOString(),
      },
    ],
  });
  await page.route("**/rest/v1/rpc/rpc_contexto_do_pedido", (r) => r.fulfill(json(CONTEXTO)));
  await page.route("**/rest/v1/rpc/rpc_edit_reservation", (r) => {
    gravado.edicoes.push(r.request().postDataJSON());
    return r.fulfill(json({ success: true }));
  });
  await page.route("**/rest/v1/bot_correcoes*", (r) => {
    gravado.correcoes.push(r.request().postDataJSON());
    return r.fulfill(json([]));
  });
  await page.route("**/functions/v1/assistente", (r) => {
    const body = r.request().postDataJSON();
    if (body.modo === "executar") {
      gravado.execucoes.push(body.acao);
      return r.fulfill(json({ success: true, message: "Reserva atualizada." }));
    }
    return r.fulfill(
      json({
        success: true,
        texto: "O cliente pediu uma passagem.",
        acoes: [
          { id: "a1", tipo: "mudar", reserva_id: "res-1", descricao: "Mudar: 1 passagem(ns)" },
        ],
      }),
    );
  });
  await page.goto("/");
  await abrirTela(page, "pendencias");
  await page.getByRole("button", { name: "Ver pedido" }).click();
  await expect(page.getByTestId("tela-pedido")).toBeVisible();
  return gravado;
}

test("Pedido: mostra o contexto, salva a edição e guarda a correção", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const gravado = await abrirPedido(page);
  const tela = page.getByTestId("tela-pedido");
  await expect(tela.getByText("É só uma passagem, tá?")).toBeVisible();
  await expect(tela.getByText("prova: “duas passagens”")).toBeVisible();
  await expect(tela.getByText(/Quantidade diverge/)).toBeVisible();
  // nada sai da tela em 320 px
  expect(await tela.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await tela.getByLabel("Quantidade").fill("1");
  await tela.getByLabel("Preço por passagem").fill("70");
  await tela.getByRole("button", { name: "Salvar" }).click();
  await expect(tela.getByRole("status")).toContainText("Salvo");
  expect(gravado.edicoes[0]).toMatchObject({
    p_reservation_id: "res-1",
    p_quantity: 1,
    p_details: { unit_price: 70 },
  });
  expect(gravado.correcoes[0]).toMatchObject({ area: "leitura_agendado", reserva_id: "res-1" });
});

test("Pedido: a IA só grava depois de aceitar", async ({ page }) => {
  const gravado = await abrirPedido(page);
  const tela = page.getByTestId("tela-pedido");
  await tela.getByRole("button", { name: "Analisar com IA" }).click();
  await expect(tela.getByText("O cliente pediu uma passagem.")).toBeVisible();
  expect(gravado.execucoes).toHaveLength(0);

  await tela.getByRole("button", { name: "Confirmar" }).click();
  await expect(tela.getByText("Reserva atualizada.")).toBeVisible();
  expect(gravado.execucoes).toHaveLength(1);
  expect(gravado.correcoes).toHaveLength(1);

  await tela.getByRole("button", { name: "Voltar" }).click();
  await expect(page.getByTestId("tela-pedido")).toHaveCount(0);
});
