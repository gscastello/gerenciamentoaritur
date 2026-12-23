import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type BancoDePropostas,
  decidirPropostaVia,
  encerrarPendentesDaCorrecao,
  gravarPropostaVia,
  pendentesSubstituiveis,
  separarPendentesDaVoz,
  idDaCorrecao,
  lerCorrigeProposta,
  lerPedidoDeDecisao,
  lerPedidoDeHistorico,
  PEDIDO_DE_CONFIRMACAO_EXPLICITA,
  recusaDaChave,
  resumoSemTelefone,
  rotaDaFala,
  textoDoErro,
} from "./assistenteDecidir.ts";
import { codigoParaTexto, type PropostaParaGravar } from "./propostaPura.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const EU = "22222222-2222-4222-8222-222222222222";
const OUTRO = "33333333-3333-4333-8333-333333333333";
const CORR = "44444444-4444-4444-8444-444444444444";
const mudo = () => {};

// biome-ignore lint/suspicious/noExplicitAny: respostas do banco falso
type Linha = Record<string, any>;
/** Banco falso: devolve a linha da proposta e responde à RPC como o executor (196) responderia. */
function banco(linha: Linha | null, responder: (nome: string, args: Linha) => Linha) {
  const chamadas: { nome: string; args: Linha }[] = [];
  const b: BancoDePropostas = {
    rpc: (nome, args) => {
      chamadas.push({ nome, args });
      return Promise.resolve({ data: responder(nome, args), error: null });
    },
    from: () => cadeia(() => linha),
  };
  return { b, chamadas };
}
/** Cadeia do query builder: select/eq/in/gt devolvem a mesma cadeia; no fim, `resolver` recebe os filtros eq e devolve a(s) linha(s). */
// biome-ignore lint/suspicious/noExplicitAny: query builder falso
function cadeia(resolver: (f: Record<string, unknown>) => any): any {
  const f: Record<string, unknown> = {};
  // biome-ignore lint/suspicious/noExplicitAny: query builder falso
  const c: any = {
    select: () => c,
    eq: (col: string, v: unknown) => ((f[col] = v), c),
    in: () => c,
    gt: () => c,
    maybeSingle: () => Promise.resolve({ data: resolver(f), error: null }),
    // biome-ignore lint/suspicious/noThenProperty: lista sem maybeSingle
    // biome-ignore lint/suspicious/noExplicitAny: callbacks do await
    then: (ok: any, ko: any) => Promise.resolve({ data: resolver(f), error: null }).then(ok, ko),
  };
  return c;
}
const proposta = (extra: Linha = {}): Linha => ({
  id: ID,
  user_id: EU,
  tipo: "criar",
  estado: "aguardando",
  args: { p_type: "passagem" },
  reserva_id: null,
  alvo_id: null,
  preco_oficial: 70,
  ...extra,
});
const decidir = (b: BancoDePropostas, preco: number | null = 70, decisao: "confirmar" | "recusar" = "confirmar") =>
  decidirPropostaVia(b, { propostaId: ID, decisao, userId: EU, correlationId: CORR, precoAtual: () => Promise.resolve(preco) }, mudo);

Deno.test("o app só manda id e decisão: 'executar' com ação devolve 400 'Atualize o app' e corpo extra é ignorado", () => {
  const r = lerPedidoDeDecisao({ modo: "executar", acao: { tipo: "cancelar", reserva_id: ID } });
  assert(!r.ok && r.status === 400 && r.mensagem.includes("Atualize o app"));
  assert(!lerPedidoDeDecisao({ modo: "decidir", proposta_id: "x", decisao: "confirmar" }).ok);
  assert(!lerPedidoDeDecisao({ modo: "decidir", proposta_id: ID, decisao: "executar" }).ok);
  const ok = lerPedidoDeDecisao({ modo: "decidir", proposta_id: ID, decisao: "confirmar", acao: { tipo: "cancelar" }, valor: 1 });
  assertEquals(ok, { ok: true, propostaId: ID, decisao: "confirmar" });
});

