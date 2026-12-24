import { expect, test } from "@playwright/test";
import { mockSupabase } from "./support/supabaseMock.js";

// Assistente da equipe (issue #288): conversa, proposta em cartão e gravação
// só depois do "Confirmar".

async function abrirAssistente(page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Agenda$/ }).first()).toBeVisible();
  let aba = page.getByRole("button", { name: "Assistente" });
  if ((await aba.count()) === 0) {
    await page.getByRole("button", { name: "Mais" }).click();
    aba = page.getByRole("button", { name: "Assistente" });
  }
  await aba.first().click();
}

// relógio de verdade (hora: null): a validade da proposta usa Date.now() da máquina, e o relógio fixo das 06:00 a deixava "Expirada" antes das 06:00.
test("Assistente: propõe a reserva e só grava depois do Confirmar", async ({ page }) => {
  await mockSupabase(page, { role: "admin", hora: null });
  const pedidos = [];
  const decisoes = [];
  await page.route("**/functions/v1/assistente", async (route) => {
    const body = route.request().postDataJSON();
    pedidos.push(body);
    if (body.modo === "decidir") {
      // 1º toque grava; os seguintes recebem o resultado anterior (replay)
      const replay = decisoes.length > 0;
      decisoes.push(body);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          codigo: "CONCLUIDA",
          estado: "concluida",
          message: "Reserva lançada na Agenda.",
          replay,
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        texto: "Preparei a reserva. Confira o cartão.",
        acoes: [
          {
            proposta_id: "11111111-1111-4111-8111-111111111111",
            estado: "aguardando",
            expira_em: new Date(Date.now() + 10 * 60_000).toISOString(),
            valor_solicitado: 50,
            tipo: "criar",
            descricao:
              "Volta 11/11 · Zequinha (9884101897)\n1 × Cantanhede, Rua do Cajueiro → Rodoviária\nR$ 60,00 cada · dinheiro",
            aviso: null,
          },
        ],
      }),
    });
  });

  await abrirAssistente(page);
  await expect(page.getByText("Pendente hoje")).toBeVisible();

  await page
    .getByLabel("Pedido para o assistente")
    .fill("agende o Zequinha amanhã, volta de Cantanhede");
  await page.getByRole("button", { name: "Enviar" }).click();

  await expect(page.getByText("Preparei a reserva. Confira o cartão.")).toBeVisible();
  await expect(page.getByText(/Zequinha \(9884101897\)/)).toBeVisible();
  // ainda não gravou nada
  expect(pedidos.filter((p) => p.modo === "decidir")).toHaveLength(0);
  await expect(page.getByText(/valor pedido \(R\$ 50\) difere da tabela/)).toBeVisible();
  expect(pedidos[0].mensagens.at(-1)).toEqual({
    papel: "usuario",
    texto: "agende o Zequinha amanhã, volta de Cantanhede",
  });

  await page.getByRole("button", { name: "Confirmar" }).click();
  await expect(page.getByText("Reserva lançada na Agenda.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmar" })).toHaveCount(0);
  expect(decisoes).toEqual([
    {
      modo: "decidir",
      proposta_id: "11111111-1111-4111-8111-111111111111",
      decisao: "confirmar",
    },
  ]);
  // nada executável (objeto da ação) na sessão do navegador: só ids e texto
  const guardado = await page.evaluate(() =>
    window.sessionStorage.getItem("assistente.conversa.v1:00000000-0000-4000-8000-000000000001"),
  );
  expect(guardado).not.toContain('"args"');
  expect(guardado).not.toContain('"acao"');
});

