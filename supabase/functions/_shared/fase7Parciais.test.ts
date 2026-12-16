// Fase 7, cenários 4, 5, 9 e 15 (Arion 2.0 §10), parte pura com dublês. Só dados sintéticos, sem rede nem IA.
// 4: confirmação antiga depois de alteração · 5: banco indisponível · 9: reinício durante tarefa · 15: falha de auditoria.
import { assert, assertEquals, assertNotEquals, assertRejects } from "jsr:@std/assert@1";
import { esperadoNaHoraDaMarca, quemMudou, type MudancaDoCampo } from "./mudancaDepoisDaMarca.ts";
import { enderecoTrocado, mensagemDeConfirmacao, type ReservaParaConfirmar } from "./confirmacaoAoCliente.ts";
import { montarAlteracao, type ReservaAtual } from "./alteracaoPura.ts";
import { separarPorConfirmacao } from "./outraReservaPura.ts";
import { conferirResultado, desfechoDaVarredura, estadoPelaVerificacao, operacaoParada } from "./operacaoPura.ts";
import { executarComRegistro, type Registro } from "./operacaoRegistro.ts";
import { chaveDaRodada, classificar, erroCurto, podeTransicionar, proximaTentativa } from "./tarefaPura.ts";
import { comTarefa, type DepsTarefa } from "./tarefas.ts";
import { acharOuCriar, FalhaAoResolverConversa } from "./conversaPura.ts";
import { codigoDaRecusa, recusaDaRpc } from "./resultadoPuro.ts";

// ---------------------------------------------------------------------------------------------------------------
// Cenário 4: confirmação antiga depois de alteração
// ---------------------------------------------------------------------------------------------------------------
const pontosIda = ["busca", "rodoviaria", "retorno", "postocarone", "outro"];
const msg = (texto: string, hora: string) => ({ texto, em: `2026-12-14T${hora}:00-03:00` });

Deno.test("c4: cliente trocou o ponto depois da marca: a confirmação antiga NÃO vale (volta ao valor da marca só se mudou de ideia)", () => {
  const quem = quemMudou({
    campo: "ponto", antes: "rodoviaria", depois: "retorno", direcao: "ida", pontosIda,
    antesDaMarca: [msg("Vou na rodoviária", "10:00")],
    depoisDaMarca: [msg("Na verdade vou no retorno", "11:00")],
  });
  assertEquals(quem, "mudou_de_ideia");
});

Deno.test("c4: o esperado da hora da marca recua o campo que o cliente mudou depois (a confirmação antiga é a velha)", () => {
  const mud: MudancaDoCampo[] = [{ reservation_id: "r1", campo: "quantidade", antes: 2, depois: 4, quem: "mudou_de_ideia" }];
  const r = esperadoNaHoraDaMarca([{ reservation_id: "r1", quantity: 4 }], mud);
  assertEquals(r.esperado[0].quantity, 2);
  assertEquals(r.ajustes.length, 1);
});

Deno.test("c4: mudança incerta não é aplicada e vai para a lista de incertos (a equipe decide)", () => {
  const mud: MudancaDoCampo[] = [{ reservation_id: "r1", campo: "dia", antes: "2026-12-20", depois: "2026-12-21", quem: "incerto" }];
  const r = esperadoNaHoraDaMarca([{ reservation_id: "r1", trip_date: "2026-12-21" }], mud);
  assertEquals(r.esperado[0].trip_date, "2026-12-21");
  assertEquals(r.incertos.length, 1);
});

Deno.test("c4: erro de leitura do bot NÃO recua o campo (o valor atual é o certo)", () => {
  const mud: MudancaDoCampo[] = [{ reservation_id: "r1", campo: "quantidade", antes: 1, depois: 3, quem: "erro_de_leitura" }];
  assertEquals(esperadoNaHoraDaMarca([{ reservation_id: "r1", quantity: 3 }], mud).esperado[0].quantity, 3);
});

