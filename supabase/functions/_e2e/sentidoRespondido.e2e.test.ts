// Depois do "Agendado ☑️" o bot perguntou o sentido e o cliente respondeu (Volta, sábado): uma leitura errada
// (Ida de domingo) não pode ser lançada. Dados inventados, sem IA (leitura guardada).
import { assertEquals } from "jsr:@std/assert@1";
import { URL_FALSA, usarBanco } from "./stubBanco.ts";

Deno.env.set("SUPABASE_URL", URL_FALSA);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "chave-falsa");
Deno.env.delete("ANTHROPIC_API_KEY");
Deno.env.delete("CHATWOOT_API_TOKEN");
const { simularAgendado } = await import("../_shared/rascunhoReserva.ts");
const { travarCusto } = await import("../_shared/semCusto.ts");
travarCusto(true);

const em = (hora: string) => new Date(`2026-03-12T${hora}:00-03:00`).toISOString(); // quinta; sábado = 14/03

const DA_CONVERSA = [["cliente", "Quero uma vaga"], ["equipe", "Agendado ☑️"], ["bot", "É Ida ou Volta?"], ["cliente", "Em Pirapemas de volta pra São Luís"], ["cliente", "a viagem é pra sábado"]];

async function lancaria(leitura: Record<string, unknown>, falas = DA_CONVERSA, tabelas: Record<string, Record<string, unknown>[]> = {}) {
  usarBanco({
    tabelas: {
      ...tabelas,
      route_points: [["busca", "ida"], ["outro", "ida"], ["pirapemas", "volta"]].map(([code, direction], i) => ({ id: code, code, name: code, direction, active: true, display_order: i })),
      bot_observations: falas.map(([author, content], i) => ({ author, content, created_at: em(`09:0${i}`), chatwoot_message_id: 100 + i })),
      bot_leituras_memo: [{ pedidos: [{ tipo: "passagem", quantidade: 1, ...leitura }], divergente: false }],
      customers: [{ id: "c1", name: "Cliente Exemplo", phone: "5598900000001" }],
    },
    rpc: {},
  });
  const r = await simularAgendado({ conversationId: null, chatwootConversationId: 1, mensagemId: 101, telefone: "5598900000001", marcaEm: em("09:30"), memoria: true });
  return r.planejadas.filter((p) => !p.pendencia).map((p) => `${p.direction} ${p.trip_date}`);
}

Deno.test("sentido respondido depois do Agendado: Ida de domingo não lança; a Volta de sábado lança", async () => {
  const ida = { data: "2026-03-15", direcao: "ida" };
  assertEquals(await lancaria({ ...ida, ponto: "busca" }), []);
  assertEquals(await lancaria({ ...ida, ponto: "busca", endereco: "Rua Exemplo", desembarque: "Pirapemas" }), []);
  assertEquals(await lancaria({ ...ida, ponto: "outro", endereco: "Em Pirapemas", desembarque: "São Luís" }), []);
  assertEquals(await lancaria({ data: "2026-03-14", direcao: "volta", ponto: "pirapemas", cidade_dita: "pirapemas", endereco: "Rua Exemplo", desembarque: "São Luís" }), ["volta 2026-03-14"]);
});

Deno.test("#808 IA lê o sentido sem nada na conversa que confirme: só com a chave ligada deixa de lançar", async () => {
  const falas = [["cliente", "quero uma vaga sábado"]];
  for (const [ativo, esperado] of [[false, ["ida 2026-03-14"]], [true, []]] as [boolean, string[]][]) {
    assertEquals(await lancaria({ data: "2026-03-14", direcao: "ida", ponto: "busca" }, falas, { settings: [{ key: "sentido_sem_prova", value: { ativo } }] }), esperado);
  }
  const ligada = { settings: [{ key: "sentido_sem_prova", value: { ativo: true } }] };
  const comDestino = { data: "2026-03-14", direcao: "ida", ponto: "busca", desembarque: "Pirapemas" };
  assertEquals(await lancaria(comDestino, [["cliente", "uma vaga sábado, fico em Pirapemas"]], ligada), ["ida 2026-03-14"]);
  assertEquals(await lancaria({ data: "2026-03-14", direcao: "ida", ponto: "busca" }, [["cliente", "quero uma vaga sábado"], ["cliente", "Ida"]], ligada), ["ida 2026-03-14"]);
});
