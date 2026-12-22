// Passo 1.6 (#841): o Assistente grava e decide PROPOSTAS pelo banco (rpc_assistente_propor / rpc_assistente_decidir, 196).
// O navegador/Siri só manda id + decisão; nada aqui executa objeto de ação vindo do cliente. O preço oficial é sempre
// derivado da tabela no servidor (callback `precoAtual`), nunca de valor_dito/args do navegador.
// Sem Deno.env nem rede própria: o cliente do banco entra por parâmetro (teste com cliente falso).
import { classificarResposta, decisaoDaResposta, PEDIDO_DE_CONFIRMACAO_EXPLICITA } from "./confirmacaoDaPropostaPura.ts";
import { codigoParaTexto, type PropostaParaGravar } from "./propostaPura.ts";

// biome-ignore lint/suspicious/noExplicitAny: linhas e respostas do banco
type Linha = Record<string, any>;
type Retorno = PromiseLike<{ data: Linha | null; error: { message: string } | null }>;
/** O pedaço do cliente Supabase que usamos (o `supabaseAdmin` serve). */
export type BancoDePropostas = {
  rpc(nome: string, args: Record<string, unknown>): Retorno;
  // biome-ignore lint/suspicious/noExplicitAny: encadeamento do query builder
  from(tabela: string): any;
};
export type Registro = (nome: string, dados: Record<string, unknown>) => void;
const registroPadrao: Registro = (nome, dados) => console.log(JSON.stringify({ evento: nome, ...dados }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TEXTO_ATUALIZE_O_APP = "Atualize o app para confirmar propostas.";

/** Corpo do modo "decidir" do app. Só id + decisão; "executar" (ação vinda do navegador) nunca executa. */
export function lerPedidoDeDecisao(
  body: Linha | null | undefined,
): { ok: true; propostaId: string; decisao: "confirmar" | "recusar" } | { ok: false; status: number; mensagem: string } {
  if (body?.modo === "executar") return { ok: false, status: 400, mensagem: TEXTO_ATUALIZE_O_APP };
  const id = String(body?.proposta_id ?? "");
  const decisao = body?.decisao;
  if (!UUID.test(id) || (decisao !== "confirmar" && decisao !== "recusar")) {
    return { ok: false, status: 400, mensagem: "Pedido inválido." };
  }
  return { ok: true, propostaId: id, decisao };
}

const REDACAO_TELEFONE = /(?:\(\d{2}\)\s*)?\d[\d\s.+-]{6,}\d/g;
/** Resumo guardado na proposta: sem telefone. */
export const resumoSemTelefone = (descricao: string): string => descricao.replace(REDACAO_TELEFONE, "***");

/** Mensagem de erro para a pessoa: o texto fixo do código; códigos sem texto próprio levam o motivo do servidor. */
export function textoDoErro(codigo: string, mensagemDoServidor?: string | null): string {
  const base = codigoParaTexto(codigo);
  const generico = codigoParaTexto("FALHOU");
  const m = String(mensagemDoServidor ?? "").trim();
  return m && (String(codigo).toUpperCase() === "FALHOU" || base === generico) ? `${base} ${m}` : base;
}

export type Gravada = { ok: true; propostaId: string; expiraEm: string } | { ok: false; codigo: string; mensagem: string };

export async function gravarPropostaVia(
  banco: BancoDePropostas,
  p: PropostaParaGravar,
  o: { userId: string; origem: "web" | "voz"; sessao: string | null; correlationId: string; substituir: boolean },
  log: Registro = registroPadrao,
): Promise<Gravada> {
  const { data, error } = await banco.rpc("rpc_assistente_propor", {
    p_actor: o.userId,
    p_origem: o.origem,
    p_sessao: o.sessao,
    p_tipo: p.tipo,
    p_args: p.args,
    p_resumo: resumoSemTelefone(p.resumo),
    p_reserva_id: p.reservaId,
    p_alvo_id: p.alvoId,
    p_preco_oficial: p.precoOficial,
    p_valor_solicitado: p.valorSolicitado,
    p_correlation_id: o.correlationId,
    p_validade_min: 10,
    p_substituir: o.substituir,
    p_motor: "assistente",
  });
  if (error || !data?.success) {
    const codigo = String(data?.codigo ?? "FALHOU");
    log("assistente_proposta_recusada", { correlation_id: o.correlationId, tipo: p.tipo, codigo, erro: error?.message?.slice(0, 200) });
    return { ok: false, codigo, mensagem: textoDoErro(codigo, error ? null : data?.mensagem) };
  }
  log("assistente_proposta", { correlation_id: o.correlationId, tipo: p.tipo, proposta_id: data.proposta_id, origem: o.origem });
  return { ok: true, propostaId: String(data.proposta_id), expiraEm: String(data.expira_em) };
}

export type Decidida = { ok: boolean; codigo: string; mensagem: string; replay: boolean };

/**
 * Confirma ou recusa POR ID. Para criar/mudar/lançar a proposta é relida, o preço é recalculado na tabela (`precoAtual`)
 * e vai em p_preco_conferido. Quem manda a proposta de outro, ou sem a linha, para aqui.
 */
export async function decidirPropostaVia(
  banco: BancoDePropostas,
  o: {
    propostaId: string;
    decisao: "confirmar" | "recusar";
    userId: string;
    correlationId: string;
    precoAtual: (proposta: Linha) => Promise<number | null>;
  },
  log: Registro = registroPadrao,
): Promise<Decidida> {
  let conferido: number | null = null;
  if (o.decisao === "confirmar") {
    const { data: linha } = await banco
      .from("assistente_propostas")
      .select("id, user_id, tipo, estado, args, reserva_id, alvo_id, preco_oficial")
      .eq("id", o.propostaId)
      .maybeSingle();
    if (!linha) return { ok: false, codigo: "NAO_ENCONTRADA", mensagem: textoDoErro("NAO_ENCONTRADA"), replay: false };
    if (linha.user_id !== o.userId) {
      log("assistente_decisao", { correlation_id: o.correlationId, proposta_id: o.propostaId, codigo: "PROPOSTA_DE_OUTRO" });
      return { ok: false, codigo: "PROPOSTA_DE_OUTRO", mensagem: textoDoErro("PROPOSTA_DE_OUTRO", "Essa proposta é de outra pessoa."), replay: false };
    }
    if (linha.estado === "aguardando" && ["criar", "mudar", "lancar_rascunho"].includes(String(linha.tipo))) {
      conferido = await o.precoAtual(linha);
    }
  }
  const { data, error } = await banco.rpc("rpc_assistente_decidir", {
    p_proposta_id: o.propostaId,
    p_decisao: o.decisao,
    p_actor: o.userId,
    p_preco_conferido: conferido,
  });
  if (error || !data) {
    log("assistente_decisao", { correlation_id: o.correlationId, proposta_id: o.propostaId, codigo: "FALHOU", erro: error?.message?.slice(0, 200) });
    return { ok: false, codigo: "FALHOU", mensagem: textoDoErro("FALHOU"), replay: false };
  }
  const codigo = String(data.codigo ?? (data.success ? "CONCLUIDA" : "FALHOU"));
  log("assistente_decisao", {
    correlation_id: o.correlationId,
    proposta_id: o.propostaId,
    decisao: o.decisao,
    ok: data.success === true,
    codigo,
    replay: data.replay === true,
    operacao_id: data.operacao_id ?? null,
  });
  if (data.success === true) {
    const mensagem = codigo === "RECUSADA" ? codigoParaTexto("RECUSADA") : String(data.mensagem ?? "Feito.");
    return { ok: true, codigo, mensagem, replay: data.replay === true };
  }
  return { ok: false, codigo, mensagem: textoDoErro(codigo, data.mensagem), replay: data.replay === true };
}

/** O que a Siri faz com a fala quando há proposta esperando: só `confirmar` grava. */
export function rotaDaFala(texto: string): "confirmar" | "recusar" | "perguntar" | "interpretar" {
  const r = classificarResposta(texto);
  const d = decisaoDaResposta(r);
  if (d === "confirmar") return "confirmar";
  if (d === "recusar") return "recusar";
  return r === "ambiguo" ? "perguntar" : "interpretar";
}
export { PEDIDO_DE_CONFIRMACAO_EXPLICITA };

/** A chave do atalho vale? Devolve a fala de recusa, ou null. Papel e atividade vêm do servidor, nunca do pedido. */
export function recusaDaChave(
  registro: Linha | null | undefined,
  papeis: string[],
): string | null {
  const usuario = registro?.users;
  if (!registro || !papeis.includes(String(usuario?.role ?? "")) || usuario?.active === false) {
    return "Essa chave não vale mais. Gere uma nova na aba Assistente do app.";
  }
  if (usuario?.somente_leitura) return "Esta chave é de demonstração: não grava nada.";
  return null;
}

/**
 * "sim, mas na sexta" / "na verdade quero cancelar": a fala muda o pedido, então as propostas pendentes deixam de valer.
 * Recusa por id pela RPC do 196 (estado final, auditado); um "sim" depois não confirma mais a proposta antiga.
 * Retorna quantas ficaram de fato encerradas. Falha ao recusar não segue calada: a proposta presa vence em 10 min e a conta volta no log.
 */
export async function encerrarPendentesDaCorrecao(
  banco: BancoDePropostas,
  o: { ids: string[]; userId: string; correlationId: string },
  log: Registro = registroPadrao,
): Promise<number> {
  let encerradas = 0;
  for (const id of o.ids) {
    const r = await decidirPropostaVia(
      banco,
      { propostaId: id, decisao: "recusar", userId: o.userId, correlationId: o.correlationId, precoAtual: () => Promise.resolve(null) },
      log,
    );
    if (r.ok) encerradas++;
    else log("assistente_pendente_nao_encerrada", { correlation_id: o.correlationId, proposta_id: id, codigo: r.codigo });
  }
  return encerradas;
}
