// O contexto do cliente (issue #666) vai depois do ponto de cache; a parte fixa não muda. O que não muda na
// conversa tem ponto de cache próprio (issue #670).
// Rodar: deno test --allow-env supabase/functions/_e2e/contextoDoAtendente.e2e.test.ts
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { montarSistema } = await import("../_shared/agente.ts");

Deno.test("atendente: contexto depois da parte fixa; o bloco do cliente é o mesmo byte a byte entre mensagens", async () => {
  usarBanco({
    tabelas: {
      customers: [{ id: "c1", name: "Cliente A", phone: "98900000001" }],
      reservations: [
        { id: "r1", customer_id: "c1", status: "confirmada", quantity: 2, trip: { trip_date: "2099-01-02", direction: "ida" }, route_point: { name: "Retorno" } },
      ],
      payments: [],
    },
    rpc: {
      rpc_endereco_de_costume: { success: true },
      rpc_pedido_da_conversa: { success: true, pedido: null },
      rpc_ficha_do_cliente: { success: true, ficha: { costume: [], enderecos: [], marca_para: [] } },
      rpc_caderno_do_atendente: { success: true, licoes: [{ tipo: "situacao", titulo: "Encomenda", texto: "perguntar o que é" }] },
    },
  });
  const agora = new Date("2026-12-14T12:00:00Z");
  const historico = [{ quem: "cliente" as const, texto: "quero mandar uma encomenda", em: agora.toISOString() }];
  const ctx = {
    conversationId: "w1",
    telefone: "98900000001",
    mensagemId: 1,
    hoje: "2026-12-14",
    escrita: { criou: false, alterou: false, cancelou: false, esperou: false },
    consultouReservas: false,
    transferiu: false,
    silencio: false,
    parar: false,
    conversa: historico,
  };
  const sem = await montarSistema(agora, "98900000001");
  const com = await montarSistema(agora, "98900000001", { ctx, historico });
  assertEquals(com.system[0], sem.system[0]);
  assertStringIncludes(com.system[1].text, "2099-01-02");
  assertStringIncludes(com.system[2].text, "Encomenda: perguntar o que é");

  // outra mensagem, outra hora e uma pergunta nova: só o último bloco muda
  const depois = [...historico, { quem: "equipe" as const, texto: "O que é a encomenda?", em: "2026-12-14T12:01:00Z" }];
  const seguinte = await montarSistema(new Date("2026-12-14T12:03:00Z"), "98900000001", { ctx, historico: depois });
  assertEquals(seguinte.system.slice(0, 2), com.system.slice(0, 2));
  assertStringIncludes(seguinte.system[2].text, "O que é a encomenda?");
  assertStringIncludes(seguinte.system[2].text, "09:03");
  // 1 h antes de 5 min, e nada de ponto de cache no que muda (o quarto é o automático da conversa)
  assertEquals(seguinte.system.map((b) => b.cache_control), [{ type: "ephemeral", ttl: "1h" }, { type: "ephemeral" }, undefined]);
  assert(ctx.consultouReservas);
  assert(com.fontes.some((f) => f.includes("2099-01-02")));
});
