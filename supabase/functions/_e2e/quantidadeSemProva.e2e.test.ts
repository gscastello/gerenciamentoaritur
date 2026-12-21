// 1 passagem é o padrão: não exige citação de quantidade; 2 ou mais exigem. Dados inventados, sem rede.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");

async function criar(quantidade: number, fala: string) {
  usarBanco({
    tabelas: { route_points: [{ id: "p1", code: "rodoviaria", name: "Rodoviária", direction: "ida", price: 60, display_order: 1 }] },
    rpc: { fn_vagas_para_o_bot: { capacity: 15, available: 15 } },
  });
  const prova = { agora: new Date("2026-12-10T12:00:00-03:00"), antesDe: null, acoes: [], turno: 1 };
  const frase = (f: string) => ({ frase: f });
  const r = await executarFerramenta("criar_reserva", {
    data: "2026-12-11", direcao: "ida", ponto: "rodoviaria", quantidade, desembarque: "", cliente_confirmou: true, contexto: [],
    provas: { dia: frase("amanhã"), sentido: frase("saindo da rodoviária"), embarque: frase("saindo da rodoviária") },
  }, {
    conversationId: "w1", telefone: "98900000001", mensagemId: 1, hoje: "2026-12-10",
    escrita: { criou: false, alterou: false, cancelou: false, esperou: false },
    consultouReservas: false, transferiu: false, silencio: false, parar: false, prova,
    conversa: [{ quem: "cliente", texto: fala, em: "2026-12-10T11:59:00-03:00" }],
  } as never) as { ok: boolean; codigo?: string };
  return { codigo: r.codigo ?? (r.ok ? "ok" : "erro"), gravou: prova.acoes.length };
}

Deno.test("1 passagem sem prova de quantidade grava", async () => {
  assertEquals(await criar(1, "quero ir amanhã saindo da rodoviária"), { codigo: "ok", gravou: 1 });
});

Deno.test("2 passagens sem prova de quantidade são recusadas", async () => {
  assertEquals(await criar(2, "quero 2 passagens amanhã saindo da rodoviária"), { codigo: "PROVA_SEM_FRASE", gravou: 0 });
});
