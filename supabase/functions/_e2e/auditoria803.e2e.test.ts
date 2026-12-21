// Falhas da auditoria (issue #803). Dados inventados, sem rede.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { conversaDoCliente } = await import("../_shared/revisor.ts");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");
const { whatsappService } = await import("../_shared/whatsappService.ts");

Deno.test("revisor lê as 200 mensagens mais recentes, em ordem cronológica", async () => {
  const obs = Array.from({ length: 250 }, (_, i) => ({ author: "cliente", content: `msg ${i}`, created_at: new Date(Date.UTC(2030, 0, 1, 0, i)).toISOString() }));
  usarBanco({ tabelas: { whatsapp_conversations: [{ id: "w1", chatwoot_conversation_id: 1 }], bot_observations: obs }, rpc: {} });
  const { falas } = await conversaDoCliente("98900000001", "2030-01-01T00:00:00Z");
  assertEquals([falas.length, falas[0].texto, falas.at(-1)?.texto], [200, "msg 50", "msg 249"]);
});

Deno.test("lista de espera passa pela trava do banco e não diz que entrou quando bloqueada", async () => {
  let enviado: { p_args?: { p_status?: string; p_extra_data?: { origem?: string } } } = {};
  usarBanco({
    tabelas: { users: [{ id: "bot", name: "Bot WhatsApp" }] },
    rpc: {
      fn_effective_attendance_mode: "ia",
      rpc_bot_criar_reserva: (corpo: typeof enviado) => {
        enviado = corpo;
        return { success: false, code: "BOT_NAO_PODE_AGIR", message: "equipe" };
      },
    },
  });
  const ctx = { conversationId: "w1", telefone: "98900000001", mensagemId: 1, hoje: "2030-01-01", escrita: { esperou: false } } as never;
  const r = await executarFerramenta("entrar_na_lista_de_espera", { data: "2030-01-10", direcao: "ida", quantidade: 1, nome_cliente: "Teste" }, ctx) as { codigo?: string };
  assertEquals([r.codigo, enviado.p_args?.p_status, enviado.p_args?.p_extra_data?.origem], ["BOT_BLOQUEADO", "espera", "agente"]);
});

Deno.test("completar nome não grava em atendimento humano", async () => {
  usarBanco({ tabelas: {}, rpc: { fn_effective_attendance_mode: "humano" } });
  const erro = await whatsappService.completarNomeDoCliente("w1", "r1", "c1", "Nome Teste").catch((e) => e.code);
  assertEquals(erro, "HUMAN_MODE_ACTIVE");
});
