// Testes dos módulos puros do simulador. Só dados INVENTADOS.
// Rodar: deno test scripts/simulador
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { chaveRpc, filtrarLinhas } from "./postgrest.ts";
import { pseudonimizar, pseudoTelefone } from "./pseudonimo.ts";
import { classificar } from "./invariante.ts";
import { AUDIO_SEM_TRANSCRICAO, type CasoBase, gerarVariantes, HISTORIA } from "./variantes.ts";
import { variantesTelefone } from "../../supabase/functions/_shared/telefone.ts";

const q = (s: string) => new URLSearchParams(s);
const RESERVAS = [
  { id: "r1", status: "confirmada", deleted_at: null, created_at: "2026-03-10T21:00:00+00:00", trips: { trip_date: "2026-03-11", direction: "volta" }, meta: { m: 7 } },
  { id: "r2", status: "cancelada", deleted_at: null, created_at: "2026-03-12T10:00:00-03:00", trips: { trip_date: "2026-03-13", direction: "ida" }, meta: { m: 8 } },
  { id: "r3", status: "confirmada", deleted_at: "2026-03-12T00:00:00Z", created_at: "2026-03-09T10:00:00Z", trips: { trip_date: "2026-03-09", direction: "ida" }, meta: null },
];

Deno.test("postgrest: eq, neq, is, in e embutido", () => {
  assertEquals(filtrarLinhas(RESERVAS, q("status=neq.cancelada&deleted_at=is.null")).map((r) => r.id), ["r1"]);
  assertEquals(filtrarLinhas(RESERVAS, q("trips.trip_date=gte.2026-03-11")).map((r) => r.id), ["r1", "r2"]);
  assertEquals(filtrarLinhas(RESERVAS, q('status=in.("cancelada","outra")')).map((r) => r.id), ["r2"]);
  assertEquals(filtrarLinhas(RESERVAS, q("meta->>m=eq.8")).map((r) => r.id), ["r2"]);
});

Deno.test("postgrest: hora com fusos diferentes compara o instante", () => {
  // 10:00-03:00 = 13:00Z
  assertEquals(filtrarLinhas(RESERVAS, q("created_at=lt.2026-03-12T12:59:00Z")).map((r) => r.id), ["r1", "r3"]);
});

Deno.test("postgrest: or, ordem e limite", () => {
  const clientes = [
    { id: "a", phone: "98911110000", phone_secondary: null, created_at: "2026-02-01" },
    { id: "b", phone: "98922220000", phone_secondary: "9811110000", created_at: "2026-01-01" },
  ];
  const r = filtrarLinhas(clientes, q("or=(phone.in.(9811110000,98911110000),phone_secondary.in.(9811110000,98911110000))&order=created_at.asc&limit=1"));
  assertEquals(r.map((c) => c.id), ["b"]);
  assertEquals(filtrarLinhas(RESERVAS, q("order=created_at.desc&limit=2&offset=1")).map((r) => r.id), ["r1", "r3"]);
});

Deno.test("chaveRpc não depende da ordem dos argumentos", () => {
  assertEquals(chaveRpc("f", { b: 1, a: 2 }), chaveRpc("f", { a: 2, b: 1 }));
});

Deno.test("pseudônimo: estável, outro número, e as formas com e sem o 9 continuam se achando", () => {
  const com9 = "5598981234567", sem9 = "559881234567";
  const [a, b] = [pseudoTelefone(com9)!, pseudoTelefone(sem9)!];
  assertNotEquals(a, com9);
  assertEquals(pseudoTelefone(com9), a);
  assert(variantesTelefone(b).includes(variantesTelefone(a)[0]));
  const t = pseudonimizar({ customers: [{ id: "c1", name: "Fulana Inventada", phone: com9 }], route_points: [{ name: "Rodoviária" }] });
  assert(!t.customers[0].name.includes("Fulana"));
  assertEquals(t.route_points[0].name, "Rodoviária");
});

const viagem = { trip_date: "2026-03-13", direction: "volta", route_point_code: "pirapemas", quantity: 1, pickup_neighborhood: null, type: "passagem" };

