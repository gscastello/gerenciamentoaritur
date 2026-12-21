// supabase/functions/revisor-reservas/index.ts
//
// Revisor de reservas (issue #339). Chamada pela rotina do banco (pg_cron + pg_net, a
// cada 15 min) com a chave da rotina no cabeçalho x-rotina (no banco só o hash:
// fn_rotina_autorizada). Responde na hora e revisa em segundo plano.
// Deploy: verify_jwt = false (a autenticação é a chave da rotina).

import { tentarDeNovoAgendadosQueFalharam } from "../_shared/rascunhoReserva.ts";
import { revisarCliente, rodadaDoRevisor, tratarReservaDeOutro } from "../_shared/revisor.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { comTarefa } from "../_shared/tarefas.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Método não permitido.", { status: 405 });
  const chave = req.headers.get("x-rotina") ?? "";
  const { data: autorizada } = await supabaseAdmin.rpc("fn_rotina_autorizada", { p_nome: "revisor", p_token: chave });
  if (!chave || autorizada !== true) return json({ success: false, message: "Não autorizado." }, 401);

  // simulação (teste): revisa e devolve o que faria, sem mudar nada
  const corpo = await req.json().catch(() => ({}));
  // passagem de outra pessoa (issue #608): {"simular": true, "outro": {"conversa": 123}} mostra o que faria
  if (corpo?.simular === true && Number(corpo.outro?.conversa)) {
    const { data: w } = await supabaseAdmin
      .from("whatsapp_conversations")
      .select("id, phone")
      .eq("chatwoot_conversation_id", Number(corpo.outro.conversa))
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (!w) return json({ success: false, message: "Conversa não encontrada." }, 404);
    const entrada = { telefone: String(w.phone), chatwootConversationId: Number(corpo.outro.conversa), conversationId: String(w.id) };
    return json({ success: true, simulacao: await tratarReservaDeOutro(entrada, { simular: true }) });
  }
  // prova da triagem (issue #566): revisa os passageiros indicados com o modelo barato primeiro, sem mudar nada
  if (corpo?.simular === true && Array.isArray(corpo.clientes) && corpo.clientes.length) {
    const triagem = typeof corpo.triagem === "string" ? corpo.triagem : undefined;
    const resultados = [];
    for (const id of corpo.clientes.slice(0, 20)) resultados.push(await revisarCliente(String(id), "", { simular: true, triagem }));
    return json({ success: true, simulacao: resultados });
  }
  if (corpo?.simular === true) {
    const limite = Math.min(Math.max(Number(corpo.limite) || 3, 1), 10);
    return json({ success: true, simulacao: await rodadaDoRevisor(limite, { simular: true }) });
  }

  const trabalho = Promise.all([
    comTarefa("revisor_rodada", async (anotar) => {
      const r = await rodadaDoRevisor();
      const resultados = ("resultados" in r ? r.resultados : undefined) ?? [];
      anotar({ revisados: r.revisados, falhas: resultados.filter((x) => x === "erro").length });
      return r;
    }).catch((err) =>
      console.log(JSON.stringify({ evento: "bot_erro", etapa: "revisor_rodada", erro: String(err).slice(0, 300) }))
    ),
    // Agendado que falhou por erro da IA: nova tentativa (issue #462)
    tentarDeNovoAgendadosQueFalharam().catch((err) =>
      console.log(JSON.stringify({ evento: "bot_erro", etapa: "agendado_nova_tentativa", erro: String(err).slice(0, 300) }))
    ),
  ]);
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(trabalho);
    return json({ success: true, message: "revisão iniciada" }, 202);
  }
  await trabalho;
  return json({ success: true, message: "revisão feita" });
});
