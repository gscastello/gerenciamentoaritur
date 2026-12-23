import { assert, assertEquals } from "jsr:@std/assert";
import {
  avisoNecessario,
  chaveDaDecisao,
  contextoDaFila,
  type ContextoDoCorretor,
  decidirDoCorretor,
  type PedidoDoCorretor,
  validarPedidoDoCorretor,
} from "./corretorPuro.ts";

const reserva = {
  id: "r1", data: "2026-12-30", direcao: "ida" as const, trip_id: "t1", ponto: "busca", bairro: "Centro", embarque: null,
  desembarque: "Pirapemas", quantidade: 1, valor: 50, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true,
  criada_em: "2026-12-20T10:00:00Z",
};
const ctx = (o: Partial<ContextoDoCorretor> = {}): ContextoDoCorretor => ({
  reserva,
  mensagens: [{ id: "m1", em: "2026-12-21T10:00:00Z", quem: "cliente", texto: "Na verdade somos 3 pessoas" }],
  hoje: "2026-12-23", horaAgora: "10:00",
  pontos: { ida: ["busca", "rodoviaria", "retorno", "outro"], volta: ["pirapemas", "cantanhede"] },
  config: { ligado: true, modo: "aplicar", categorias: { quantidade: "aplicar", bairro: "aplicar", endereco: "aplicar" }, limiteDia: 10 },
  aplicadasHoje: 0, aplicadaNaReservaEm30d: false, equipeAtiva: false, jaPerguntado: [],
  ...o,
});
const pedido = (o: Partial<PedidoDoCorretor> = {}): PedidoDoCorretor => ({
  reservation_id: "r1", versao: "v1", acao: "corrigir", codigo: null, causa: "leitura", modulo: "", correlation_id: "c1",
  achados: [{ campo: "quantidade", valor_atual: "1", valor_correto: "3", evidencia: "somos 3 pessoas", mensagem_id: "m1", quem_errou: "bot", certeza: "alta", explicacao: "" }],
  ...o,
});

Deno.test("prova literal na mensagem do cliente: aplica e avisa (quantidade mudou)", () => {
  const r = decidirDoCorretor(pedido(), ctx());
  assertEquals([r.estado, r.codigo, r.correcao?.quantidade, r.aviso], ["aplicar", "APLICADA", 3, "necessario"]);
});

Deno.test("modo sombra: decide igual mas não aplica", () => {
  assertEquals(decidirDoCorretor(pedido(), ctx({ config: { ...ctx().config, modo: "sombra" } })).estado, "sombra");
  assertEquals(decidirDoCorretor(pedido(), ctx({ config: { ...ctx().config, categorias: {} } })).estado, "sombra");
});

Deno.test("regressão: alucinação (evidência que não está na mensagem) é recusada", () => {
  const p = pedido({ achados: [{ ...pedido().achados[0], evidencia: "quero 3 passagens" }] });
  assertEquals(decidirDoCorretor(p, ctx()).codigo, "PROVA_NAO_CONFERE");
});

Deno.test("evidência existe na conversa mas em OUTRA mensagem: recusa", () => {
  const c = ctx({ mensagens: [...ctx().mensagens, { id: "m2", em: "2026-12-21T11:00:00Z", quem: "cliente", texto: "ok obrigado" }] });
  assertEquals(decidirDoCorretor(pedido({ achados: [{ ...pedido().achados[0], mensagem_id: "m2" }] }), c).codigo, "PROVA_NAO_CONFERE");
});

Deno.test("prova vinda da equipe ou do bot não vale; mensagem inexistente também", () => {
  for (const quem of ["equipe", "bot"] as const) {
    assertEquals(decidirDoCorretor(pedido(), ctx({ mensagens: [{ ...ctx().mensagens[0], quem }] })).codigo, "PROVA_NAO_CONFERE");
  }
  assertEquals(decidirDoCorretor(pedido(), ctx({ mensagens: [] })).codigo, "PROVA_NAO_CONFERE");
});

Deno.test("equipe ativa: espera; encomenda e viagem que saiu: não corrige", () => {
  assertEquals(decidirDoCorretor(pedido(), ctx({ equipeAtiva: true })).estado, "esperar");
  assertEquals(decidirDoCorretor(pedido(), ctx({ reserva: { ...reserva, tipo: "encomenda" } })).codigo, "ENCOMENDA");
  assertEquals(decidirDoCorretor(pedido(), ctx({ hoje: "2026-12-31" })).codigo, "VIAGEM_SAIU");
  assertEquals(decidirDoCorretor(pedido(), ctx({ hoje: "2026-12-30", horaAgora: "23:00" })).codigo, "VIAGEM_SAIU");
});

Deno.test("limite do dia para a execução; segunda correção na mesma reserva só registra", () => {
  const lim = decidirDoCorretor(pedido(), ctx({ aplicadasHoje: 10 }));
  assertEquals([lim.estado, lim.codigo, lim.parar], ["recusar", "LIMITE_DIA", true]);
  assertEquals(decidirDoCorretor(pedido(), ctx({ aplicadaNaReservaEm30d: true })), { estado: "registrar", codigo: "SEGUNDA_CORRECAO" });
});