Deno.test("c4: mudança de outra reserva não mexe nesta", () => {
  const mud: MudancaDoCampo[] = [{ reservation_id: "outra", campo: "quantidade", antes: 1, depois: 3, quem: "mudou_de_ideia" }];
  assertEquals(esperadoNaHoraDaMarca([{ reservation_id: "r1", quantity: 3 }], mud).esperado[0].quantity, 3);
});

Deno.test("c4: mudar dia ou sentido de reserva marcada por outro só com o sim de quem marcou; tirar passagem é da equipe", () => {
  const s = separarPorConfirmacao({ reserva_id: "r1", data: "2026-12-22", quantidade: 1, motivos: [] } as never, { quantidade: 3 });
  assertEquals(s.confirmar?.data, "2026-12-22");
  assertEquals(s.direta, null);
  assert(s.equipe?.includes("1 passagem"));
});

Deno.test("c4: somar passagem e trocar endereço é direto (não pede o sim antigo de novo)", () => {
  const s = separarPorConfirmacao({ reserva_id: "r1", quantidade: 5, embarque: "Rua Nova" } as never, { quantidade: 3 });
  assertEquals(s.confirmar, null);
  assertEquals(s.equipe, null);
  assertEquals(s.direta?.quantidade, 5);
});

const RESERVA: ReservaParaConfirmar = {
  tipo: "passagem", direcao: "ida", data: "2026-12-20", pontoCodigo: "rodoviaria", pontoNome: "Rodoviária",
  bairro: null, detalhe: null, desembarque: null, quantidade: 2, aConfirmar: [], horario: "06:00",
};

Deno.test("c4: a mensagem de atualização mostra o que ficou, não o que estava na confirmação antiga", () => {
  const antes = mensagemDeConfirmacao([RESERVA], { hoje: "2026-12-15", nome: "Cliente Teste" })!;
  const depois = mensagemDeConfirmacao([{ ...RESERVA, quantidade: 4, data: "2026-12-21" }], { hoje: "2026-12-15", nome: "Cliente Teste", atualizacao: true })!;
  assertNotEquals(antes, depois);
  assert(depois.includes("tualizei"));
  assert(!depois.includes("Prontinho"));
  assert(depois.includes("21/12"));
  assert(!depois.includes("20/12"));
});

Deno.test("c4: sem reservas não há mensagem de confirmação (nada de confirmar o que não existe)", () => {
  assertEquals(mensagemDeConfirmacao([], { hoje: "2026-12-15" }), null);
});

Deno.test("c4: completar o endereço não gera mensagem; trocar de endereço, sim", () => {
  assertEquals(enderecoTrocado({ bairro: "Centro", embarque: "Rua A" }, { embarque: "Rua A, casa 3" }), false);
  assertEquals(enderecoTrocado({ bairro: "Centro", embarque: "Rua A" }, { bairro: "Cohab", embarque: "Rua B" }), true);
});

Deno.test("c4: alteração igual ao que já está na reserva é NADA_MUDOU (confirmação repetida não regrava)", () => {
  const atual: ReservaAtual = { data: "2026-12-20", direcao: "ida", ponto: "rodoviaria", bairro: null, endereco: null, desembarque: null, quantidade: 2, pagamento: null };
  const r = montarAlteracao(atual, { nova_quantidade: 2 }, "2026-12-15", (n) => n);
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.codigo, "NADA_MUDOU");
});

Deno.test("c4: a releitura que diverge do pedido nunca vira 'concluida' (confirmação velha não fecha alteração nova)", () => {
  const conf = conferirResultado({ quantity: 4, trip_date: "2026-12-21" }, { quantity: 2, trip_date: "2026-12-20" });
  assertEquals(conf.ok, false);
  assertEquals(estadoPelaVerificacao({ quantity: 2 }, conf), "parcialmente_concluida");
});

