import { assert, assertEquals } from "jsr:@std/assert";
import {
  avisoNecessario,
  contextoDaFila,
  type ContextoDoCorretor,
  decidirDoCorretor,
  interpretarRespostaDoBanco,
  mesmoInstante,
  type PedidoDoCorretor,
  pedidoParaOBanco,
  validarPedidoDoCorretor,
} from "./corretorPuro.ts";

const reserva = {
  id: "r1", data: "2026-12-30", direcao: "ida" as const, trip_id: "", ponto: "busca", bairro: "Centro", embarque: null,
  desembarque: "Pirapemas", quantidade: 1, valor: null, tipo: "passagem" as const, status: "confirmada", criada_pelo_bot: true,
  criada_em: "2026-12-20T10:00:00-03:00",
};
const ctx = (o: Partial<ContextoDoCorretor> = {}): ContextoDoCorretor => ({
  reserva,
  mensagens: [{ id: "m1", em: "2026-12-21T10:00:00-03:00", quem: "cliente", texto: "Na verdade somos 3 pessoas" }],
  hoje: "2026-12-23", horaAgora: "10:00",
  pontos: { ida: ["busca", "rodoviaria", "retorno", "outro"], volta: ["pirapemas", "cantanhede"] },
  config: { ligado: true, categorias: { quantidade: "aplicar", bairro: "aplicar", endereco: "aplicar" } },
  jaPerguntado: [],
  ...o,
});
const pedido = (o: Partial<PedidoDoCorretor> = {}): PedidoDoCorretor => ({
  reservation_id: "r1", versao: "2026-12-22T10:00:00Z", acao: "corrigir", codigo: null, causa: "leitura", modulo: "", correlation_id: "c1",
  achados: [{ campo: "quantidade", valor_atual: "1", valor_correto: "3", evidencia: "somos 3 pessoas", mensagem_id: "m1", quem_errou: "bot", certeza: "alta", explicacao: "" }],
  ...o,
});

