// Passo 1.6 (#841): o Assistente grava e decide PROPOSTAS pelo banco (rpc_assistente_propor / rpc_assistente_decidir, 196).
// O navegador/Siri só manda id + decisão; nada aqui executa objeto de ação vindo do cliente. O preço oficial é sempre
// derivado da tabela no servidor (callback `precoAtual`), nunca de valor_dito/args do navegador.
// Sem Deno.env nem rede própria: o cliente do banco entra por parâmetro (teste com cliente falso).
import { classificarResposta, decisaoDaResposta, PEDIDO_DE_CONFIRMACAO_EXPLICITA } from "./confirmacaoDaPropostaPura.ts";
import { motorDoTipo } from "./roteador.ts";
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

/** `corrige_proposta_id` do modo "conversar": ausente = null; presente e não uuid = 400 (nunca ignorado calado). */
export function lerCorrigeProposta(
  body: Linha | null | undefined,
): { ok: true; id: string | null } | { ok: false; status: 400; mensagem: string } {
  const bruto = body?.corrige_proposta_id;
  if (bruto === undefined || bruto === null) return { ok: true, id: null };
  const id = typeof bruto === "string" ? bruto : "";
  return UUID.test(id) ? { ok: true, id } : { ok: false, status: 400, mensagem: "Proposta a corrigir inválida." };
}

/** Só a PRIMEIRA proposta criada no turno substitui a que o usuário corrige; as outras nascem soltas. */
export const idDaCorrecao = (corrigeId: string | null, jaCriadas: number): string | null => (jaCriadas === 0 ? corrigeId : null);

/** Corpo do modo "historico": só o limite (1..50, padrão 20). Não é número = 400. */
export function lerPedidoDeHistorico(
  body: Linha | null | undefined,
): { ok: true; limite: number } | { ok: false; status: 400; mensagem: string } {
  const bruto = body?.limite;
  if (bruto === undefined || bruto === null) return { ok: true, limite: 20 };
  const n = typeof bruto === "number" ? bruto : typeof bruto === "string" && bruto.trim() !== "" ? Number(bruto) : Number.NaN;
  if (!Number.isFinite(n)) return { ok: false, status: 400, mensagem: "Pedido inválido." };
  return { ok: true, limite: Math.min(50, Math.max(1, Math.trunc(n))) };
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

export type Gravada =
  | { ok: true; propostaId: string; expiraEm: string; substituidas: string[] }
  | { ok: false; codigo: string; mensagem: string };

/**
 * A rpc_assistente_propor com p_substituir encerra TODAS as propostas abertas da pessoa naquele canal. No web só se liga
 * quando há pendente do mesmo tipo e alvo e TODAS as abertas são desse tipo e alvo (nada de outra reserva some do cartão).
 * Devolve os ids que serão substituídos ([] = não substitui).
 */
export function pendentesSubstituiveis(
  abertas: Linha[],
  nova: { tipo: string; reservaId: string | null; alvoId: string | null },
): string[] {
  const igual = (a: Linha) => a.tipo === nova.tipo && (a.reserva_id ?? null) === nova.reservaId && (a.alvo_id ?? null) === nova.alvoId;
  return abertas.length > 0 && abertas.every(igual) ? abertas.map((a) => String(a.id)) : [];
}

/** Propostas abertas (não vencidas) da pessoa no canal web que a nova vai substituir. Falha ao ler = não substitui. */
async function substituiveisNoWeb(banco: BancoDePropostas, userId: string, p: PropostaParaGravar): Promise<string[]> {
  try {
    const { data } = await banco
      .from("assistente_propostas")
      .select("id, tipo, reserva_id, alvo_id")
      .eq("user_id", userId)
      .eq("origem", "web")
      .eq("estado", "aguardando")
      .gt("expira_em", new Date().toISOString());
    return pendentesSubstituiveis(Array.isArray(data) ? data : [], p);
  } catch {
    return [];
  }
}

export async function gravarPropostaVia(
  banco: BancoDePropostas,
  p: PropostaParaGravar,
  o: { userId: string; origem: "web" | "voz"; sessao: string | null; correlationId: string; substituir: boolean; substituiId?: string | null },
  log: Registro = registroPadrao,
): Promise<Gravada> {
  const web = o.origem === "web" && !o.substituir ? await substituiveisNoWeb(banco, o.userId, p) : [];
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
    p_substituir: o.substituir || web.length > 0,
    p_motor: motorDoTipo(p.tipo),
    p_substitui_id: o.substituiId ?? null,
  });
  if (error || !data?.success) {
    const codigo = String(data?.codigo ?? "FALHOU");
    log("assistente_proposta_recusada", { correlation_id: o.correlationId, tipo: p.tipo, codigo, erro: error?.message?.slice(0, 200) });
    return { ok: false, codigo, mensagem: textoDoErro(codigo, error ? null : data?.mensagem) };
  }
  log("assistente_proposta", { correlation_id: o.correlationId, tipo: p.tipo, proposta_id: data.proposta_id, origem: o.origem });
  return { ok: true, propostaId: String(data.proposta_id), expiraEm: String(data.expira_em), substituidas: o.substituiId ? [...new Set([...web, o.substituiId])] : web };
}