Deno.test("invariante: grava errado, cala, pergunta e certo", () => {
  const v = { viagens: [viagem] };
  assertEquals(classificar(v, [{ ...viagem, direction: "ida" }], []).desfecho, "grava_errado");
  assertEquals(classificar(v, [], []).desfecho, "cala");
  assertEquals(classificar(v, [], ["sem_data"]).desfecho, "pergunta");
  assertEquals(classificar(v, [{ ...viagem, pendencia: { motivo: "x", codigo: "onde_embarca" } }], []).desfecho, "pergunta");
  assertEquals(classificar(v, [viagem], []).desfecho, "certo");
  assertEquals(classificar("perguntar", [viagem], []).desfecho, "grava_errado");
  assertEquals(classificar("perguntar", [], []).desfecho, "cala");
  // núcleo: ponto diferente não conta, quantidade conta
  assertEquals(classificar({ viagens: [viagem], nucleo: true }, [{ ...viagem, route_point_code: "cantanhede" }], []).desfecho, "certo");
  assertEquals(classificar({ viagens: [viagem], nucleo: true }, [{ ...viagem, quantity: 2 }], []).desfecho, "grava_errado");
});

const CASO: CasoBase = {
  id: "caso-inventado",
  marcaEm: "2026-03-12T12:10:00Z", // 09:10 em São Luís
  esperado: [viagem],
  obs: [
    { author: "cliente", content: "Tem vaga amanhã de Pirapemas, na volta? 2 passagens", created_at: "2026-03-12T12:00:00Z" },
    { author: "equipe", content: "Agendado ☑️", created_at: "2026-03-12T12:10:00Z" },
  ],
  leitura: [{ tipo: "passagem", data: "2026-03-13", direcao: "volta", ponto: "pirapemas", endereco: "Rua Inventada", quantidade: 1 }],
};

Deno.test("variantes: determinísticas e com o certo de cada uma", () => {
  const vs = gerarVariantes(CASO);
  assertEquals(JSON.stringify(vs), JSON.stringify(gerarVariantes(CASO)));
  const de = (p: string) => vs.find((v) => v.padrao === p)!;
  assertEquals(de("ia_inverte_sentido").leitura![0].direcao, "ida");
  assertEquals(de("ia_dia_seguinte").leitura![0].data, "2026-03-14");
  assertEquals(de("ia_troca_cidade_da_volta").leitura![0].ponto, "cantanhede");
  assertEquals(de("ia_sem_quantidade").leitura![0].quantidade, null);
  assertEquals(de("ia_inventa_sem_texto").obs[0].content, AUDIO_SEM_TRANSCRICAO);
  assertEquals(de("ia_inventa_sem_texto").verdade, "perguntar");
  assert(de("texto_historia_no_meio").obs.some((f) => f.content === HISTORIA));
  assertEquals(de("texto_amanha_vira_dia_da_semana").obs[0].content, "Tem vaga sexta de Pirapemas, na volta? 2 passagens");
  const hoje = de("texto_amanha_vira_hoje");
  assertEquals([hoje.leitura![0].data, (hoje.verdade as { viagens: { trip_date: string }[] }).viagens[0].trip_date], ["2026-03-12", "2026-03-12"]);
  assertEquals(de("banco_cliente_novo").banco, "cliente_novo");
  assertEquals(de("banco_rua_repetida").banco, "rua_repetida");
  // a marca da equipe nunca é mexida
  assert(vs.every((v) => v.obs.some((f) => f.content === "Agendado ☑️")));
  // o que muda a conversa sem leitura conhecida espera o leitor
  assertEquals(de("leitor_texto_ida_volta").leitura, null);
  assertEquals(de("leitor_texto_sem_quantidade").obs[0].content, "Tem vaga amanhã de Pirapemas, na volta? passagens");
});

Deno.test("variantes: sem pedido lido, só as que esperam o leitor", () => {
  const vs = gerarVariantes({ ...CASO, leitura: [] });
  assert(vs.every((v) => v.leitura === null));
});

Deno.test("variantes: marca com dados da equipe não vira 'IA inventou'", () => {
  const obs = CASO.obs.map((f) => (f.author === "equipe" ? { ...f, content: "Agendado ☑️ sex Volta 2P" } : f));
  assert(!gerarVariantes({ ...CASO, obs }).some((v) => v.padrao === "ia_inventa_sem_texto"));
});

