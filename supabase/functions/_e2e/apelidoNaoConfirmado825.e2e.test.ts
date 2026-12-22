// Apelido de bairro não confirmado vira a pergunta "é X?" (issue #825). Dados inventados, sem rede e sem IA.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
const tabelas = (confirmado: boolean) => ({
  route_points: [{ id: "p1", code: "busca", name: "Em casa", direction: "ida", price: 90, display_order: 1 }],
  neighborhood_pricing: [{ neighborhood: "Cohatrac", price: 90 }],
  bairro_aliases: [{ apelido: "Estrada da Lagoa", bairro: "Cohatrac", confirmado }],
});

async function criar(confirmado: boolean, extra: Linha = {}) {
  usarBanco({ tabelas: tabelas(confirmado), rpc: { fn_vagas_para_o_bot: { capacity: 15, available: 15 } } });
  const prova = { agora: new Date("2026-12-10T12:00:00-03:00"), antesDe: "2026-12-10T12:00:00-03:00", acoes: [] as Linha[], turno: 1 };
  const ctx = {
    conversationId: "w1", telefone: "5598000000000", mensagemId: 1, hoje: "2026-12-10", semProvaPorCampo: true,
    escrita: { criou: false, alterou: false, cancelou: false, esperou: false },
    consultouReservas: false, transferiu: false, silencio: false, parar: false, prova,
    conversa: [{ quem: "cliente", texto: "uma passagem amanhã, me busca na Estrada da Lagoa", em: "2026-12-10T11:50:00-03:00" }],
  } as never;
  const args = { cliente_confirmou: true, contexto: [], provas: {}, data: "2026-12-11", direcao: "ida", ponto: "busca", quantidade: 1, bairro: "Estrada da Lagoa", ...extra };
  const r = (await executarFerramenta("criar_reserva", args, ctx)) as Linha;
  return { codigo: r.codigo ?? (r.ok ? "ok" : "erro"), bairro: prova.acoes[0]?.pickup_neighborhood };
}

Deno.test("#825 apelido NÃO confirmado pergunta 'é X?' em vez de gravar o bairro", async () => {
  assertEquals((await criar(false)).codigo, "BAIRRO_PARECIDO");
});

Deno.test("#825 apelido NÃO confirmado: com o sim do cliente, grava o bairro da tabela", async () => {
  assertEquals(await criar(false, { conferido_com_cliente: true }), { codigo: "ok", bairro: "Cohatrac" });
});

Deno.test("#825 apelido confirmado grava direto", async () => {
  assertEquals(await criar(true), { codigo: "ok", bairro: "Cohatrac" });
});
