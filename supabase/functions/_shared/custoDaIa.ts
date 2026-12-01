// supabase/functions/_shared/custoDaIa.ts
//
// Custo de cada chamada à IA que ainda não tinha registro no banco (issue #566): Agendado, atendente,
// bairro pela internet, comprovante e aprendizado. O revisor (revisoes_reservas) e o assistente
// (assistente_uso) já gravavam o seu; a aba Sistema soma tudo (rpc_custo_da_ia).
// Melhor esforço: falha aqui nunca derruba o atendimento.

import { custoUsd, type Uso } from "./assistentePuro.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

/** US$ 10 por mil pesquisas na internet (preço da ferramenta web_search). */
const POR_PESQUISA = 0.01;

export async function registrarCustoDaIa(
  origem: "agendado" | "atendente" | "bairro" | "comprovante" | "aprendizado",
  modelo: string,
  uso: (Uso & { server_tool_use?: { web_search_requests?: number } }) | null | undefined,
): Promise<void> {
  if (!uso) return;
  const custo = custoUsd(modelo, uso) + (uso.server_tool_use?.web_search_requests ?? 0) * POR_PESQUISA;
  if (custo <= 0) return;
  const { error } = await supabaseAdmin.from("ia_custos").insert({ origem, modelo, custo_usd: custo });
  if (error) console.log(JSON.stringify({ evento: "bot_aviso", aviso: "custo_nao_registrado", origem, erro: error.message.slice(0, 200) }));
}