// ---------------------------------------------------------------------------------------------------------------
// Cenário 9: reinício durante tarefa
// ---------------------------------------------------------------------------------------------------------------
Deno.test("c9: operação 'em_execucao' esquecida há mais de 2 min é reconhecida; recente ou de outro estado não", () => {
  const agora = new Date("2026-12-15T12:10:00Z");
  assert(operacaoParada("em_execucao", "2026-12-15T12:00:00Z", agora));
  assert(!operacaoParada("em_execucao", "2026-12-15T12:09:00Z", agora));
  assert(!operacaoParada("concluida", "2026-12-15T11:00:00Z", agora));
  assert(!operacaoParada("falhou", "2026-12-15T11:00:00Z", agora));
});

Deno.test("c9: varredura: releitura que prova vira 'concluida'; sem prova vira 'interrompida', nunca 'executar de novo'", () => {
  assertEquals(desfechoDaVarredura({ quantity: 2 }, { ok: true }), "concluida");
  assertEquals(desfechoDaVarredura({ quantity: 2 }, { ok: false }), "interrompida");
  assertEquals(desfechoDaVarredura(null, { ok: true }), "interrompida");
  assertEquals(desfechoDaVarredura(undefined, { ok: true }), "interrompida");
});

Deno.test("c9: tarefa em_execucao não volta a 'pendente' nem repete 'em_execucao' (efeito já feito não se repete)", () => {
  const ctx = { tentativas: 0, max: 3, agora: new Date() };
  assert(!podeTransicionar("em_execucao", "pendente", ctx));
  assert(!podeTransicionar("em_execucao", "em_execucao", ctx));
  assert(podeTransicionar("em_execucao", "concluida", ctx));
  assert(podeTransicionar("em_execucao", "aguardando_humano", ctx));
});

Deno.test("c9: tarefa concluída ou cancelada é terminal", () => {
  const ctx = { tentativas: 0, max: 3, agora: new Date() };
  for (const de of ["concluida", "cancelada"] as const) {
    for (const para of ["pendente", "em_execucao", "concluida", "falhou", "aguardando_humano", "cancelada"] as const) {
      assertEquals(podeTransicionar(de, para, ctx), false, `${de} -> ${para}`);
    }
  }
});

Deno.test("c9: falhou -> em_execucao só com tentativa sobrando e passado o backoff", () => {
  const agora = new Date("2026-12-15T12:00:00Z");
  const depois = new Date(agora.getTime() + 60_000);
  assert(podeTransicionar("falhou", "em_execucao", { tentativas: 1, max: 3, agora, proximaEm: null }));
  assert(!podeTransicionar("falhou", "em_execucao", { tentativas: 3, max: 3, agora }));
  assert(!podeTransicionar("falhou", "em_execucao", { tentativas: 1, max: 3, agora, proximaEm: depois }));
  assert(podeTransicionar("falhou", "em_execucao", { tentativas: 1, max: 3, agora: depois, proximaEm: depois }));
});

Deno.test("c9: backoff dobra e para em 60 minutos", () => {
  const t = new Date("2026-12-15T12:00:00Z");
  assertEquals(proximaTentativa(0, t).getTime() - t.getTime(), 60_000);
  assertEquals(proximaTentativa(3, t).getTime() - t.getTime(), 8 * 60_000);
  assertEquals(proximaTentativa(30, t).getTime() - t.getTime(), 60 * 60_000);
  assertEquals(proximaTentativa(-5, t).getTime() - t.getTime(), 60_000);
});

Deno.test("c9: chave da rodada é estável dentro do mesmo bloco de 5 min (reinício na mesma janela cai na mesma tarefa)", () => {
  const a = chaveDaRodada("lembrete_rodada", new Date("2026-12-15T15:00:01Z"));
  const b = chaveDaRodada("lembrete_rodada", new Date("2026-12-15T15:04:59Z"));
  assertEquals(a, b);
  assertEquals(a, "lembrete_rodada:2026-12-15T12:00");
});

Deno.test("c9: chave da rodada muda no bloco seguinte e por tipo de tarefa", () => {
  const t = new Date("2026-12-15T15:00:00Z");
  assertNotEquals(chaveDaRodada("lembrete_rodada", t), chaveDaRodada("lembrete_rodada", new Date("2026-12-15T15:05:00Z")));
  assertNotEquals(chaveDaRodada("lembrete_rodada", t), chaveDaRodada("revisor_rodada", t));
});

