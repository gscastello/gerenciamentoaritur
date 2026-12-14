// supabase/functions/_e2e/revisorMomento.e2e.test.ts
//
// O parâmetro `momento` do revisor (issue #628: avaliar caso antigo) com banco e IA simulados. Sem ele, o revisor
// cancela e grava como antes; com ele, só devolve o que cancelaria e guarda a resposta do modelo. Dados inventados.
import { assert, assertEquals } from "jsr:@std/assert";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

type Pedido = { metodo: string; caminho: string; consulta: string; corpo: string };
let pedidos: Pedido[] = [];
let chamadasAoModelo = 0;
const memo: Record<string, unknown>[] = [];
const doBanco = globalThis.fetch;
globalThis.fetch = (async (entrada: Request | URL | string, init?: RequestInit) => {
  const req = new Request(entrada, init);
  const url = new URL(req.url);
  if (url.hostname === "api.anthropic.com") {
    chamadasAoModelo++;
    const input = { achados: [], cancelamentos: [{ reserva_id: "res-1", evidencia: FALA, intencao: "cancelar_tudo", certeza: "alta" }] };
    return Response.json({ content: [{ type: "tool_use", name: "registrar_revisao", input }], usage: { input_tokens: 1000, output_tokens: 100 } });
  }
  const corpo = req.method === "GET" || req.method === "HEAD" ? "" : await req.clone().text();
  pedidos.push({ metodo: req.method, caminho: url.pathname.replace("/rest/v1/", ""), consulta: decodeURIComponent(url.search), corpo });
  if (url.pathname.endsWith("/bot_leituras_memo") && req.method === "POST") memo.push(JSON.parse(corpo));
  return await doBanco(entrada, init);
}) as typeof fetch;

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.delete("CHATWOOT_API_TOKEN");
const { revisarCliente } = await import("../_shared/revisor.ts");
const { FERRAMENTA_DA_REVISAO } = await import("../_shared/revisaoPura.ts");
const { travarCusto } = await import("../_shared/semCusto.ts");
assertEquals(FERRAMENTA_DA_REVISAO.name, "registrar_revisao");

const FALA = "não vou mais, pode cancelar minha volta";
const EM = "2030-01-03T13:22:00.000Z";

function banco() {
  pedidos = [];
  chamadasAoModelo = 0;
  usarBanco({
    tabelas: {
      users: [{ id: "bot-1", name: "Bot WhatsApp" }],
      customers: [{ id: "cli-1", name: "Cliente Exemplo", phone: "5598900000001", bot_instructions: null }],
      whatsapp_conversations: [{ id: "conv-1", chatwoot_conversation_id: 1 }],
      bot_observations: [{ author: "cliente", content: FALA, created_at: EM }],
      reservations: [{
        id: "res-1",
        status: "cancelada",
        type: "passagem",
        quantity: 1,
        unit_price: 100,
        created_by: "bot-1",
        created_at: "2030-01-02T12:00:00.000Z",
        trip_id: "t-1",
        trips: { trip_date: "2030-01-05", direction: "volta" },
        route_points: { code: "pirapemas", name: "Pirapemas" },
      }],
      bot_leituras_memo: memo,
    },
    rpc: { fn_variantes_telefone: ["98900000001"] },
  });
}

const grava = (p: Pedido) => p.metodo !== "GET" && p.metodo !== "HEAD" && !p.caminho.startsWith("rpc/fn_") && p.caminho !== "rpc/rpc_endereco_de_costume";

Deno.test("sem momento: produção como antes (cancela, grava, nenhum corte por instante)", async () => {
  Deno.env.set("ANTHROPIC_API_KEY", "chave-falsa");
  banco();
  await revisarCliente("cli-1", "assinatura");
  assert(pedidos.some((p) => p.caminho === "rpc/rpc_cancel_reservation"));
  assert(pedidos.some((p) => p.caminho === "revisoes_reservas" && p.metodo === "POST"));
  assert(!pedidos.some((p) => p.caminho === "bot_leituras_memo"));
  assert(!pedidos.some((p) => /created_at=lt|cancelled_at|performed_at=lte|created_at=lte/.test(p.consulta)));
  assert(pedidos.some((p) => p.caminho === "reservations" && p.consulta.includes("status=in.(confirmada,pendente)")));
});

Deno.test("momento: devolve o que cancelaria, só grava a leitura e a segunda vez é de graça", async () => {
  Deno.env.set("ANTHROPIC_API_KEY", "chave-falsa");
  const esperado = [{ trip_date: "2030-01-05", direction: "volta", quantity: 1 }];

  // teste grátis sem leitura guardada: não chama o modelo nem grava
  travarCusto(true);
  banco();
  assertEquals((await revisarCliente("cli-1", "", { momento: { em: EM } })).resultado, "erro");
  assertEquals(chamadasAoModelo, 0);
  assertEquals(pedidos.filter(grava), []);

  travarCusto(false);
  banco();
  const pago: { cancelamentos?: unknown; custo?: number } = await revisarCliente("cli-1", "", { momento: { em: EM } });
  assertEquals(pago.cancelamentos, esperado);
  assertEquals(chamadasAoModelo, 1);
  assertEquals(pedidos.filter(grava).map((p) => p.caminho), ["bot_leituras_memo"]);
  assert(pedidos.some((p) => p.caminho === "bot_observations" && p.consulta.includes("created_at=lte.2030-01-03T13:22:30")));

  travarCusto(true);
  banco();
  const gratis: { cancelamentos?: unknown; custo?: number } = await revisarCliente("cli-1", "", { momento: { em: EM } });
  assertEquals(gratis.cancelamentos, esperado);
  assertEquals(gratis.custo, 0);
  assertEquals(chamadasAoModelo, 0);
  travarCusto(false);
  Deno.env.delete("ANTHROPIC_API_KEY");
});
