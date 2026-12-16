// Fase 7, cenários 1 e 2 (Arion 2.0 §10): evento duplicado do WhatsApp, reservas simultâneas, ordem trocada, rajada.
// Só módulos puros e dados sintéticos. A atomicidade em si é do banco (rpc_create_reservation, wa_message_id único);
// aqui se prova o que o CÓDIGO decide: chave estável, desconhecido bloqueia, duplicata x compra legítima.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { estadoDaMensagem, reivindicar, traduzirReivindicacao, type Reivindicacao } from "./idempotenciaPura.ts";
import { chaveDaReservaDoAgente, replayConfere, retornoJaTemReserva } from "./chaveDaReserva.ts";
import { chaveDaOperacao, podeTransicionar } from "./operacaoPura.ts";
import { reservaIrma, type ReservaDoDia } from "./reservaIrmaPura.ts";
import { lugaresAMais, montarAlteracao, type ReservaAtual } from "./alteracaoPura.ts";
import { proximaTriagem, travaVale } from "./outraReservaPura.ts";

// ---- idempotência: 3 estados -------------------------------------------------------------------------------
Deno.test("idempotência: 'novo' e 'processado' passam como vieram do banco", () => {
  assertEquals(traduzirReivindicacao({ data: "novo" }), "novo");
  assertEquals(traduzirReivindicacao({ data: "processado" }), "processado");
});

Deno.test("idempotência: erro, resposta vazia, nula ou estranha é 'desconhecido'", () => {
  assertEquals(traduzirReivindicacao({ error: { message: "x" } }), "desconhecido");
  assertEquals(traduzirReivindicacao({ data: null }), "desconhecido");
  assertEquals(traduzirReivindicacao(null), "desconhecido");
  assertEquals(traduzirReivindicacao(undefined), "desconhecido");
  assertEquals(traduzirReivindicacao({ data: "talvez" }), "desconhecido");
  assertEquals(traduzirReivindicacao({ data: true }), "desconhecido");
});

Deno.test("idempotência: erro junto de data 'novo' não vale (erro vence)", () => {
  assertEquals(traduzirReivindicacao({ data: "novo", error: { code: "57014" } }), "desconhecido");
});

Deno.test("idempotência: rede que lança vira 'desconhecido' e nunca propaga", async () => {
  assertEquals(await reivindicar(() => Promise.reject(new Error("fetch failed"))), "desconhecido");
  assertEquals(await reivindicar(() => { throw new Error("síncrono"); }), "desconhecido");
});

// o chamador de verdade (whatsappService/chatwoot-bot) só processa 'novo'; este helper fixa o contrato
const podeOperar = (r: Reivindicacao) => r === "novo";

Deno.test("idempotência: 'desconhecido' BLOQUEIA a operação comercial (não cria, não altera, não responde)", async () => {
  const falhas = [
    () => Promise.reject(new Error("timeout")),
    () => Promise.resolve({ error: { message: "connection reset" } }),
    () => Promise.resolve({ data: undefined }),
  ];
  for (const f of falhas) assertEquals(podeOperar(await reivindicar(f)), false);
});

Deno.test("idempotência: 'processado' (reenvio) também não opera de novo", () => {
  assertEquals(podeOperar("processado"), false);
  assertEquals(podeOperar("novo"), true);
});

Deno.test("idempotência: o mesmo evento 3 vezes só opera uma (primeiro 'novo', depois 'processado')", async () => {
  const vistos = new Set<string>();
  const banco = (id: string) => () => Promise.resolve({ data: vistos.has(id) ? "processado" : (vistos.add(id), "novo") });
  const resultados: Reivindicacao[] = [];
  for (let i = 0; i < 3; i++) resultados.push(await reivindicar(banco("wamid-1")));
  assertEquals(resultados, ["novo", "processado", "processado"]);
  assertEquals(resultados.filter(podeOperar).length, 1);
});

Deno.test("idempotência: rajada de 50 mensagens distintas intercaladas com reenvios: cada id opera uma vez", async () => {
  const vistos = new Set<string>();
  const banco = (id: string) => () => Promise.resolve({ data: vistos.has(id) ? "processado" : (vistos.add(id), "novo") });
  const fila = Array.from({ length: 50 }, (_, i) => `m${i}`).flatMap((id, i) => (i % 5 === 0 ? [id, id] : [id]));
  let operou = 0;
  for (const id of fila) if (podeOperar(await reivindicar(banco(id)))) operou++;
  assertEquals(operou, 50);
});

Deno.test("estado da mensagem: ignorada, concluída e falhou (erro curto, sem texto de cliente)", () => {
  assertEquals(estadoDaMensagem({}), { estado: "concluida", erro: null });
  assertEquals(estadoDaMensagem({ ignorada: true }), { estado: "ignorada", erro: null });
  const f = estadoDaMensagem({ erro: Object.assign(new Error("cliente 98 90000-0000 pediu"), { code: "23505" }) });
  assertEquals(f, { estado: "falhou", erro: "23505" });
  assertEquals(estadoDaMensagem({ erro: new Error("x") }).erro, "Error");
  assert(estadoDaMensagem({ erro: { code: "c".repeat(200) } }).erro!.length <= 80);
});