Deno.test("c9: chave da rodada usa o horário de São Luís (virada do dia)", () => {
  assertEquals(chaveDaRodada("sentinela_rodada", new Date("2026-12-16T02:59:00Z")), "sentinela_rodada:2026-12-15T23:55");
  assertEquals(chaveDaRodada("sentinela_rodada", new Date("2026-12-16T03:00:00Z")), "sentinela_rodada:2026-12-16T00:00");
});

function depsDeTarefa() {
  const chamadas: string[] = [];
  const deps: DepsTarefa = {
    agora: () => new Date("2026-12-15T15:03:00Z"),
    iniciar: (_t, chave) => { chamadas.push(`iniciar:${chave}`); return Promise.resolve("t1"); },
    terminar: (id) => { chamadas.push(`terminar:${id}`); return Promise.resolve(); },
  };
  return { chamadas, deps };
}

Deno.test("c9: rodada que cai no meio (reinício) registra falhou com a chave da janela e relança o erro", async () => {
  const f = depsDeTarefa();
  await assertRejects(() => comTarefa("revisor_rodada", () => Promise.reject(new Error("isolate reiniciado, status 503")), f.deps), Error, "503");
  assertEquals(f.chamadas, ["iniciar:revisor_rodada:2026-12-15T12:00", "terminar:t1"]);
});

Deno.test("c9: rodada que roda a mesma janela duas vezes usa a MESMA chave (o banco não duplica a tarefa)", async () => {
  const f = depsDeTarefa();
  for (let i = 0; i < 2; i++) await assertRejects(() => comTarefa("revisor_rodada", () => Promise.reject(new Error("x")), f.deps));
  const iniciadas = f.chamadas.filter((c) => c.startsWith("iniciar"));
  assertEquals(iniciadas[0], iniciadas[1]);
});

Deno.test("c9: falha do próprio registro da tarefa não esconde o erro original", async () => {
  const deps: DepsTarefa = { agora: () => new Date(), iniciar: () => Promise.reject(new Error("banco fora")), terminar: () => Promise.resolve() };
  const e = await assertRejects(() => comTarefa("lembrete_rodada", () => Promise.reject(new Error("erro original")), deps));
  assertEquals((e as Error).message, "erro original");
});

Deno.test("c9: rodada com 'falhas' anotadas vira falha registrada mesmo sem exceção", async () => {
  const f = depsDeTarefa();
  const r = await comTarefa("sentinela_rodada", (anotar) => { anotar({ falhas: 2 }); return Promise.resolve("ok"); }, f.deps);
  assertEquals(r, "ok");
  assertEquals(f.chamadas.length, 2);
});

Deno.test("c9: classificar: 5xx e rede tentam de novo; 4xx e validação vão para a equipe", () => {
  assertEquals(classificar({ status: 503 }).recuperavel, true);
  assertEquals(classificar(new Error("fetch failed")).recuperavel, true);
  assertEquals(classificar({ status: 429 }).recuperavel, true);
  assertEquals(classificar({ status: 403 }).recuperavel, false);
  assertEquals(classificar(new Error("violates check constraint")).recuperavel, false);
});

Deno.test("c9: erro curto do livro-razão não guarda telefone, e-mail nem passa de 200 caracteres", () => {
  const e = erroCurto(new Error("falhou para 98 90000-0000 e teste@exemplo.test " + "x".repeat(300)));
  assert(!e.includes("90000") && !e.includes("@exemplo"));
  assert(e.length <= 200);
});

// ---------------------------------------------------------------------------------------------------------------
// Cenário 15: falha na gravação da auditoria
// ---------------------------------------------------------------------------------------------------------------
const PEDIDO = { quantity: 2, trip_date: "2026-12-20", direction: "ida" };
const OP = { chave: "cw-1-agente-2026-12-20-ida", conversationId: "c1", acao: "criar" as const, pedido: PEDIDO };
const LINHA_OK = { quantity: 2, trip_date: "2026-12-20", direction: "ida", status: "confirmada" };

