// Três pessoas em três endereços: nunca 3 passagens num endereço só; uma reserva de 1 para cada (dono, 21/12).
// Dados inventados, sem rede.
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
const { executarFerramenta } = await import("../_shared/agenteFerramentas.ts");

const falas = [
  "Tem vaga pra São Luís amanhã?",
  "São três vagas. O meu é na Travessa das Flores, 10, em Pirapemas",
  "Travessa do Sol. Tel.98900000002.",
  "Bairro São Francisco Rua Nova 9890000-0003",
];

Deno.test("3 endereços: recusa 3 numa reserva só e grava 3 reservas de 1", async () => {
  usarBanco({
    tabelas: { route_points: [{ id: "p1", code: "pirapemas", name: "Pirapemas", direction: "volta", price: 90, display_order: 1 }] },
    rpc: { fn_vagas_para_o_bot: { capacity: 15, available: 15 } },
  });
  const prova = { agora: new Date("2026-12-10T12:00:00-03:00"), antesDe: null, acoes: [] as { quantity: number }[], turno: 1 };
  const ctx = {
    conversationId: "w1", telefone: "98900000001", mensagemId: 1, hoje: "2026-12-10",
    escrita: { criou: false, alterou: false, cancelou: false, esperou: false },
    consultouReservas: false, transferiu: false, silencio: false, parar: false, prova,
    conversa: falas.map((texto, i) => ({ quem: "cliente", texto, em: `2026-12-10T11:5${i}:00-03:00` })),
  } as never;
  const criar = async (quantidade: number, embarque: string, enderecos: string[], telefone?: string) => {
    const f = (frase: string) => ({ frase });
    const r = await executarFerramenta("criar_reserva", {
      data: "2026-12-11", direcao: "volta", ponto: "pirapemas", quantidade, endereco_embarque: embarque,
      enderecos_dos_passageiros: enderecos, desembarque: "", cliente_confirmou: true, contexto: [],
      ...(telefone ? { telefone_passageiro: telefone } : {}),
      provas: { dia: f("amanhã"), sentido: f("pra São Luís"), quantidade: f("São três vagas"), embarque: f(embarque) },
    }, ctx) as { ok: boolean; codigo?: string };
    return r.codigo ?? (r.ok ? "ok" : "erro");
  };
  const meu = "Travessa das Flores, 10";
  assertEquals(await criar(3, meu, [meu, meu, meu]), "UMA_RESERVA_POR_ENDERECO");
  assertEquals(await criar(1, meu, []), "ok");
  assertEquals(await criar(1, "Travessa do Sol", [], "98900000002"), "ok");
  assertEquals(await criar(1, "Rua Nova", [], "9890000-0003"), "ok");
  assertEquals(prova.acoes.map((a) => a.quantity), [1, 1, 1]);
});