Deno.test("desligado para tudo; categoria desligada só registra", () => {
  assertEquals(decidirDoCorretor(pedido(), ctx({ config: { ...ctx().config, ligado: false } })).codigo, "DESLIGADO");
  assertEquals(decidirDoCorretor(pedido(), ctx({ config: { ...ctx().config, categorias: { quantidade: "desligada" } } })).codigo, "CATEGORIA_DESLIGADA");
});

Deno.test("pessoa mexeu no campo depois da prova: registra, não desfaz", () => {
  const r = decidirDoCorretor(pedido(), ctx({ mudancasDaEquipe: { quantidade: "2026-12-22T10:00:00Z" } }));
  assertEquals([r.estado, r.codigo], ["registrar", "EQUIPE_MEXEU_DEPOIS"]);
});

Deno.test("data com prova ANTERIOR à reserva não corrige sozinha (regra do revisor)", () => {
  const p = pedido({ achados: [{ campo: "data", valor_atual: "2026-12-30", valor_correto: "2026-12-31", evidencia: "dia 31", mensagem_id: "m1", quem_errou: "bot", certeza: "alta", explicacao: "" }] });
  const c = ctx({ mensagens: [{ id: "m1", em: "2026-12-19T10:00:00Z", quem: "cliente", texto: "preciso dia 31" }] });
  assertEquals(decidirDoCorretor(p, c).estado, "registrar");
});

Deno.test("correção parcial (um achado aceito, outro não) não aplica metade", () => {
  const p = pedido({ achados: [pedido().achados[0], { campo: "ponto", valor_atual: "busca", valor_correto: "inexistente", evidencia: "somos 3 pessoas", mensagem_id: "m1", quem_errou: "bot", certeza: "alta", explicacao: "" }] });
  assertEquals(decidirDoCorretor(p, ctx()).codigo, "CORRECAO_PARCIAL");
});

Deno.test("validação do JSON da rotina: campos proibidos, evidência vazia, causa, catálogo", () => {
  const ok = (o: unknown) => validarPedidoDoCorretor(o);
  const base = { reservation_id: "r1", versao: "v1", acao: "corrigir", causa: "leitura", achados: [pedido().achados[0]] };
  assert(ok(base).ok);
  for (const campo of ["preco", "valor", "nome", "telefone", "tipo"]) {
    const r = ok({ ...base, achados: [{ ...pedido().achados[0], campo }] });
    assert(!r.ok && r.codigo === "CAMPO_PROIBIDO");
  }
  assert(!ok({ ...base, achados: [{ ...pedido().achados[0], evidencia: "" }] }).ok);
  assert(!ok({ ...base, causa: "inventada" }).ok);
  assert(!ok({ ...base, acao: "cancelar" }).ok);
  assert(!ok({ ...base, achados: [] }).ok);
  assert(!ok({ reservation_id: "r1", versao: "v1", acao: "perguntar", causa: "leitura", codigo: "quanto_custa" }).ok);
  assert(ok({ reservation_id: "r1", versao: "v1", acao: "perguntar", causa: "leitura", codigo: "sem_data" }).ok);
});

Deno.test("pergunta: catálogo, uma vez, janela de 3 dias, sombra", () => {
  const p = { ...pedido(), acao: "perguntar" as const, achados: [], codigo: "sem_data" };
  const perto = ctx({ reserva: { ...reserva, data: "2026-12-25" } });
  assertEquals(decidirDoCorretor(p, perto).estado, "perguntar");
  assertEquals(decidirDoCorretor(p, { ...perto, jaPerguntado: ["sem_data"] }).codigo, "JA_PERGUNTADO");
  assertEquals(decidirDoCorretor(p, ctx()).codigo, "FORA_DA_JANELA");
  assertEquals(decidirDoCorretor(p, { ...perto, config: { ...perto.config, modo: "sombra" } }).estado, "sombra");
  assertEquals(decidirDoCorretor(p, { ...perto, equipeAtiva: true }).estado, "esperar");
});

Deno.test("idempotência: mesma decisão = mesma chave; outra versão ou valor = chave diferente", () => {
  assertEquals(chaveDaDecisao(pedido()), chaveDaDecisao(pedido({ correlation_id: "outro" })));
  assert(chaveDaDecisao(pedido()) !== chaveDaDecisao(pedido({ versao: "v2" })));
  assert(chaveDaDecisao(pedido()) !== chaveDaDecisao(pedido({ achados: [{ ...pedido().achados[0], valor_correto: "4" }] })));
});

Deno.test("aviso: completar endereço não avisa; trocar avisa", () => {
  const r = { ...reserva, embarque: "Rua A" };
  assertEquals(avisoNecessario(reserva, { reserva_id: "r1", embarque: "Rua A 10", motivos: [] }), "nao_precisa");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", embarque: "Rua B", motivos: [] }), "necessario");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", ponto: "rodoviaria", motivos: [] }), "necessario");
});

Deno.test("contextoDaFila: sem informação da equipe assume equipe ativa; sem config = desligado", () => {
  const item = { reserva, mensagens: [{ id: 1, quando: "x", autor: "cliente", texto: "oi" }], pontos_validos: { ida: ["BUSCA"], volta: [] } };
  const c = contextoDaFila(item, null, { hoje: "2026-12-23", horaAgora: null });
  assertEquals([c.equipeAtiva, c.config.ligado, c.pontos.ida, c.mensagens[0].id], [true, false, ["busca"], "1"]);
});