Deno.test("decidir só chama rpc_assistente_decidir por id: nenhuma outra RPC, nenhum dado do navegador", async () => {
  const { b, chamadas } = banco(proposta(), () => ({ success: true, codigo: "CONCLUIDA", mensagem: "Reserva lançada na Agenda.", replay: false }));
  const r = await decidir(b);
  assert(r.ok);
  assertEquals(chamadas.length, 1);
  assertEquals(chamadas[0].nome, "rpc_assistente_decidir");
  assertEquals(chamadas[0].args, { p_proposta_id: ID, p_decisao: "confirmar", p_actor: EU, p_preco_conferido: 70 });
});

Deno.test("PROPOSTA_DE_OUTRO: proposta de outra pessoa não chega ao executor", async () => {
  const { b, chamadas } = banco(proposta({ user_id: OUTRO }), () => ({ success: true }));
  const r = await decidir(b);
  assert(!r.ok);
  assertEquals(r.codigo, "PROPOSTA_DE_OUTRO");
  assertEquals(chamadas.length, 0);
  assertEquals((await decidir(banco(null, () => ({})).b)).codigo, "NAO_ENCONTRADA");
});

Deno.test("EXPIRADA e PRECO_MUDOU vêm do banco e viram o texto fixo", async () => {
  const expirada = banco(proposta(), () => ({ success: false, codigo: "EXPIRADA", mensagem: "A proposta expirou." }));
  const e = await decidir(expirada.b);
  assert(!e.ok);
  assertEquals(e.mensagem, "A proposta expirou. Vou atualizar as informações.");

  // a tabela agora diz 80 e a proposta foi feita com 70: o preço conferido é o da tabela, nunca o da proposta
  const mudou = banco(proposta({ preco_oficial: 70 }), (_n, a) =>
    a.p_preco_conferido !== 70
      ? { success: false, codigo: "PRECO_MUDOU", mensagem: "O preço da tabela mudou." }
      : { success: true, codigo: "CONCLUIDA", mensagem: "ok" });
  const m = await decidir(mudou.b, 80);
  assert(!m.ok);
  assertEquals(m.codigo, "PRECO_MUDOU");
  assertEquals(mudou.chamadas[0].args.p_preco_conferido, 80);
  assertStringIncludes(m.mensagem, "O preço da tabela mudou. Peça de novo");
});

Deno.test("replay: a mesma proposta confirmada de novo devolve o resultado de antes sem executar de novo", async () => {
  let execucoes = 0;
  const { b } = banco(proposta(), () => {
    execucoes++;
    return execucoes === 1
      ? { success: true, codigo: "CONCLUIDA", mensagem: "Reserva lançada na Agenda.", replay: false }
      : { success: true, codigo: "CONCLUIDA", mensagem: "Reserva lançada na Agenda.", replay: true };
  });
  const a = await decidir(b);
  const c = await decidir(b);
  assert(a.ok && !a.replay);
  assert(c.ok && c.replay);
  assertEquals(c.mensagem, a.mensagem);
});

Deno.test("recusar não relê preço nem a proposta; erros sem texto próprio levam o motivo do servidor", async () => {
  const { b, chamadas } = banco(null, () => ({ success: true, codigo: "RECUSADA", replay: false }));
  const r = await decidir(b, null, "recusar");
  assert(r.ok);
  assertEquals(r.mensagem, "Proposta recusada. Nada foi alterado.");
  assertEquals(chamadas[0].args.p_preco_conferido, null);
  assert(textoDoErro("FALHOU", "Quantidade inválida").startsWith("A alteração não foi concluída. Nenhum dado foi modificado."));
  assert(textoDoErro("RESERVA_MUDOU", "A reserva mudou depois da proposta.").includes("A reserva mudou"));
  assertEquals(textoDoErro("SEM_PERMISSAO", "x"), "Não tenho permissão para executar essa operação.");
});

const criar: PropostaParaGravar = {
  tipo: "criar",
  args: { p_unit_price: 70 },
  resumo: "Ida 11/11 · Maria (98 99999-1234)",
  reservaId: null,
  alvoId: null,
  precoOficial: 70,
  valorSolicitado: 50,
};