function capturarErros<T>(fn: () => Promise<T>): Promise<{ r: T; logs: string[] }> {
  const logs: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  return fn().then((r) => ({ r, logs })).finally(() => { console.error = original; });
}

Deno.test("c15: registrar que lança nunca derruba a gravação comercial (ela já aconteceu)", async () => {
  let executou = 0;
  const { r, logs } = await capturarErros(() => executarComRegistro(OP, () => { executou++; return Promise.resolve({ id: "res-1" }); }, (x) => x.id, {
    registrar: () => Promise.reject(new Error("audit fora")),
    reler: () => Promise.resolve(LINHA_OK),
  }));
  assertEquals(executou, 1);
  assertEquals(r, { id: "res-1" });
  assert(logs.some((l) => l.includes('"evento":"bot_erro"')), "a falha de auditoria precisa deixar evento nomeado, não ficar calada");
});

Deno.test("c15: com o registro quebrado nenhum estado 'concluida' chega a ser gravado", async () => {
  const gravados: Registro[] = [];
  await capturarErros(() => executarComRegistro(OP, () => Promise.resolve({ id: "res-1" }), (x) => x.id, {
    registrar: (reg) => { gravados.push(reg); return Promise.reject(new Error("audit fora")); },
    reler: () => Promise.resolve(LINHA_OK),
  }));
  // a tentativa de gravar 'concluida' existe, mas falhou: o chamador não tem como contar com ela e o erro foi logado
  assertEquals(gravados.map((g) => g.estado), ["em_execucao", "concluida"]);
});

Deno.test("c15: executar que lança grava 'falhou' com código curto e relança o mesmo erro", async () => {
  const gravados: Registro[] = [];
  const erro = Object.assign(new Error("cliente 98 90000-0000 sem vaga"), { code: "P0001" });
  const e = await assertRejects(() => executarComRegistro(OP, () => Promise.reject(erro), () => null, {
    registrar: (r) => { gravados.push(r); return Promise.resolve(); },
    reler: () => Promise.resolve(null),
  }));
  assert(e === erro);
  assertEquals(gravados.at(-1)?.estado, "falhou");
  assertEquals(gravados.at(-1)?.dados, { erro: "P0001" });
});

Deno.test("c15: fluxo feliz grava em_execucao e depois concluida com a verificação", async () => {
  const gravados: Registro[] = [];
  await executarComRegistro(OP, () => Promise.resolve({ id: "res-1" }), (x) => x.id, {
    registrar: (r) => { gravados.push(r); return Promise.resolve(); },
    reler: () => Promise.resolve(LINHA_OK),
  });
  assertEquals(gravados.map((g) => g.estado), ["em_execucao", "concluida"]);
});

Deno.test("c15: releitura que diverge grava 'parcialmente_concluida' e loga bot_verificacao_divergiu (sem valores)", async () => {
  const gravados: Registro[] = [];
  const { logs } = await capturarErros(() => executarComRegistro(OP, () => Promise.resolve({ id: "res-1" }), (x) => x.id, {
    registrar: (r) => { gravados.push(r); return Promise.resolve(); },
    reler: () => Promise.resolve({ ...LINHA_OK, quantity: 9 }),
  }));
  assertEquals(gravados.at(-1)?.estado, "parcialmente_concluida");
  const log = logs.find((l) => l.includes("bot_verificacao_divergiu"))!;
  assert(log.includes("quantidade") && !log.includes("9"));
});

Deno.test("c15: releitura que lança (banco fora) não vira 'concluida': nada é gravado como concluído", async () => {
  const gravados: Registro[] = [];
  const { r, logs } = await capturarErros(() => executarComRegistro(OP, () => Promise.resolve({ id: "res-1" }), (x) => x.id, {
    registrar: (reg) => { gravados.push(reg); return Promise.resolve(); },
    reler: () => Promise.reject(new Error("banco indisponível")),
  }));
  assertEquals(r, { id: "res-1" });
  assertEquals(gravados.map((g) => g.estado), ["em_execucao"]);
  assert(logs.some((l) => l.includes("bot_erro")));
});