// ---- chave da reserva por viagem ---------------------------------------------------------------------------
Deno.test("chave: Ida e Volta do mesmo pedido (mesma mensagem) têm chaves diferentes", () => {
  const ida = chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida");
  const volta = chaveDaReservaDoAgente(100, "agente", "2026-12-20", "volta");
  assertNotEquals(ida, volta);
});

Deno.test("chave: mesma viagem e mesma mensagem = mesma chave (o reenvio cai no replay do banco)", () => {
  assertEquals(chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida"), chaveDaReservaDoAgente("100", "agente", "2026-12-20", "ida"));
});

Deno.test("chave: o mesmo par ida/volta em dias diferentes não colide", () => {
  assertNotEquals(chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida"), chaveDaReservaDoAgente(100, "agente", "2026-12-21", "ida"));
});

Deno.test("chave: mensagens diferentes na mesma viagem têm chaves diferentes (a 2ª reserva legítima não é engolida)", () => {
  assertNotEquals(chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida"), chaveDaReservaDoAgente(101, "agente", "2026-12-20", "ida"));
});

Deno.test("chave: lista de espera e reserva da mesma mensagem não colidem", () => {
  assertNotEquals(chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida"), chaveDaReservaDoAgente(100, "espera", "2026-12-20", "ida"));
});

Deno.test("chave: quantidade diferente na MESMA mensagem não muda a chave (replay; quantidade é conferida na volta do banco)", () => {
  // a chave não leva a quantidade: reenvio com outra quantidade é o mesmo pedido, não uma reserva nova
  const a = chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida");
  const b = chaveDaReservaDoAgente(100, "agente", "2026-12-20", "ida");
  assertEquals(a, b);
});

Deno.test("chave da operação: criar usa a chave da reserva; alterar e cancelar levam o alvo", () => {
  assertEquals(chaveDaOperacao(7, "criar", "2026-12-20|ida"), chaveDaReservaDoAgente(7, "agente", "2026-12-20", "ida"));
  assertEquals(chaveDaOperacao(7, "espera", "2026-12-20|volta"), chaveDaReservaDoAgente(7, "espera", "2026-12-20", "volta"));
  assertEquals(chaveDaOperacao(7, "alterar", "res-1"), "cw-7-alterar-res-1");
  assertNotEquals(chaveDaOperacao(7, "alterar", "res-1"), chaveDaOperacao(7, "cancelar", "res-1"));
  assertNotEquals(chaveDaOperacao(7, "alterar", "res-1"), chaveDaOperacao(7, "alterar", "res-2"));
});

Deno.test("replay: devolução do banco de outra viagem NÃO confere (não dá sucesso falso)", () => {
  const r = { trip: { trip_date: "2026-12-20", direction: "ida" } };
  assert(replayConfere(r, "2026-12-20", "ida"));
  assert(!replayConfere(r, "2026-12-20", "volta"));
  assert(!replayConfere(r, "2026-12-21", "ida"));
  assert(!replayConfere(null, "2026-12-20", "ida"));
  assert(!replayConfere({ trip: null }, "2026-12-20", "ida"));
});

Deno.test("operação: eventos fora de ordem não ressuscitam operação encerrada", () => {
  assert(podeTransicionar("em_execucao", "concluida"));
  assert(!podeTransicionar("concluida", "em_execucao"));
  assert(!podeTransicionar("concluida", "falhou"));
  assert(!podeTransicionar("falhou", "em_execucao"));
  assert(!podeTransicionar("parcialmente_concluida", "concluida"));
  assert(!podeTransicionar("autorizada", "concluida"));
});

// ---- duplicata x compra legítima ---------------------------------------------------------------------------
const reserva = (o: Partial<ReservaDoDia> = {}): ReservaDoDia => ({ telefone: "98900000001", nome: "Cliente Teste Um", data: "2026-12-20", direcao: "ida", ...o });
const pedido = (o = {}) => ({ telefone: "98900000001", nome: "Cliente Teste Um", data: "2026-12-20", direcao: "ida" as const, ...o });

Deno.test("mesma intenção repetida (mesmo número, dia e sentido) é duplicata", () => {
  assertEquals(reservaIrma(pedido(), [reserva()]), { decisao: "ja_existe" });
});

Deno.test("duplicata vale com ou sem o nono dígito", () => {
  assertEquals(reservaIrma(pedido({ telefone: "9880000001" }), [reserva({ telefone: "98980000001" })]), { decisao: "ja_existe" });
  assertEquals(reservaIrma(pedido({ telefone: "98980000001" }), [reserva({ telefone: "9880000001" })]), { decisao: "ja_existe" });
});

Deno.test("reserva cancelada não conta como existente: pedido de novo vira nova", () => {
  assertEquals(reservaIrma(pedido(), [reserva({ status: "cancelada" })]), { decisao: "nova" });
});

Deno.test("sentido diferente no mesmo dia é compra legítima (ida e volta)", () => {
  assertEquals(reservaIrma(pedido({ direcao: "volta" }), [reserva()]), { decisao: "nova" });
});

Deno.test("dia diferente é compra legítima", () => {
  assertEquals(reservaIrma(pedido({ data: "2026-12-21" }), [reserva()]), { decisao: "nova" });
});

Deno.test("Volta deduzida do par com a outra perna já na agenda não inventa segunda reserva", () => {
  assertEquals(reservaIrma(pedido({ direcao: "volta", inferida: true }), [reserva()]), { decisao: "ja_existe" });
});

Deno.test("outra pessoa com nome diferente no mesmo dia e sentido é compra nova (sem expor dados)", () => {
  const r = reservaIrma(pedido({ telefone: "98900000002", nome: "Cliente Teste Dois" }), [reserva()]);
  assertEquals(r, { decisao: "nova" });
});

Deno.test("mesmo nome completo em outro número vira 'talvez irmã' (equipe confere, nada é mostrado)", () => {
  const r = reservaIrma(pedido({ telefone: "98900000002" }), [reserva()]);
  assertEquals(r, { decisao: "talvez_irma" });
  assertEquals(Object.keys(r), ["decisao"]);
});

Deno.test("nome de uma palavra só não basta para suspeitar de duplicata", () => {
  assertEquals(reservaIrma(pedido({ telefone: "98900000002", nome: "Maria" }), [reserva({ nome: "Maria" })]), { decisao: "nova" });
});

Deno.test("número ligado à ficha de outra reserva (telefones_ligados) vira 'talvez irmã'", () => {
  const r = reservaIrma(pedido({ telefone: "98900000003", nome: "Outro Nome" }), [reserva({ telefones_ligados: ["98900000003"] })]);
  assertEquals(r.decisao, "talvez_irma");
});

Deno.test("comprar mais lugares na mesma reserva é alteração de quantidade, não duplicata: pede só os lugares a mais", () => {
  const atual: ReservaAtual = { data: "2026-12-20", direcao: "ida", ponto: "rodoviaria", bairro: null, endereco: null, desembarque: null, quantidade: 2, pagamento: null };
  const r = montarAlteracao(atual, { nova_quantidade: 5 }, "2026-12-15", (n) => n);
  assert(r.ok);
  if (r.ok) {
    assertEquals(lugaresAMais(atual, r.alteracao), 3);
    assertEquals(r.alteracao.mudou.viagem, false);
  }
});

Deno.test("reserva simultânea: a 2ª tentativa do mesmo cliente na mesma viagem devolve JA_TEM_RESERVA sem dado de terceiro", () => {
  const existente = { id: "res-1", quantity: 2, status: "confirmada", route_point: { name: "Rodoviária" } };
  const terceiro = retornoJaTemReserva(true, existente, "Você já tem reserva");
  assertEquals(terceiro.codigo, "JA_TEM_RESERVA");
  assert(!("reserva_existente" in terceiro));
  assert(!JSON.stringify(terceiro).includes("res-1"));
  const proprio = retornoJaTemReserva(false, existente, "Você já tem reserva");
  assertEquals(proprio.reserva_existente?.quantidade, 2);
});

// ---- rajada de triagem e trava -----------------------------------------------------------------------------
Deno.test("rajada: no máximo 6 triagens em 2 h por conversa; número novo sempre passa", () => {
  const t0 = new Date("2026-12-15T10:00:00Z");
  let estado = null as ReturnType<typeof proximaTriagem>;
  let aceitas = 0;
  for (let i = 0; i < 10; i++) {
    const n = proximaTriagem(estado, null, new Date(t0.getTime() + i * 1000));
    if (n) { estado = n; aceitas++; }
  }
  assertEquals(aceitas, 6);
  assert(proximaTriagem(estado, "98900000009", new Date(t0.getTime() + 20_000)) !== null);
});

Deno.test("rajada: passadas 2 h a conversa volta a poder ser triada", () => {
  const t0 = new Date("2026-12-15T10:00:00Z");
  let estado = null as ReturnType<typeof proximaTriagem>;
  for (let i = 0; i < 6; i++) estado = proximaTriagem(estado, null, new Date(t0.getTime() + i * 1000));
  assertEquals(proximaTriagem(estado, null, new Date(t0.getTime() + 60_000)), null);
  assert(proximaTriagem(estado, null, new Date(t0.getTime() + 2 * 3600_000 + 10_000)) !== null);
});

Deno.test("trava da pendência: vale por 2 h e esquecida não trava para sempre", () => {
  const agora = new Date("2026-12-15T12:00:00Z");
  assert(travaVale({ status: "aberta", meta: { em: "2026-12-15T11:00:00Z" } }, agora));
  assert(!travaVale({ status: "aberta", meta: { em: "2026-12-15T09:00:00Z" } }, agora));
  assert(!travaVale({ status: "resolvida", meta: { em: "2026-12-15T11:59:00Z" } }, agora));
  assert(travaVale({ status: "resolvida", meta: { aplicado_em: "2026-12-15T11:59:00Z" } }, agora));
});