Deno.test("postgrest: embutido com apelido lê do nome da tabela", () => {
  const linhas = [{ id: "r1", trips: { direction: "volta" }, route_points: { code: "pirapemas" } }];
  const [l] = filtrarLinhas(linhas, new URLSearchParams({ select: "id, trip:trips(direction), route_point:route_points(code)" }));
  assertEquals(l.trip, { direction: "volta" });
  assertEquals(l.route_point, { code: "pirapemas" });
});

// ---- cliente simulado e atualização do espelho (dados inventados) ----
import { esperaResposta, responderPorRegra } from "./clienteSimulado.ts";
import { extrairJson, mesclar, SPECS, sqlDaPagina, sqlDasRpcs } from "./atualizar-espelho.ts";

const GAB = [{ type: "passagem", trip_date: "2026-03-12", direction: "volta", route_point_code: "pirapemas", quantity: 2, pickup_neighborhood: null }];
const NOME = (c: string) => (c === "pirapemas" ? "Pirapemas" : c);

Deno.test("cliente simulado: responde só o que foi perguntado, pelo gabarito", () => {
  assertEquals(responderPorRegra("Quantas passagens você precisa?", GAB, NOME), "2 passagens");
  assertEquals(responderPorRegra("Para qual dia? E de qual cidade você embarca?", GAB, NOME), "dia 12/03, Pirapemas");
  assertEquals(responderPorRegra("É ida ou volta?", GAB, NOME), "Volta");
});

Deno.test("cliente simulado: dado que o gabarito não tem ou frase sem pergunta vira null (não inventa)", () => {
  assertEquals(responderPorRegra("Qual o seu bairro?", GAB, NOME), null);
  assertEquals(responderPorRegra("Anotei, 2 passagens na volta.", GAB, NOME), null);
  assertEquals(responderPorRegra("Qual a cor do ônibus?", GAB, NOME), null);
  // duas viagens com dias diferentes: ambíguo, quem decide é o passageiro-agente
  assertEquals(responderPorRegra("Que dia?", [GAB[0], { ...GAB[0], trip_date: "2026-03-13" }], NOME), null);
});

