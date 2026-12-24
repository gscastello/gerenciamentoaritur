// Números de teste da equipe (issue #825). Dados inventados, sem rede e sem IA.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { numeroDeTeste, testeDentroDoTeto } = await import("../_shared/piloto.ts");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");
const { runWithBotContext } = await import("../_shared/botContext.ts");

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
const FALSO = "5598000000000";

Deno.test("#825 numeroDeTeste: na lista responde; fora da lista e lista ausente = ninguém", async () => {
  usarBanco({ tabelas: { settings: [{ key: "numeros_de_teste", value: { numeros: [FALSO] } }] }, rpc: {} });
  assertEquals([await numeroDeTeste(FALSO), await numeroDeTeste("5598111111111")], [true, false]);
  usarBanco({ tabelas: { settings: [] }, rpc: {} });
  assertEquals(await numeroDeTeste(FALSO), false);
});

Deno.test("#825 testeDentroDoTeto: respeita o teto de custo do dia e a parada do piloto", async () => {
  const cfg = (piloto: Linha) => ({ settings: [{ key: "bot_autonomia", value: { piloto } }] });
  usarBanco({ tabelas: { ...cfg({ teto_usd_dia: 1 }), bot_agente_uso: [{ custo_usd: 0.3 }] }, rpc: {} });
  assertEquals(await testeDentroDoTeto(), true);
  usarBanco({ tabelas: { ...cfg({ teto_usd_dia: 1 }), bot_agente_uso: [{ custo_usd: 0.6 }, { custo_usd: 0.5 }] }, rpc: {} });
  assertEquals(await testeDentroDoTeto(), false);
  usarBanco({ tabelas: { ...cfg({ teto_usd_dia: 1, parada: { motivo: "x" } }), bot_agente_uso: [] }, rpc: {} });
  assertEquals(await testeDentroDoTeto(), false);
});

async function esperar(testeEquipe: boolean | undefined) {
  let extra: Linha | undefined;
  usarBanco({
    tabelas: { users: [{ id: "bot", name: "Bot WhatsApp" }] },
    rpc: {
      fn_effective_attendance_mode: "ia",
      rpc_bot_criar_reserva: (corpo: Linha) => {
        extra = corpo.p_args?.p_extra_data;
        return { success: true, reservation_id: "r1" };
      },
    },
  });
  const ctx = { conversationId: "w1", telefone: FALSO, mensagemId: 1, hoje: "2030-01-01", escrita: { esperou: false } } as never;
  const args = { data: "2030-01-10", direcao: "ida", quantidade: 1, nome_cliente: "Teste" };
  await runWithBotContext(
    { chatwootConversationId: 1, conversationId: "w1", shadow: false, piloto: true, testeEquipe },
    () => executarFerramenta("entrar_na_lista_de_espera", args, ctx),
  );
  return extra;
}

Deno.test("#825 reserva de número de teste sai marcada (teste_equipe); a dos outros não muda", async () => {
  const teste = await esperar(true);
  assertEquals([teste?.origem, teste?.teste_equipe], ["agente", true]);
  const outro = await esperar(undefined);
  assertEquals([outro?.origem, outro !== undefined && "teste_equipe" in outro], ["agente", false]);
});

Deno.test("#841 lista de espera nunca manda preço 0 ao banco (p_unit_price nulo, sem R$ 0)", async () => {
  let args: Linha | undefined;
  usarBanco({
    tabelas: { users: [{ id: "bot", name: "Bot WhatsApp" }] },
    rpc: {
      fn_effective_attendance_mode: "ia",
      rpc_bot_criar_reserva: (corpo: Linha) => {
        args = corpo.p_args;
        return { success: true, reservation_id: "r1" };
      },
    },
  });
  const ctx = { conversationId: "w1", telefone: FALSO, mensagemId: 1, hoje: "2030-01-01", escrita: { esperou: false } } as never;
  await runWithBotContext(
    { chatwootConversationId: 1, conversationId: "w1", shadow: false, piloto: true },
    () => executarFerramenta("entrar_na_lista_de_espera", { data: "2030-01-10", direcao: "ida", quantidade: 1, nome_cliente: "Teste" }, ctx),
  );
  assertEquals([args?.p_status, args?.p_unit_price], ["espera", null]);
});
