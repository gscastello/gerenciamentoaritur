import { assertEquals } from "jsr:@std/assert@1";
import { compararCaso, type ViagemDoCaso } from "./avaliacaoPura.ts";
import { compararCasoComAcoes, compararDoCaso, separarEsperado } from "./casoAcaoPura.ts";

const viagem = { trip_date: "2030-01-10", direction: "ida", route_point_code: "pirapemas", quantity: 1, type: "passagem" };
const alvo = { trip_date: "2030-01-12", direction: "volta" };

Deno.test("formato antigo (sem acao) vale como criar e dá o mesmo resultado", () => {
  const s = separarEsperado([viagem]);
  assertEquals(s.ok && s.itens.criar.length, 1);
  assertEquals(compararCasoComAcoes([viagem], { planejadas: [viagem] }).resultado, "certo");
  assertEquals(compararCasoComAcoes([viagem], {}).resultado, "faltou");
});

Deno.test("validação recusa formato ruim", () => {
  for (const ruim of [
    "x",
    [{ acao: "voar" }],
    [{ acao: "cancelar", trip_date: "2030-02-31", direction: "ida" }],
    [{ acao: "cancelar", trip_date: "2030-02-10", direction: "lado" }],
    [{ acao: "cancelar", ...alvo, quantity: 0 }],
    [{ acao: "alterar", ...alvo, muda: {} }],
    [{ acao: "perguntar", motivo: " " }],
    [{ acao: "perguntar", motivo: "ilegível" }, viagem],
    [{ trip_date: "2030-01-10", direction: "ida", quantity: 99 }],
  ]) assertEquals(separarEsperado(ruim).ok, false);
});

Deno.test("cancelar: feito = certo, ignorado = faltou, a mais = errado", () => {
  const esperado = [{ acao: "cancelar", ...alvo }];
  assertEquals(compararCasoComAcoes(esperado, { cancelamentos: [alvo] }).resultado, "certo");
  assertEquals(compararCasoComAcoes(esperado, {}).resultado, "faltou");
  assertEquals(compararCasoComAcoes(esperado, { cancelamentos: [alvo, { ...alvo, trip_date: "2030-01-13" }] }).resultado, "errado");
  assertEquals(compararCasoComAcoes([], { cancelamentos: [alvo] }).resultado, "errado");
});

Deno.test("cancelar com quantity confere a quantidade", () => {
  const esperado = [{ acao: "cancelar", ...alvo, quantity: 1 }];
  assertEquals(compararCasoComAcoes(esperado, { cancelamentos: [{ ...alvo, quantity: 2 }] }).resultado, "errado");
});

Deno.test("alterar: mudança certa, errada e ausente", () => {
  const esperado = [{ acao: "alterar", ...alvo, muda: { quantity: 2 } }];
  assertEquals(compararCasoComAcoes(esperado, { alteracoes: [{ ...alvo, muda: { quantity: 2 } }] }).resultado, "certo");
  assertEquals(compararCasoComAcoes(esperado, { alteracoes: [{ ...alvo, muda: { quantity: 3 } }] }).resultado, "errado");
  assertEquals(compararCasoComAcoes(esperado, {}).resultado, "faltou");
});

Deno.test("perguntar: perguntou = certo; gravou = errado; nada = faltou", () => {
  const esperado = [{ acao: "perguntar", motivo: "mensagem ilegível" }];
  assertEquals(compararCasoComAcoes(esperado, { perguntou: true }).resultado, "certo");
  assertEquals(compararCasoComAcoes(esperado, { perguntou: true, planejadas: [viagem] }).resultado, "errado");
  assertEquals(compararCasoComAcoes(esperado, { cancelamentos: [alvo] }).resultado, "errado");
  assertEquals(compararCasoComAcoes(esperado, {}).resultado, "faltou");
});

Deno.test("esperado criar e o leitor só perguntou = pendente", () => {
  assertEquals(compararCasoComAcoes([viagem], { perguntou: true }).resultado, "faltou");
  assertEquals(compararCasoComAcoes([viagem], { perguntou: true, planejadas: [viagem] }).resultado, "pendente");
});

Deno.test("caso fora do formato nunca dá certo", () => {
  assertEquals(compararCasoComAcoes([{ acao: "voar" }], {}).resultado, "errado");
});

Deno.test("avaliar-bot: caso sem cancelar dá exatamente o resultado do compararCaso", () => {
  const casos: [ViagemDoCaso[], ViagemDoCaso[]][] = [[[viagem as ViagemDoCaso], [viagem as ViagemDoCaso]], [[viagem as ViagemDoCaso], []], [[], [viagem as ViagemDoCaso]], [[], []]];
  for (const [esperado, planejadas] of casos) {
    for (const opcoes of [{}, { motivos: ["sem_data"], pendenteOk: true }, { mudouDepois: true }]) {
      assertEquals(compararDoCaso(esperado, { planejadas }, opcoes), compararCaso(esperado, planejadas, opcoes));
    }
  }
});

Deno.test("avaliar-bot: caso com cancelar passa quando o revisor cancela", () => {
  const esperado = [{ acao: "cancelar", ...alvo }];
  assertEquals(compararDoCaso(esperado, { planejadas: [], cancelamentos: [{ ...alvo, quantity: 1 }] }).resultado, "certo");
  assertEquals(compararDoCaso(esperado, { planejadas: [], cancelamentos: [] }).resultado, "faltou");
});