test("Assistente: cartão vencido não é executável e erro do servidor não vira sucesso", async ({
  page,
}) => {
  // relógio de verdade: a validade da proposta é comparada com a hora do navegador
  await mockSupabase(page, { role: "admin", hora: null });
  const decisoes = [];
  await page.route("**/functions/v1/assistente", async (route) => {
    const body = route.request().postDataJSON();
    const ok = (o) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) });
    if (body.modo === "decidir") {
      decisoes.push(body);
      return ok({
        success: false,
        codigo: "FALHOU",
        estado: "falhou",
        message: "A alteração não foi concluída. Nenhum dado foi modificado.",
      });
    }
    return ok({
      success: true,
      texto: "Duas propostas.",
      acoes: [
        {
          proposta_id: "22222222-2222-4222-8222-222222222222",
          estado: "aguardando",
          expira_em: new Date(Date.now() - 1000).toISOString(),
          tipo: "cancelar",
          descricao: "Cancelar: Ida 12/11 · Velha",
        },
        {
          proposta_id: "33333333-3333-4333-8333-333333333333",
          estado: "aguardando",
          expira_em: new Date(Date.now() + 600_000).toISOString(),
          tipo: "cancelar",
          descricao: "Cancelar: Ida 12/11 · Nova",
        },
      ],
    });
  });
  await abrirAssistente(page);
  await page.getByLabel("Pedido para o assistente").fill("cancele a ida");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByText(/Essa proposta expirou/)).toBeVisible();
  // só o cartão vigente tem botões
  await expect(page.getByRole("button", { name: "Confirmar" })).toHaveCount(1);
  await page.getByRole("button", { name: "Confirmar" }).click();
  await expect(page.getByText(/Nenhum dado foi modificado/)).toBeVisible();
  await expect(page.getByText("Feito")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirmar" })).toHaveCount(0);
  expect(decisoes).toHaveLength(1);
});

test("Assistente: erro do servidor aparece e Cancelar recusa a proposta no servidor", async ({
  page,
}) => {
  await mockSupabase(page, { role: "atendente", hora: null });
  let chamadas = 0;
  await page.route("**/functions/v1/assistente", async (route) => {
    chamadas += 1;
    if (chamadas === 1) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: false,
          message: "O assistente atingiu o teto de gasto do mês (US$ 20).",
        }),
      });
    }
    if (route.request().postDataJSON().modo === "decidir") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          codigo: "RECUSADA",
          estado: "recusada",
          message: "Proposta recusada. Nada foi alterado.",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        texto: "Posso cancelar esta?",
        acoes: [
          {
            proposta_id: "44444444-4444-4444-8444-444444444444",
            estado: "aguardando",
            expira_em: new Date(Date.now() + 600_000).toISOString(),
            tipo: "cancelar",
            descricao: "Cancelar: Ida 12/11 · Maria",
            aviso: null,
          },
        ],
      }),
    });
  });

  await abrirAssistente(page);
  const campo = page.getByLabel("Pedido para o assistente");
  await campo.fill("cancele a ida da Maria");
  await campo.press("Enter");
  await expect(page.getByText(/teto de gasto do mês/)).toBeVisible();

  await campo.fill("cancele a ida da Maria");
  await campo.press("Enter");
  await expect(page.getByText("Cancelar: Ida 12/11 · Maria")).toBeVisible();
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText(/Nada foi alterado/)).toBeVisible();
  expect(chamadas).toBe(3);
});

test("Assistente pela Siri: gera a chave uma vez, mostra o endereço e apaga", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  let chaves = [
    {
      id: "chave-1",
      nome: "iPad",
      final: "a1b2",
      created_at: "2026-11-09T12:00:00Z",
      last_used_at: null,
    },
  ];
  await page.route("**/rest/v1/assistente_chaves**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(chaves) }),
  );
  await page.route("**/rest/v1/rpc/rpc_criar_chave_assistente", (route) => {
    chaves = [
      {
        id: "chave-2",
        nome: "iPhone",
        final: "9f9f",
        created_at: new Date().toISOString(),
        last_used_at: null,
      },
      ...chaves,
    ];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, id: "chave-2", chave: `ari_${"9f".repeat(20)}` }),
    });
  });
  await page.route("**/rest/v1/rpc/rpc_revogar_chave_assistente", (route) => {
    chaves = chaves.filter((c) => c.id !== "chave-1");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true }),
    });
  });

  await abrirAssistente(page);
  await page.getByRole("button", { name: /Usar pela Siri/ }).click();
  await expect(page.getByText(/iPad · …a1b2/)).toBeVisible();

  await page.getByRole("button", { name: "Gerar chave" }).click();
  await expect(
    page.getByText("Copie agora: ela não aparece de novo.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText(`ari_${"9f".repeat(20)}`)).toBeVisible();
  await expect(page.getByText(/functions\/v1\/assistente-voz/)).toBeVisible();
  await page.getByRole("button", { name: "Já copiei" }).click();
  await expect(page.getByText(`ari_${"9f".repeat(20)}`)).toHaveCount(0);

  await page.getByRole("button", { name: "Apagar chave iPad" }).click();
  await expect(page.getByText(/iPad · …a1b2/)).toHaveCount(0);
});