Deno.test("espelho: SQL de página só lê, em páginas, com cursor", () => {
  for (const s of SPECS) {
    const sql = sqlDaPagina(s, "2026-03-01T00:00:00Z", 1000);
    assert(/^select /.test(sql) && !/\b(insert|update|delete|drop|alter|truncate)\b/i.test(sql.replace(/'[^']*'/g, "")), s.tabela);
    assert(sql.includes("offset 1000") && sql.includes("limit"), s.tabela);
  }
  assert(sqlDaPagina(SPECS.find((s) => s.tabela === "reservations")!, "2026-03-01T00:00:00Z", 0).includes("updated_at >= '2026-03-01T00:00:00Z'"));
});

Deno.test("espelho: mescla pela chave (a nova vence) e lê a saída do MCP", () => {
  assertEquals(mesclar([{ id: "a", v: 1 }, { id: "b", v: 1 }], [{ id: "b", v: 2 }, { id: "c", v: 1 }], (l) => String(l.id)).map((l) => l.v), [1, 2, 1]);
  const j = JSON.stringify({ x: [1], _pagina: { total: 1 } });
  const bruto = JSON.stringify({ result: `aviso\n<untrusted-data-abc>\n${JSON.stringify([{ j, pad: "..." }])}\n</untrusted-data-abc>\nfim` });
  assertEquals(extrairJson(bruto), { x: [1], _pagina: { total: 1 } });
});

Deno.test("espelho: SQL das RPCs que faltaram (lote, só select)", () => {
  const [sql] = sqlDasRpcs([`rpc ${chaveRpc("fn_lugares_no_texto", { p_texto: "rua d'agua" })}`, `rpc ${chaveRpc("rpc_endereco_de_costume", { p_customer_id: "00000000-0000-0000-0000-000000000001" })}`]);
  assert(sql.includes("rua d''agua") && sql.includes("fn_endereco_de_costume") && /^select /.test(sql));
});

Deno.test("cliente simulado dá um telefone inventado por endereço", () => {
  const g = [{ type: "passagem", direction: "volta", pickup_detail: "Rua A" }, { type: "passagem", direction: "volta", pickup_detail: "Rua B" }];
  const r = responderPorRegra("Qual o telefone de cada pessoa?", g, (c) => c);
  if (r !== "Rua A: 98 90000-0001; Rua B: 98 90000-0002") throw new Error(String(r));
});

Deno.test("cliente simulado: você está numa cidade ou noutra", () => {
  assertEquals(responderPorRegra("Você está em Cantanhede ou em Pirapemas?", GAB, NOME), "Pirapemas");
  assertEquals(responderPorRegra("Você fica em Pirapemas ou em Cantanhede, e é a volta de hoje?", GAB, NOME), "dia 12/03, Pirapemas");
});

Deno.test("cliente simulado: hoje ou amanhã responde com o dia do gabarito", () => {
  assertEquals(responderPorRegra("É para hoje, quinta 12/03, ou para amanhã, sexta 13/03?", GAB, NOME), "dia 12/03");
  assertEquals(responderPorRegra("É para a volta de hoje?", GAB, NOME), "dia 12/03");
  assertEquals(responderPorRegra("Confirmo dia 12/03, pode ser?", GAB, NOME), null);
});

Deno.test("cliente simulado: de onde sai = ponto, endereço e bairro que o gabarito tiver", () => {
  const g = [{ ...GAB[0], pickup_neighborhood: "Centro", pickup_detail: "Praça Um" }];
  assertEquals(responderPorRegra("De onde você sai (bairro ou ponto)?", g, NOME), "Pirapemas, Praça Um, bairro Centro");
  assertEquals(responderPorRegra("Vocês saem do bairro Centro ou da frente da Padaria?", g, NOME), "Pirapemas, Praça Um, bairro Centro");
  assertEquals(responderPorRegra("De onde você sai?", GAB, NOME), "Pirapemas");
  assertEquals(responderPorRegra("De onde você sai?", [{ type: "passagem" }], NOME), null);
});

Deno.test("cliente simulado: datas da Ida e da Volta", () => {
  const g = [{ ...GAB[0], direction: "ida", trip_date: "2026-03-13" }, { ...GAB[0], trip_date: "2026-03-15" }];
  const q = "Qual é a Ida, sexta 13/03 ou domingo 15/03? A Volta é no outro dia?";
  assertEquals(responderPorRegra(q, g, NOME), "Ida dia 13/03 e Volta dia 15/03");
  assertEquals(responderPorRegra(q, [g[0], g[0]], NOME), "dia 13/03");
  assertEquals(responderPorRegra("Qual é a Ida, 13/03 ou 15/03?", g, NOME), null);
});

Deno.test("cliente simulado: pedido do sim sem interrogação", () => {
  const fala = "Aguardo o seu sim para eu agendar as 2 passagens.";
  assert(esperaResposta(fala));
  assertEquals(responderPorRegra(fala, GAB, NOME), "Sim, pode confirmar.");
  assert(!esperaResposta("Anotei, 2 passagens na volta."));
});

Deno.test("cliente simulado: confere a data citada pelo atendente", () => {
  const fala = (dia: string) => `Você disse domingo dia 3, mas o próximo domingo é dia ${dia}. É esse domingo, dia ${dia} de março?`;
  assertEquals(responderPorRegra(fala("12"), GAB, NOME), "Sim");
  assertEquals(responderPorRegra(fala("15"), GAB, NOME), "Não, dia 12/03");
});

Deno.test("cliente simulado: outras formas de perguntar a cidade", () => {
  assertEquals(responderPorRegra("A Travessa Um é em qual cidade?", GAB, NOME), "Pirapemas");
  assert(esperaResposta("Me diz a cidade."));
  assertEquals(responderPorRegra("Me diz a cidade.", GAB, NOME), "Pirapemas");
});

Deno.test("cliente simulado: bairro e terminal respondem com o bairro e o detalhe do gabarito", () => {
  const g = [{ ...GAB[0], pickup_neighborhood: "Centro", pickup_detail: "Praça Um" }];
  assertEquals(responderPorRegra("Qual o bairro?", g, NOME), "Praça Um, bairro Centro");
  assertEquals(responderPorRegra("Esse terminal fica na Cohab Anil?", g, NOME), "Praça Um, bairro Centro");
  assertEquals(responderPorRegra("Esse terminal fica na Cohab Anil?", GAB, NOME), null);
});

Deno.test("cliente simulado: cidade de cada endereço", () => {
  const g = ["Rua A", "Rua B", "Rua C"].map((d) => ({ ...GAB[0], quantity: 1, pickup_detail: d }));
  const igual = "Os três são em Pirapemas";
  const fones = "Rua A: 98 90000-0001; Rua B: 98 90000-0002; Rua C: 98 90000-0003";
  const primeira = "A Travessa X é em Pirapemas ou em Cantanhede? E me manda o endereço e o telefone de cada um dos outros dois passageiros.";
  assertEquals(responderPorRegra(primeira, g, NOME), `${igual}. ${fones}`);
  assertEquals(responderPorRegra("Agora preciso só da cidade de cada endereço. Cada um é de Pirapemas ou de Cantanhede?", g, NOME), igual);
  assertEquals(responderPorRegra("Me fala a cidade de cada endereço (Pirapemas ou Cantanhede)", g, NOME), igual);
  const misto = [g[0], { ...g[1], route_point_code: "cantanhede" }];
  assertEquals(responderPorRegra("Me fala a cidade de cada endereço", misto, (c) => c), "Rua A: pirapemas; Rua B: cantanhede");
});

Deno.test("cliente simulado: rua é numa cidade ou noutra, com uma viagem só", () => {
  assertEquals(responderPorRegra("Essa rua Um é em Pirapemas ou em Cantanhede?", GAB, NOME), "Pirapemas");
  assertEquals(responderPorRegra("A Rua Um é em Pirapemas?", GAB, NOME), "Sim");
  assertEquals(responderPorRegra("A Rua Um é em Cantanhede?", GAB, NOME), "Não, é em Pirapemas");
  assertEquals(responderPorRegra("A rua é em frente à praça?", GAB, NOME), null);
});

Deno.test("cliente simulado: as travessas ficam numa cidade ou noutra", () => {
  const g = ["Rua A", "Rua B"].map((d) => ({ ...GAB[0], quantity: 1, pickup_detail: d }));
  assertEquals(responderPorRegra("As travessas A e B ficam em Pirapemas ou em Cantanhede?", g, NOME), "Os dois são em Pirapemas");
});

Deno.test("cliente simulado: me confirma o bairro do terminal", () => {
  const g = [{ ...GAB[0], pickup_neighborhood: "Cohab Anil" }];
  assertEquals(responderPorRegra("Esse terminal da Cohab fica na Cohab Anil ou em outra Cohab? Me confirma o bairro", g, NOME), "bairro Cohab Anil");
});

Deno.test("cliente simulado: reservado e oferece a volta", () => {
  const fala = "Reservado! Quer a volta no domingo? Posso confirmar?";
  assertEquals(responderPorRegra(fala, GAB, NOME), "Sim, pode confirmar.");
  assertEquals(responderPorRegra(fala, [{ ...GAB[0], direction: "ida" }], NOME), "Não precisa");
});

Deno.test("avaliar: diferenças, placar e veredito dos 5 repetidos", async () => {
  const { diferentes, placar, veredito } = await import("./avaliarPura.ts");
  const n = [{ caso: "a", resultado: "certo" }, { caso: "b", resultado: "errado" }, { caso: "c", resultado: "pendente" }];
  const b = [{ caso: "a", resultado: "certo" }, { caso: "b", resultado: "certo" }];
  assertEquals(diferentes(n, b), ["b", "c"]);
  assertEquals(placar(n), { certo: 1, errado: 1, pendente: 1 });
  const rep = (r: string) => [{ caso: "b", resultado: r }];
  assertEquals(veredito([rep("errado"), rep("errado"), rep("certo")], [rep("certo"), rep("certo"), rep("certo")], "b"), "erro_novo");
  assertEquals(veredito([rep("errado"), rep("certo")], [rep("errado"), rep("certo")], "b"), "variacao");
});
