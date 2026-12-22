import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type BancoDePropostas,
  decidirPropostaVia,
  encerrarPendentesDaCorrecao,
  gravarPropostaVia,
  lerPedidoDeDecisao,
  PEDIDO_DE_CONFIRMACAO_EXPLICITA,
  recusaDaChave,
  resumoSemTelefone,
  rotaDaFala,
  textoDoErro,
} from "./assistenteDecidir.ts";
import type { PropostaParaGravar } from "./propostaPura.ts";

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
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: linha, error: null }) }) }) }),
  };
  return { b, chamadas };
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
  assertEquals(m.mensagem, "O preço da tabela mudou. Vou propor de novo.");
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
    from: (_t: string) => ({
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: () => Promise.resolve({ data: props[id] ? { id, ...props[id], tipo: "cancelar" } : null, error: null }) }) }),
    }),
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
