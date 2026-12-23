// supabase/functions/_shared/excecaoDePreco.ts
//
// Modos `excecoes` (listar) e `decidir_excecao` da Edge Function `assistente` (#841, §3.2): tela do admin para aprovar ou
// recusar exceção de preço. Só admin; o ator verificado vai em p_actor e a RPC 194 confere admin de novo. Quem decide é sempre
// o admin logado: o corpo do pedido nunca traz o ator.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PedidoDeExcecao = { ok: true; id: string; aprovar: boolean } | { ok: false; status: number; mensagem: string };

export function lerPedidoDeExcecao(body: unknown): PedidoDeExcecao {
  // biome-ignore lint/suspicious/noExplicitAny: corpo vindo do app
  const b = (body ?? {}) as any;
  const id = typeof b.excecao_id === "string" ? b.excecao_id.trim() : "";
  if (!UUID.test(id)) return { ok: false, status: 400, mensagem: "Exceção inválida." };
  if (typeof b.aprovar !== "boolean") return { ok: false, status: 400, mensagem: "Diga se aprova ou recusa." };
  return { ok: true, id, aprovar: b.aprovar };
}

// biome-ignore lint/suspicious/noExplicitAny: linhas da tabela
type Linha = Record<string, any>;
export type ExcecaoDoPainel = {
  id: string;
  estado: string;
  valor_oficial: number | null;
  valor_solicitado: number;
  justificativa: string;
  pediu: string | null;
  decidiu: string | null;
  criada_em: string;
  decidida_em: string | null;
};

const num = (v: unknown) => (v == null ? null : Number(v));

/** Pendentes (todas) + as 5 últimas decididas, com o nome de quem pediu e de quem decidiu. Nome ausente vira null, nunca inventado. */
export function montarListaDeExcecoes(linhas: Linha[], nomes: Record<string, string>): { pendentes: ExcecaoDoPainel[]; decididas: ExcecaoDoPainel[] } {
  const ordenadas = [...linhas].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const f = (l: Linha): ExcecaoDoPainel => ({
    id: l.id,
    estado: l.estado,
    valor_oficial: num(l.valor_oficial),
    valor_solicitado: Number(l.valor_solicitado),
    justificativa: String(l.justificativa ?? ""),
    pediu: nomes[l.created_by] ?? null,
    decidiu: l.decidida_por ? (nomes[l.decidida_por] ?? null) : null,
    criada_em: l.created_at,
    decidida_em: l.decidida_em ?? null,
  });
  return {
    pendentes: ordenadas.filter((l) => l.estado === "pendente").map(f),
    decididas: ordenadas.filter((l) => l.estado !== "pendente").slice(0, 5).map(f),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: retorno da RPC
type Chamar = (rpc: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>;

export type ResultadoDaDecisao = { success: boolean; codigo: string | null; estado: string | null; replay: boolean; message: string };

export async function decidirExcecao(chamar: Chamar, ator: string, p: { id: string; aprovar: boolean }): Promise<ResultadoDaDecisao> {
  try {
    const { data, error } = await chamar("rpc_decidir_excecao_preco", { p_id: p.id, p_aprovar: p.aprovar, p_actor: ator });
    if (error || !data) return { success: false, codigo: "FALHOU", estado: null, replay: false, message: String(error?.message ?? "Sem resposta.").slice(0, 200) };
    return { success: data.success === true, codigo: data.codigo ?? null, estado: data.estado ?? null, replay: data.replay === true, message: String(data.mensagem ?? "") };
  } catch (e) {
    return { success: false, codigo: "FALHOU", estado: null, replay: false, message: String(e).slice(0, 200) };
  }
}
