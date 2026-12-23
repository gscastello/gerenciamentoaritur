// supabase/functions/_shared/autoaperfeicoamentoRun.ts
//
// Arion P3 (issue #833): I/O do autoaperfeiçoamento. Sem IA paga. Lê correções recorrentes da equipe, grava
// lições `proposta` (origem 'arion') já testadas pela regressão offline e recusa as que reprovam. NUNCA ativa:
// quem liga é o dono no painel (bot_licoes_trava). Idempotente: título conhecido não volta.

import { decidirDaProposta, propostasDeCorrecoes } from "./autoaperfeicoamentoPura.ts";
import { fontesDeRegressao } from "./aprendizadoRun.ts";
import { regressaoDaLicao, VERSAO_REGRESSAO } from "./regressaoDaLicaoPura.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";

const JANELA_DIAS = 60;

export async function executarAutoaperfeicoamento() {
  const desde = new Date(Date.now() - JANELA_DIAS * 86_400_000).toISOString();
  const { data: correcoes } = await supabaseAdmin
    .from("bot_correcoes")
    .select("id, area, o_que_errou, o_certo, status")
    .in("status", ["aberta", "corrigida"])
    .gte("created_at", desde)
    .limit(500);
  const { data: licoes } = await supabaseAdmin
    .from("bot_learnings")
    .select("id, title, content, status")
    .in("status", ["ativa", "proposta", "arquivada", "recusada"])
    .limit(1000);
  const todas = licoes ?? [];

  const propostas = propostasDeCorrecoes(correcoes ?? [], todas.map((l) => String(l.title)));
  const ctx = {
    ...(await fontesDeRegressao()),
    retiradas: todas.filter((l) => l.status === "arquivada" || l.status === "recusada"),
    ativas: todas.filter((l) => l.status === "ativa" || l.status === "proposta"),
  };
  const resumo = { propostas: propostas.length, aguardando_dono: 0, recusadas: 0 };
  for (const p of propostas) {
    const r = regressaoDaLicao(p, ctx);
    const destino = decidirDaProposta(r);
    const { error } = await supabaseAdmin.from("bot_learnings").insert({
      kind: p.kind,
      title: p.title,
      content: p.content,
      status: destino === "recusar" ? "recusada" : "proposta",
      origem: "arion",
      needs_review: true,
      evidence_count: p.evidencias,
      teste: { aprovado: r.aprovado, exige_dono: r.exige_dono, motivos: r.motivos, replay: r.replay, versao: VERSAO_REGRESSAO },
      testado_em: new Date().toISOString(),
      risco: r.risco,
    });
    if (error) {
      console.error(JSON.stringify({ evento: "bot_erro", etapa: "autoaperfeicoamento", erro: error.message.slice(0, 200) }));
      continue;
    }
    if (destino === "recusar") resumo.recusadas++;
    else resumo.aguardando_dono++;
  }
  console.log(JSON.stringify({ evento: "bot_autoaperfeicoamento", ...resumo }));
  return resumo;
}