Deno.test("propor: ator verificado, correlation_id, origem, substituir e resumo sem telefone", async () => {
  const { b, chamadas } = banco(null, () => ({ success: true, proposta_id: ID, expira_em: "2026-12-22T10:00:00Z" }));
  const g = await gravarPropostaVia(b, criar, { userId: EU, origem: "voz", sessao: "voz:x", correlationId: CORR, substituir: true }, mudo);
  assert(g.ok && g.propostaId === ID);
  const a = chamadas[0].args;
  assertEquals([chamadas[0].nome, a.p_actor, a.p_correlation_id, a.p_origem, a.p_substituir], ["rpc_assistente_propor", EU, CORR, "voz", true]);
  assertEquals([a.p_preco_oficial, a.p_valor_solicitado], [70, 50]);
  assert(!/\d{8}/.test(String(a.p_resumo)) && String(a.p_resumo).includes("Maria"));
  assertEquals(resumoSemTelefone("Ida 11/11 · Zé (98 99999-1234) 2 × Periz"), "Ida 11/11 · Zé (***) 2 × Periz");
  assertEquals(resumoSemTelefone("telefone (98) 99999-1234, 2 passagens"), "telefone ***, 2 passagens");
});

Deno.test("financeiro: o banco recusa e a fala é a de permissão; nada é proposto", async () => {
  const { b } = banco(null, () => ({ success: false, codigo: "SEM_PERMISSAO", mensagem: "Esse papel não pode pedir essa ação." }));
  const g = await gravarPropostaVia(b, criar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assert(!g.ok);
  assertEquals(g.mensagem, "Não tenho permissão para executar essa operação.");
});

Deno.test("voz: só o 'sim' inteiro confirma; correção e outro pedido seguem para a IA; dúvida pergunta", () => {
  assertEquals(rotaDaFala("sim"), "confirmar");
  assertEquals(rotaDaFala("Sim, pode gravar"), "confirmar");
  assertEquals(rotaDaFala("pode mudar a volta"), "interpretar");
  assertEquals(rotaDaFala("sim, mas na sexta"), "interpretar");
  assertEquals(rotaDaFala("sim, porém para duas pessoas"), "interpretar");
  assertEquals(rotaDaFala("na verdade quero cancelar"), "interpretar");
  assertEquals(rotaDaFala("não"), "recusar");
  assertEquals(rotaDaFala("não, deixe para depois"), "recusar"); // nunca confirma
  assertEquals(rotaDaFala("sim, não sei"), "perguntar");
  assert(PEDIDO_DE_CONFIRMACAO_EXPLICITA.includes("diga só: sim"));
});

Deno.test("voz: chave somente_leitura, inativa ou de papel sem acesso é recusada", () => {
  const papeis = ["admin", "atendente", "financeiro"];
  const chave = (u: Linha) => ({ id: "k", user_id: EU, users: { role: "atendente", active: true, somente_leitura: false, ...u } });
  assertEquals(recusaDaChave(chave({}), papeis), null);
  assert(recusaDaChave(chave({ somente_leitura: true }), papeis)?.includes("demonstração"));
  assert(recusaDaChave(chave({ active: false }), papeis)?.includes("não vale mais"));
  assert(recusaDaChave(chave({ role: "motorista" }), papeis)?.includes("não vale mais"));
  assert(recusaDaChave(null, papeis)?.includes("não vale mais"));
});

/** Banco falso com estado: reproduz o que rpc_assistente_decidir (196) faz com dono e estado da proposta. */
function bancoComEstado(props: Record<string, { user_id: string; estado: string }>) {
  const executadas: string[] = [];
  const b: BancoDePropostas = {
    rpc: (_n, a) => {
      const p = props[String(a.p_proposta_id)];
      let data: Linha;
      if (!p) data = { success: false, codigo: "NAO_ENCONTRADA" };
      else if (p.user_id !== a.p_actor) data = { success: false, codigo: "PROPOSTA_DE_OUTRO" };
      else if (p.estado !== "aguardando") data = { success: false, codigo: p.estado.toUpperCase(), mensagem: "A proposta não está mais valendo." };
      else if (a.p_decisao === "recusar") {
        p.estado = "recusada";
        data = { success: true, codigo: "RECUSADA" };
      } else {
        p.estado = "concluida";
        executadas.push(String(a.p_proposta_id));
        data = { success: true, codigo: "CONCLUIDA", mensagem: "Feito." };
      }
      return Promise.resolve({ data, error: null });
    },
    from: (_t: string) => cadeia((f) => (props[String(f.id)] ? { id: f.id, ...props[String(f.id)], tipo: "cancelar" } : null)),
  };
  return { b, executadas };
}
const NOVA = "55555555-5555-4555-8555-555555555555";

Deno.test("voz: 'sim, mas na sexta' sem proposta nova encerra a antiga; o 'sim' seguinte não confirma nada", async () => {
  const props = { [ID]: { user_id: EU, estado: "aguardando" } };
  const { b, executadas } = bancoComEstado(props);
  assertEquals(rotaDaFala("sim, mas na sexta"), "interpretar");
  assertEquals(await encerrarPendentesDaCorrecao(b, { ids: [ID], userId: EU, correlationId: CORR }, mudo), 1);
  assertEquals(props[ID].estado, "recusada");
  const sim = await decidirPropostaVia(b, { propostaId: ID, decisao: "confirmar", userId: EU, correlationId: CORR, precoAtual: () => Promise.resolve(null) }, mudo);
  assert(!sim.ok);
  assertEquals(executadas, []);
});

Deno.test("voz: com proposta nova, o 'sim' confirma só a nova; a de outro usuário nunca é encerrada nem confirmada", async () => {
  const props = {
    [ID]: { user_id: EU, estado: "aguardando" },
    [OUTRO]: { user_id: OUTRO, estado: "aguardando" },
    [NOVA]: { user_id: EU, estado: "aguardando" },
  };
  const { b, executadas } = bancoComEstado(props);
  // a sessão tinha uma proposta minha e (por defeito) uma de outro usuário
  assertEquals(await encerrarPendentesDaCorrecao(b, { ids: [ID, OUTRO], userId: EU, correlationId: CORR }, mudo), 1);
  assertEquals(props[OUTRO].estado, "aguardando");
  for (const id of [ID, NOVA, OUTRO]) await decidirPropostaVia(b, { propostaId: id, decisao: "confirmar", userId: EU, correlationId: CORR, precoAtual: () => Promise.resolve(null) }, mudo);
  assertEquals(executadas, [NOVA]);
});

Deno.test("decidir devolve o estado REAL da proposta no banco, não um palpite pelo código", async () => {
  const casos: [Linha, Linha, string][] = [
    [{ success: true, codigo: "CONCLUIDA", mensagem: "ok" }, { estado: "concluida" }, "concluida"],
    [{ success: false, codigo: "FALHOU", mensagem: "x" }, { estado: "falhou" }, "falhou"],
    [{ success: true, codigo: "RECUSADA" }, { estado: "recusada" }, "recusada"],
    [{ success: false, codigo: "EXPIRADA" }, { estado: "expirada" }, "expirada"],
    [{ success: false, codigo: "RESERVA_MUDOU" }, { estado: "expirada" }, "expirada"],
    [{ success: false, codigo: "PRECO_MUDOU" }, { estado: "expirada" }, "expirada"],
    [{ success: false, codigo: "SUBSTITUIDA" }, { estado: "substituida" }, "substituida"],
    [{ success: false, codigo: "SEM_PERMISSAO" }, { estado: "aguardando" }, "aguardando"], // continua esperando
  ];
  for (const [rpc, lida, esperado] of casos) {
    const r = await decidir(banco(proposta(lida), () => rpc).b);
    assertEquals(r.estado, esperado, String(rpc.codigo));
  }
  const rec = await decidir(banco(proposta({ estado: "recusada" }), () => ({ success: true, codigo: "RECUSADA", replay: true })).b, null, "recusar");
  assertEquals([rec.estado, rec.replay], ["recusada", true]);
  // de outra pessoa ou inexistente: nada é lido nem revelado
  assertEquals((await decidir(banco(proposta({ user_id: OUTRO }), () => ({})).b)).estado, null);
  assertEquals((await decidir(banco(null, () => ({})).b)).estado, null);
});

Deno.test("RESERVA_MUDOU e PRECO_MUDOU mandam pedir de novo; RECUSADA é recusada, não falha; código morto saiu", async () => {
  assertStringIncludes(textoDoErro("RESERVA_MUDOU", "A reserva mudou depois da proposta."), "Peça de novo");
  assertStringIncludes(textoDoErro("PRECO_MUDOU"), "Peça de novo");
  const r = await decidir(banco(proposta({ estado: "recusada" }), () => ({ success: true, codigo: "RECUSADA" })).b);
  assert(r.ok && r.estado === "recusada" && r.mensagem === "Proposta recusada. Nada foi alterado.");
  // o servidor nunca devolve estes dois: sem texto próprio, caem no genérico
  assertEquals(textoDoErro("JA_EXECUTADA"), textoDoErro("FALHOU"));
  assertEquals(textoDoErro("ENVIO_PENDENTE"), textoDoErro("FALHOU"));
});

Deno.test("web: a proposta nova do mesmo tipo e alvo substitui a aberta (p_substituir=true) e devolve o id trocado", async () => {
  const ANTIGA = "66666666-6666-4666-8666-666666666666";
  const mudar: PropostaParaGravar = { ...criar, tipo: "mudar", reservaId: OUTRO };
  const { b, chamadas } = banco(null, () => ({ success: true, proposta_id: ID, expira_em: "2026-12-22T10:00:00Z" }));
  b.from = () => cadeia(() => [{ id: ANTIGA, tipo: "mudar", reserva_id: OUTRO, alvo_id: null }]);
  const g = await gravarPropostaVia(b, mudar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assert(g.ok);
  if (g.ok) assertEquals(g.substituidas, [ANTIGA]);
  assertEquals(chamadas[0].args.p_substituir, true);
  // aberta de OUTRA reserva: nada some (a RPC encerraria todas), então não substitui
  b.from = () => cadeia(() => [{ id: ANTIGA, tipo: "mudar", reserva_id: ID, alvo_id: null }]);
  const h = await gravarPropostaVia(b, mudar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assert(h.ok && h.substituidas.length === 0);
  assertEquals(chamadas[1].args.p_substituir, false);
  // nada aberto, ou falha ao ler: não substitui
  b.from = () => cadeia(() => []);
  await gravarPropostaVia(b, mudar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assertEquals(chamadas[2].args.p_substituir, false);
  b.from = () => { throw new Error("rede"); };
  await gravarPropostaVia(b, mudar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assertEquals(chamadas[3].args.p_substituir, false);
  // voz mantém o comportamento de antes (flag do chamador) e não lê nada
  const { b: v, chamadas: cv } = banco(null, () => ({ success: true, proposta_id: ID, expira_em: "x" }));
  v.from = () => { throw new Error("não deve ler"); };
  await gravarPropostaVia(v, criar, { userId: EU, origem: "voz", sessao: "voz:x", correlationId: CORR, substituir: true }, mudo);
  assertEquals(cv[0].args.p_substituir, true);
});

Deno.test("pendentesSubstituiveis: só quando TODAS as abertas são do mesmo tipo e alvo", () => {
  const nova = { tipo: "cancelar", reservaId: ID, alvoId: null };
  assertEquals(pendentesSubstituiveis([{ id: "a", tipo: "cancelar", reserva_id: ID }], nova), ["a"]);
  assertEquals(pendentesSubstituiveis([{ id: "a", tipo: "cancelar", reserva_id: ID }, { id: "b", tipo: "mudar", reserva_id: ID }], nova), []);
  assertEquals(pendentesSubstituiveis([], nova), []);
});

Deno.test("voz: 'sim' depois que a proposta venceu é detectado como vencida, não vai para a IA", () => {
  const agora = Date.parse("2026-12-22T12:00:00Z");
  const r = separarPendentesDaVoz(
    [
      { id: "a", estado: "aguardando", expira_em: "2026-12-22T11:55:00Z" },
      { id: "b", estado: "aguardando", expira_em: "2026-12-22T12:05:00Z" },
      { id: "c", estado: "expirada", expira_em: "2026-12-22T12:05:00Z" },
      { id: "d", estado: "concluida", expira_em: "2026-12-22T11:00:00Z" },
    ],
    agora,
  );
  assertEquals(r.validas.map((l) => l.id), ["b"]);
  assertEquals(r.vencidas.map((l) => l.id), ["a", "c"]);
  assertEquals(codigoParaTexto("EXPIRADA"), "A proposta expirou. Vou atualizar as informações.");
  assertEquals(rotaDaFala("sim"), "confirmar");
});

Deno.test("historico: limite padrão 20, de 1 a 50, não número = 400", () => {
  assertEquals(lerPedidoDeHistorico({ modo: "historico" }), { ok: true, limite: 20 });
  assertEquals(lerPedidoDeHistorico(null), { ok: true, limite: 20 });
  assertEquals(lerPedidoDeHistorico({ limite: 0 }), { ok: true, limite: 1 });
  assertEquals(lerPedidoDeHistorico({ limite: 999 }), { ok: true, limite: 50 });
  assertEquals(lerPedidoDeHistorico({ limite: 7.9 }), { ok: true, limite: 7 });
  assertEquals(lerPedidoDeHistorico({ limite: "12" }), { ok: true, limite: 12 });
  for (const ruim of ["abc", "", {}, [], true, Number.NaN]) {
    const r = lerPedidoDeHistorico({ limite: ruim });
    assert(!r.ok && r.status === 400, String(ruim));
  }
});

Deno.test("corrige_proposta_id: ausente = null; uuid vale; qualquer outra coisa = 400 claro (nunca ignorado)", () => {
  assertEquals(lerCorrigeProposta({ modo: "conversar" }), { ok: true, id: null });
  assertEquals(lerCorrigeProposta({ corrige_proposta_id: null }), { ok: true, id: null });
  assertEquals(lerCorrigeProposta({ corrige_proposta_id: ID }), { ok: true, id: ID });
  for (const ruim of ["", "abc", 12, {}, ID + "x"]) {
    const r = lerCorrigeProposta({ corrige_proposta_id: ruim });
    assert(!r.ok && r.status === 400 && r.mensagem === "Proposta a corrigir inválida.");
  }
});

Deno.test("correção: só a primeira proposta do turno leva o id", () => {
  assertEquals(idDaCorrecao(ID, 0), ID);
  assertEquals(idDaCorrecao(ID, 1), null);
  assertEquals(idDaCorrecao(null, 0), null);
});

Deno.test("propor com substituiId: vai em p_substitui_id e a antiga volta em substituidas; sem id vai null", async () => {
  const { b, chamadas } = banco(null, () => ({ success: true, proposta_id: ID, expira_em: "2026-12-22T10:00:00Z" }));
  const g = await gravarPropostaVia(b, criar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false, substituiId: OUTRO }, mudo);
  assert(g.ok);
  assertEquals(chamadas[0].args.p_substitui_id, OUTRO);
  assertEquals(g.substituidas, [OUTRO]);
  await gravarPropostaVia(b, criar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false }, mudo);
  assertEquals(chamadas[1].args.p_substitui_id, null);
});

Deno.test("propor com substituiId recusado pelo banco: devolve o código e o texto, nada some calado", async () => {
  for (const codigo of ["SUBSTITUICAO_INVALIDA", "PROPOSTA_JA_DECIDIDA"]) {
    const { b } = banco(null, () => ({ success: false, codigo, mensagem: "x" }));
    const g = await gravarPropostaVia(b, criar, { userId: EU, origem: "web", sessao: null, correlationId: CORR, substituir: false, substituiId: OUTRO }, mudo);
    assert(!g.ok && g.codigo === codigo);
    assertEquals(g.mensagem, codigoParaTexto(codigo));
    assert(g.mensagem !== codigoParaTexto("FALHOU"));
  }
});