Deno.test("prova literal na mensagem do cliente: corrige e avisa (quantidade mudou)", () => {
  const r = decidirDoCorretor(pedido(), ctx());
  assertEquals([r.estado, r.codigo, r.correcao?.quantidade, r.aviso], ["corrigir", "CORRIGIR", 3, "necessario"]);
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

Deno.test("pessoa mexeu no campo depois da prova: registra, não desfaz", () => {
  const r = decidirDoCorretor(pedido(), ctx({ mudancasDaEquipe: { quantidade: "2026-12-22T10:00:00-03:00" } }));
  assertEquals([r.estado, r.codigo], ["registrar", "EQUIPE_MEXEU_DEPOIS"]);
});

Deno.test("data com prova ANTERIOR à reserva não corrige sozinha (regra do revisor)", () => {
  const p = pedido({ achados: [{ campo: "data", valor_atual: "2026-12-30", valor_correto: "2026-12-31", evidencia: "dia 31", mensagem_id: "m1", quem_errou: "bot", certeza: "alta", explicacao: "" }] });
  const c = ctx({ mensagens: [{ id: "m1", em: "2026-12-19T10:00:00-03:00", quem: "cliente", texto: "preciso dia 31" }] });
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

Deno.test("aviso: completar endereço não avisa; trocar avisa", () => {
  const r = { ...reserva, embarque: "Rua A" };
  assertEquals(avisoNecessario(reserva, { reserva_id: "r1", embarque: "Rua A 10", motivos: [] }), "nao_precisa");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", embarque: "Rua B", motivos: [] }), "necessario");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", ponto: "rodoviaria", motivos: [] }), "necessario");
});


Deno.test("encomenda, viagem que saiu e desligado: nunca corrige", () => {
  assertEquals(decidirDoCorretor(pedido(), ctx({ reserva: { ...reserva, tipo: "encomenda" } })).codigo, "ENCOMENDA");
  assertEquals(decidirDoCorretor(pedido(), ctx({ hoje: "2026-12-31" })).codigo, "VIAGEM_SAIU");
  assertEquals(decidirDoCorretor(pedido(), ctx({ hoje: "2026-12-30", horaAgora: "23:00" })).codigo, "VIAGEM_SAIU");
  assertEquals(decidirDoCorretor(pedido(), ctx({ config: { ...ctx().config, ligado: false } })).codigo, "DESLIGADO");
});

Deno.test("categoria desligada só registra", () => {
  const r = decidirDoCorretor(pedido(), ctx({ config: { ligado: true, categorias: { quantidade: "desligada" } } }));
  assertEquals([r.estado, r.codigo], ["registrar", "CATEGORIA_DESLIGADA"]);
});

Deno.test("bairro/embarque/desembarque: o valor tem de estar DENTRO da evidência (como no banco)", () => {
  const a = { campo: "bairro" as const, valor_atual: "Centro", valor_correto: "Cohab", evidencia: "moro no Cohab", mensagem_id: "m1", quem_errou: "bot" as const, certeza: "alta" as const, explicacao: "" };
  const c = ctx({ mensagens: [{ id: "m1", em: "2026-12-21T10:00:00-03:00", quem: "cliente", texto: "moro no Cohab" }] });
  assertEquals(decidirDoCorretor(pedido({ achados: [a] }), c).estado, "corrigir");
  assertEquals(decidirDoCorretor(pedido({ achados: [{ ...a, valor_correto: "Anil" }] }), c).codigo, "PROVA_NAO_CONFERE");
});

Deno.test("pergunta: catálogo, uma vez, janela de 3 dias", () => {
  const p = { ...pedido(), acao: "perguntar" as const, achados: [], codigo: "sem_data" };
  const perto = ctx({ reserva: { ...reserva, data: "2026-12-25" } });
  assertEquals(decidirDoCorretor(p, perto).estado, "perguntar");
  assertEquals(decidirDoCorretor(p, { ...perto, jaPerguntado: ["sem_data"] }).codigo, "JA_PERGUNTADO");
  assertEquals(decidirDoCorretor(p, ctx()).codigo, "FORA_DA_JANELA");
});

Deno.test("resposta do banco: equipe atendendo espera; limite do dia e desligado param; 2ª correção e sem vaga registram", () => {
  const r = (codigo: string, acao_sugerida: string | null) => interpretarRespostaDoBanco({ success: false, estado: "recusada", codigo, acao_sugerida });
  assertEquals(r("EQUIPE_ATENDENDO", "esperar").acao, "esperar");
  assertEquals(r("CONVERSA_ATIVA", "esperar").acao, "esperar");
  assertEquals(r("LIMITE_DIA", null).acao, "parar");
  assertEquals(r("DESLIGADO", null).acao, "parar");
  assertEquals(r("JA_CORRIGIDA", "registrar"), { acao: "registrar", motivo: "divergencia_sem_prova", codigo: "JA_CORRIGIDA" });
  assertEquals(r("SEM_VAGA", "registrar").motivo, "precisa_dono_vaga");
  assertEquals(r("ENCOMENDA", "registrar").motivo, "fora_do_catalogo");
  assertEquals(r("EQUIPE_MEXEU_DEPOIS", "registrar").motivo, "equipe_mexeu_depois");
  assertEquals(r("RESERVA_MUDOU", null).acao, "nada"); // a rotina reavalia no próximo ciclo
  assertEquals(interpretarRespostaDoBanco({ success: true, estado: "aplicada", codigo: "REPLAY", replay: true }).acao, "nada"); // idempotência
  assertEquals(interpretarRespostaDoBanco(null).acao, "nada");
});

Deno.test("pedido ao banco: preco_tabela sempre presente (null = sem preço) e só os campos do contrato", () => {
  const sem = pedidoParaOBanco(pedido(), null);
  assert("preco_tabela" in sem && sem.preco_tabela === null);
  assertEquals(Object.keys((sem.achados as object[])[0]).sort(), ["campo", "evidencia", "mensagem_id", "valor_correto"]);
  assertEquals(pedidoParaOBanco(pedido(), 55).preco_tabela, 55);
});

Deno.test("aviso: completar endereço não avisa; trocar avisa", () => {
  const r = { ...reserva, embarque: "Rua A" };
  assertEquals(avisoNecessario(reserva, { reserva_id: "r1", embarque: "Rua A 10", motivos: [] }), "nao_precisa");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", embarque: "Rua B", motivos: [] }), "necessario");
  assertEquals(avisoNecessario(r, { reserva_id: "r1", ponto: "rodoviaria", motivos: [] }), "necessario");
});

Deno.test("contextoDaFila: formato real da fn_corretor_fila (217)", () => {
  const item = {
    reservation_id: "r1", versao: "2026-12-22T13:00:00+00:00",
    reserva: { data: "2026-12-30", sentido: "volta", ponto: "pirapemas", bairro: null, embarque: null, rua: null, desembarque: "Anil", quantidade: 2, tipo: "passagem", status: "confirmada", origem: "agendado_equipe", criada_em: "2026-12-20 10:00" },
    outras_reservas: [], sinais: [],
    pontos_validos: { ida: [{ code: "BUSCA", nome: "x" }], volta: [{ code: "pirapemas", nome: "y" }] },
    ja_perguntado: ["sem_data"],
    mensagens: [{ id: "u1", quando: "2026-12-21 09:30", autor: "cliente", texto: "oi" }],
  };
  const c = contextoDaFila(item, null, { hoje: "2026-12-23", horaAgora: null });
  assertEquals([c.reserva.id, c.reserva.direcao, c.reserva.criada_pelo_bot, c.pontos.ida, c.pontos.volta, c.jaPerguntado, c.config.ligado], ["r1", "volta", false, ["busca"], ["pirapemas"], ["sem_data"], true]);
  assertEquals(c.reserva.criada_em, "2026-12-20T10:00:00-03:00");
  assertEquals(c.mensagens[0].em, "2026-12-21T09:30:00-03:00");
  assert(mesmoInstante("2026-12-22T13:00:00+00:00", "2026-12-22T13:00:00Z"));
});