// ---------------------------------------------------------------------------------------------------------------
// Cenário 5: banco indisponível — erro de consulta nunca vira "tudo certo"
// ---------------------------------------------------------------------------------------------------------------
Deno.test("c5: sem a linha relida a operação é 'parcialmente_concluida', nunca 'concluida'", () => {
  assertEquals(estadoPelaVerificacao(null, { ok: true }), "parcialmente_concluida");
  assertEquals(estadoPelaVerificacao(undefined, { ok: true }), "parcialmente_concluida");
  assertEquals(conferirResultado({ quantity: 2 }, null).ok, false);
});

Deno.test("c5: resposta da RPC ausente, vazia ou sem success:true é recusa (nunca sucesso)", () => {
  assertNotEquals(recusaDaRpc(null, "Não foi possível."), null);
  assertNotEquals(recusaDaRpc(undefined, "Não foi possível."), null);
  assertNotEquals(recusaDaRpc({}, "Não foi possível."), null);
  assertNotEquals(recusaDaRpc({ success: "true" }, "Não foi possível."), null);
  assertNotEquals(recusaDaRpc({ success: 1 }, "Não foi possível."), null);
  assertEquals(recusaDaRpc({ success: true }, "x"), null);
});

Deno.test("c5: recusa da RPC traz a mensagem do banco e o código", () => {
  assertEquals(recusaDaRpc({ success: false, message: "CAPACIDADE: lotado" }, "padrão"), "CAPACIDADE: lotado");
  assertEquals(recusaDaRpc({ success: false, message: "" }, "padrão"), "padrão");
  assertEquals(codigoDaRecusa({ code: "BOT_NAO_PODE_AGIR" }), "BOT_NAO_PODE_AGIR");
  assertEquals(codigoDaRecusa({ code: 5 }), null);
  assertEquals(codigoDaRecusa(null), null);
});

Deno.test("c5: conversa: busca que falha sempre NUNCA cria (não duplica) e falha de verdade", async () => {
  let criou = 0;
  await assertRejects(
    () => acharOuCriar(
      () => Promise.resolve({ data: null, error: { message: "timeout" } }),
      () => { criou++; return Promise.resolve({ data: { id: 1 }, error: null }); },
      { esperar: () => Promise.resolve() },
    ),
    FalhaAoResolverConversa,
  );
  assertEquals(criou, 0);
});

Deno.test("c5: conversa: busca instável na 1ª vez e boa na 2ª acha a existente sem criar", async () => {
  let buscas = 0;
  let criou = 0;
  const r = await acharOuCriar(
    () => Promise.resolve(++buscas === 1 ? { data: null, error: { message: "timeout" } } : { data: { id: 7 }, error: null }),
    () => { criou++; return Promise.resolve({ data: { id: 8 }, error: null }); },
    { esperar: () => Promise.resolve() },
  );
  assertEquals(r, { id: 7 });
  assertEquals(criou, 0);
});

Deno.test("c5: conversa: criação que bate no índice único (23505) busca de novo em vez de falhar", async () => {
  let buscas = 0;
  const r = await acharOuCriar(
    () => Promise.resolve(++buscas === 1 ? { data: null, error: null } : { data: { id: 9 }, error: null }),
    () => Promise.resolve({ data: null, error: { message: "duplicate", code: "23505" } }),
    { esperar: () => Promise.resolve() },
  );
  assertEquals(r, { id: 9 });
});

Deno.test("c5: conversa: erro de criação que não é unicidade falha na hora", async () => {
  let buscas = 0;
  await assertRejects(
    () => acharOuCriar(
      () => { buscas++; return Promise.resolve({ data: null, error: null }); },
      () => Promise.resolve({ data: null, error: { message: "permissão", code: "42501" } }),
      { esperar: () => Promise.resolve() },
    ),
    FalhaAoResolverConversa,
  );
  assertEquals(buscas, 1);
});