/** Estado da proposta no banco depois da decisão (o do servidor, nunca inferido de código). null = não se sabe. */
export type EstadoDaProposta = "aguardando" | "concluida" | "falhou" | "recusada" | "expirada" | "substituida";
export type Decidida = { ok: boolean; codigo: string; mensagem: string; replay: boolean; estado: EstadoDaProposta | null };
const ESTADOS = new Set(["aguardando", "concluida", "falhou", "recusada", "expirada", "substituida"]);
// de quem não é a proposta (ou que não existe) não se lê o estado
const SEM_LEITURA = new Set(["NAO_ENCONTRADA", "PROPOSTA_DE_OUTRO", "SEM_IDENTIDADE", "DECISAO_INVALIDA"]);

async function estadoReal(banco: BancoDePropostas, id: string, userId: string): Promise<EstadoDaProposta | null> {
  try {
    const { data } = await banco.from("assistente_propostas").select("estado").eq("id", id).eq("user_id", userId).maybeSingle();
    return ESTADOS.has(String(data?.estado)) ? (data?.estado as EstadoDaProposta) : null;
  } catch {
    return null;
  }
}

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
    if (!linha) return { ok: false, codigo: "NAO_ENCONTRADA", mensagem: textoDoErro("NAO_ENCONTRADA"), replay: false, estado: null };
    if (linha.user_id !== o.userId) {
      log("assistente_decisao", { correlation_id: o.correlationId, proposta_id: o.propostaId, codigo: "PROPOSTA_DE_OUTRO" });
      return { ok: false, codigo: "PROPOSTA_DE_OUTRO", mensagem: textoDoErro("PROPOSTA_DE_OUTRO", "Essa proposta é de outra pessoa."), replay: false, estado: null };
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
    return { ok: false, codigo: "FALHOU", mensagem: textoDoErro("FALHOU"), replay: false, estado: null };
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
  const estado = SEM_LEITURA.has(codigo) ? null : await estadoReal(banco, o.propostaId, o.userId);
  if (data.success === true) {
    const mensagem = codigo === "RECUSADA" ? codigoParaTexto("RECUSADA") : String(data.mensagem ?? "Feito.");
    return { ok: true, codigo, mensagem, replay: data.replay === true, estado };
  }
  return { ok: false, codigo, mensagem: textoDoErro(codigo, data.mensagem), replay: data.replay === true, estado };
}

/** Propostas da sessão de voz: as que ainda esperam o "sim" e as que venceram sem resposta (um "sim" tardio ouve "expirou"). */
export function separarPendentesDaVoz(linhas: Linha[], agora: number): { validas: Linha[]; vencidas: Linha[] } {
  const abertas = linhas.filter((l) => l.estado === "aguardando" || l.estado === "expirada");
  const venceu = (l: Linha) => l.estado === "expirada" || Date.parse(String(l.expira_em)) <= agora;
  return { validas: abertas.filter((l) => !venceu(l)), vencidas: abertas.filter(venceu) };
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
