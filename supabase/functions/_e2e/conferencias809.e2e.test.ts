// Ferramentas do atendente com as conferências do issue #809. Dados inventados, sem rede e sem IA.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");

// deno-lint-ignore no-explicit-any
type Linha = Record<string, any>;
const tabelas = (extra: Record<string, Linha[]> = {}) => ({
  route_points: [
    { id: "p1", code: "busca", name: "Em casa", direction: "ida", price: 90, display_order: 1 },
    { id: "p2", code: "retorno", name: "Retorno", direction: "ida", price: 90, display_order: 2 },
  ],
  neighborhood_pricing: [{ neighborhood: "Cohatrac", price: 90 }],
  ...extra,
});

async function chamar(nome: string, args: Linha, falas: string[], banco: Record<string, Linha[]>) {
  usarBanco({ tabelas: banco, rpc: { fn_vagas_para_o_bot: { capacity: 15, available: 15 } } });
  const prova = { agora: new Date("2026-12-10T12:00:00-03:00"), antesDe: "2026-12-10T12:00:00-03:00", acoes: [] as Linha[], turno: 1 };
  const ctx = {
    conversationId: "w1", telefone: "98900000001", mensagemId: 1, hoje: "2026-12-10", semProvaPorCampo: true,
    escrita: { criou: false, alterou: false, cancelou: false, esperou: false },
    consultouReservas: false, transferiu: false, silencio: false, parar: false, prova,
    conversa: falas.map((texto, i) => ({ quem: "cliente", texto, em: `2026-12-10T11:5${i}:00-03:00` })),
  } as never;
  const r = await executarFerramenta(nome, { cliente_confirmou: true, contexto: [], provas: {}, ...args }, ctx) as Linha;
  return { codigo: r.codigo ?? (r.ok ? "ok" : "erro"), erro: String(r.erro ?? ""), acoes: prova.acoes };
}

const criar = (extra: Linha) => ({ data: "2026-12-11", direcao: "ida", ponto: "busca", quantidade: 1, bairro: "Cohatrac", ...extra });

Deno.test("#809 bairro só parecido vira a pergunta 'é X?'; confirmado, grava com o nome da tabela", async () => {
  const falas = ["uma passagem amanhã, me busca no Cohatrc"];
  const r = await chamar("criar_reserva", criar({ bairro: "Cohatrc" }), falas, tabelas());
  assertEquals(r.codigo, "BAIRRO_PARECIDO");
  assertEquals(r.erro.includes('é "Cohatrac"?'), true);
  const sim = await chamar("criar_reserva", criar({ bairro: "Cohatrc", conferido_com_cliente: true }), falas, tabelas());
  assertEquals([sim.codigo, sim.acoes[0]?.pickup_neighborhood], ["ok", "Cohatrac"]);
});

Deno.test("#809 desembarque escrito e não lido é completado, sem travar", async () => {
  const r = await chamar("criar_reserva", criar({}), ["uma passagem amanhã pra Cantanhede, no Cohatrac"], tabelas());
  assertEquals([r.codigo, r.acoes[0]?.dropoff_location], ["ok", "Cantanhede"]);
});

Deno.test("#809 lugar que é parada e bairro (Tirirical) pergunta qual dos dois", async () => {
  const banco = tabelas({ neighborhood_pricing: [{ neighborhood: "Tirirical", price: 90 }] });
  const r = await chamar("criar_reserva", criar({ bairro: "Tirirical" }), ["uma passagem amanhã no Tirirical"], banco);
  assertEquals(r.codigo, "PONTO_A_CONFERIR");
});

Deno.test("#809 cliente diz que já tinha reserva: não duplica", async () => {
  const reserva = { id: "r1", status: "confirmada", quantity: 1, trip: { trip_date: "2026-12-11", direction: "ida" }, created_at: "2026-12-01T00:00:00Z" };
  const banco = tabelas({ customers: [{ id: "c1", name: "Fulano Exemplo", phone: "98900000001", created_at: "2026-12-01T00:00:00Z" }], reservations: [reserva] });
  const r = await chamar("criar_reserva", criar({}), ["eu já tinha reservado pra amanhã, me busca no Cohatrac"], banco);
  assertEquals(r.codigo, "JA_TEM_RESERVA");
});

Deno.test("#809 reserva irmã: mesmo nome completo noutro número pergunta sem mostrar dados", async () => {
  const irma = { status: "confirmada", trips: { trip_date: "2026-12-11", direction: "ida" }, customers: { name: "Fulano Exemplo", phone: "98988888888" } };
  const banco = tabelas({ reservations: [irma] });
  const r = await chamar("criar_reserva", criar({ nome_cliente: "Fulano Exemplo" }), ["Fulano Exemplo, uma passagem amanhã no Cohatrac"], banco);
  assertEquals(r.codigo, "RESERVA_PARECIDA");
  assertEquals(r.erro.includes("98988888888"), false);
});

Deno.test("#809 cancelar com duas reservas sem dizer qual pergunta", async () => {
  const reserva = (id: string, dia: string) => ({ id, status: "confirmada", quantity: 1, trip: { trip_date: dia, direction: "ida" }, created_at: "2026-12-01T00:00:00Z" });
  const banco = tabelas({
    customers: [{ id: "c1", name: "Fulano Exemplo", phone: "98900000001", created_at: "2026-12-01T00:00:00Z" }],
    reservations: [reserva("r1", "2026-12-11"), reserva("r2", "2026-12-14")],
  });
  assertEquals((await chamar("cancelar_reserva", { reserva_id: "r1", evidencia: "não vou mais" }, ["não vou mais"], banco)).codigo, "QUAL_RESERVA");
  assertEquals((await chamar("cancelar_reserva", { reserva_id: "r1", evidencia: "não vou mais na sexta" }, ["não vou mais na sexta"], banco)).codigo, "ok");
});
