// supabase/functions/_shared/custoDaIa.ts
//
// Custo de cada chamada à IA que ainda não tinha registro no banco (issue #566): Agendado, atendente,
// bairro pela internet, comprovante, aprendizado e a reserva de outro do revisor. O resto do revisor (revisoes_reservas) e o assistente
// (assistente_uso) já gravavam o seu; a aba Sistema soma tudo (rpc_custo_da_ia).
// Melhor esforço: falha aqui nunca derruba o atendimento.
// Desde a #739 grava também tokens e metadados (migração 170); se as colunas novas ainda não
// existirem, regrava só com as antigas — o custo nunca se perde.

import { linhaBasica, linhaCompleta, type ExtraDoCusto, type UsoComPesquisa } from "./custoDaIaPuro.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

export async function registrarCustoDaIa(
  origem: "agendado" | "atendente" | "bairro" | "comprovante" | "aprendizado" | "revisor",
  modelo: string,
  uso: UsoComPesquisa | null | undefined,
  extra?: ExtraDoCusto,
): Promise<void> {
  try {
    const completa = linhaCompleta(origem, modelo, uso, extra);
    if (!completa) return;
    let { error } = await supabaseAdmin.from("ia_custos").insert(completa);
    if (error) {
      // coluna nova ausente (migração 170 não aplicada): regrava o que já se gravava antes
      ({ error } = await supabaseAdmin.from("ia_custos").insert(linhaBasica(origem, modelo, uso)!));
    }
    if (error) console.log(JSON.stringify({ evento: "bot_aviso", aviso: "custo_nao_registrado", origem, erro: error.message.slice(0, 200) }));
  } catch (err) {
    console.log(JSON.stringify({ evento: "bot_aviso", aviso: "custo_nao_registrado", origem, erro: String(err).slice(0, 200) }));
  }
}
