// supabase/functions/assistente-voz/index.ts
//
// Assistente da equipe pela Siri (issue #290). O atalho do iPhone dita o pedido,
// manda { texto } com a CHAVE PESSOAL da pessoa no cabeçalho Authorization e lê
// em voz alta o campo "fala" da resposta. O campo "continuar" só vem quando é
// para ouvir de novo (pergunta do assistente ou "Confirma?"): no atalho, o "Se"
// usa "tem qualquer valor", que funciona com qualquer tipo de variável do iPhone.
//
// Mesmas regras do assistente do app: só propõe (a proposta fica no banco); só o
// "sim" inteiro grava a proposta pendente (10 min), "não" recusa; qualquer outra
// fala vai para a IA com a proposta no contexto. Preço pela tabela, vaga pelo
// banco, autoria = dono da chave, papel conferido no banco (matriz do executor).
//
// Deploy: verify_jwt = false (a autenticação é a chave). Secrets: ANTHROPIC_API_KEY.

import { conversar, decidirProposta, encerrarPendentes, gastoDoMes, gravarConversa, montarContexto, registrarUso } from "../_shared/assistente.ts";
import { falaDosResultados, perguntaQualProposta } from "../_shared/confirmacaoDaPropostaPura.ts";
import { PEDIDO_DE_CONFIRMACAO_EXPLICITA, recusaDaChave, rotaDaFala, separarPendentesDaVoz } from "../_shared/assistenteDecidir.ts";
import { codigoParaTexto } from "../_shared/propostaPura.ts";
import {
  falaDaSiri,
  historicoValido,
  type MensagemDoChat,
  paraVoz,
  sessaoValida,
} from "../_shared/assistentePuro.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

const PAPEIS = ["admin", "atendente", "financeiro"];

function evento(nome: string, dados: Record<string, unknown>) {
  console.log(JSON.stringify({ evento: nome, ...dados }));
}

type Resposta = { fala: string; continuar: boolean };

/** O atalho sempre recebe 200 com uma "fala": assim a Siri lê até os erros. */
function falar(fala: string, continuar = false): Resposta {
  return { fala, continuar };
}

/**
 * Formato da resposta. Padrão: JSON { fala, continuar? }. Com ?formato=texto no
 * endereço, só o texto da fala (o atalho fica com 4 ações e o iPhone não confunde
 * o tipo da variável); quando é para ouvir de novo, a fala termina em "?".
 */
function responder(r: Resposta, formato: string | null): Response {
  if (formato === "texto") {
    const fala = r.continuar && !/\?\s*$/.test(r.fala) ? `${r.fala.replace(/[.!]\s*$/, "")}?` : r.fala;
    return new Response(fala, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  return new Response(JSON.stringify(r.continuar ? { fala: r.fala, continuar: "sim" } : { fala: r.fala }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function sha256(texto: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Método não permitido.", { status: 405 });
  return responder(await atender(req), new URL(req.url).searchParams.get("formato"));
});

async function atender(req: Request): Promise<Resposta> {

  const chave = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^ari_[0-9a-f]{40}$/.test(chave)) return falar("Chave do atalho inválida. Gere uma nova na aba Assistente do app.");
  const { data: registro } = await supabaseAdmin
    .from("assistente_chaves")
    .select("id, user_id, users(role, name, active, somente_leitura)")
    .eq("hash", await sha256(chave))
    .is("revoked_at", null)
    .maybeSingle();
  const recusa = recusaDaChave(registro, PAPEIS);
  if (recusa || !registro) return falar(recusa ?? "Essa chave não vale mais. Gere uma nova na aba Assistente do app.");
  // biome-ignore lint/suspicious/noExplicitAny: linha com join
  const papel = String((registro as any).users?.role ?? "");
  const userId = String(registro.user_id);
  const correlationId = crypto.randomUUID();
  supabaseAdmin.from("assistente_chaves").update({ last_used_at: new Date().toISOString() }).eq("id", registro.id).then(() => {});

  // biome-ignore lint/suspicious/noExplicitAny: corpo vindo do atalho
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    /* corpo vazio */
  }
  const texto = String(body?.texto ?? "").trim().slice(0, 1000);
  if (!texto) return falar("Não ouvi. Pode repetir?", true);

  // a fala e a resposta ficam 30 dias na conversa do usuário (#841); falha de gravação nunca derruba a resposta
  const dizer = async (fala: string, continuar = false): Promise<Resposta> => {
    await gravarConversa(userId, "voz", correlationId, texto, fala);
    return falar(fala, continuar);
  };

  try {
    const agora = new Date();
    const { data: sessao } = await supabaseAdmin
      .from("assistente_voz_sessao")
      .select("historico, pendentes, updated_at")
      .eq("user_id", userId)
      .maybeSingle();
    const valida = sessaoValida(sessao?.updated_at, agora);
    let historico: MensagemDoChat[] = valida ? historicoValido(sessao?.historico) : [];
    // a sessão guarda só ids de proposta; quem ainda espera o "sim" é conferido no banco (dono, estado e validade).
    // Os ids valem mesmo com a conversa vencida: um "sim" tardio ouve "expirou" em vez de ir para a IA.
    const ids: string[] = (Array.isArray(sessao?.pendentes) ? sessao.pendentes : []).filter(
      (x: unknown): x is string => typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x),
    );
    const { data: linhas } = ids.length
      ? await supabaseAdmin
        .from("assistente_propostas")
        .select("id, resumo, expira_em, estado")
        .in("id", ids)
        .eq("user_id", userId)
        .in("estado", ["aguardando", "expirada"])
      : { data: [] };
    const { validas, vencidas } = separarPendentesDaVoz(linhas ?? [], Date.now());
    const pendentes: { id: string; resumo: string }[] = validas.map((l) => ({ id: String(l.id), resumo: String(l.resumo) }));
    const guardar = (h: MensagemDoChat[], p: string[]) =>
      supabaseAdmin.from("assistente_voz_sessao").upsert({
        user_id: userId,
        historico: h.slice(-12),
        pendentes: p,
        updated_at: new Date().toISOString(),
      });

    // o banco é lido como servidor; o que o papel não pode ver é barrado no código do assistente
    const ctx = await montarContexto(supabaseAdmin, userId, papel, { origem: "voz", correlationId });

    // resposta ao "Confirma?": só a fala inteira "sim" grava; ambígua pergunta de novo; o resto segue para a IA
    // um "sim" depois que a proposta venceu não vai para a IA: o servidor diz que expirou
    if (!pendentes.length && vencidas.length && rotaDaFala(texto) === "confirmar") {
      const fala = codigoParaTexto("EXPIRADA");
      await guardar([...historico, { papel: "usuario", texto }, { papel: "assistente", texto: fala }], []);
      return await dizer(fala);
    }
    const rota = pendentes.length ? rotaDaFala(texto) : "interpretar";
    if (rota === "confirmar") {
      // várias pendentes: o "sim" não diz qual; nada é gravado e a fala pergunta
      const qual = perguntaQualProposta(pendentes);
      if (qual) {
        await guardar([...historico, { papel: "usuario", texto }, { papel: "assistente", texto: qual }], pendentes.map((p) => p.id));
        evento("assistente_voz_acao", { correlation_id: correlationId, ok: false, quantas: 0, ambiguo: pendentes.length });
        return await dizer(paraVoz(qual), true);
      }
      const resultados = [];
      for (const p of pendentes) resultados.push(await decidirProposta(p.id, "confirmar", ctx));
      const fala = falaDosResultados(resultados);
      await guardar([...historico, { papel: "usuario", texto }, { papel: "assistente", texto: fala }], []);
      evento("assistente_voz_acao", { correlation_id: correlationId, ok: resultados.every((r) => r.ok), quantas: resultados.length });
      return await dizer(paraVoz(fala));
    }
    if (rota === "recusar") {
      for (const p of pendentes) await decidirProposta(p.id, "recusar", ctx);
      await guardar([...historico, { papel: "usuario", texto }, { papel: "assistente", texto: "Tudo bem, não gravei nada." }], []);
      return await dizer("Tudo bem, não gravei nada.");
    }
    if (rota === "perguntar") {
      await guardar([...historico, { papel: "usuario", texto }, { papel: "assistente", texto: PEDIDO_DE_CONFIRMACAO_EXPLICITA }], pendentes.map((p) => p.id));
      return await dizer(PEDIDO_DE_CONFIRMACAO_EXPLICITA, true);
    }

    // correção ou outro pedido: as propostas antigas não valem mais; só uma proposta nova desta fala pode receber o "sim"
    if (pendentes.length) await encerrarPendentes(pendentes.map((p) => p.id), ctx);

    const { gasto, teto } = await gastoDoMes();
    if (gasto >= teto) {
      evento("assistente_teto", { correlation_id: correlationId, gasto, teto, canal: "voz" });
      return await dizer("O assistente atingiu o teto de gasto do mês. Use o app normalmente.");
    }

    // o assistente fica sabendo da proposta que ainda espera o "sim" (issue #305)
    // as antigas foram recusadas: a IA deve propor DE NOVO, com a intenção completa da fala (seção 3.5)
    const aviso = pendentes.length
      ? `PROPOSTA ANTERIOR CANCELADA PELA CORREÇÃO (não vale mais; proponha de novo com o que a pessoa acabou de dizer, ou pergunte): ${pendentes.map((p) => p.resumo.replace(/\n/g, "; ")).join(" | ")}`
      : "";
    historico = [...historico, { papel: "usuario", texto: aviso ? `${texto}\n\n${aviso}` : texto }];
    const inicio = Date.now();
    const r = await conversar(historico, ctx, { voz: true });
    await registrarUso(userId, r.modelo, r.uso, r.custo, correlationId);
    // as pendentes já foram encerradas acima: só a proposta nova desta fala espera o "sim"
    const aguardando = r.acoes.map((a) => ({ id: a.proposta_id, descricao: a.descricao }));
    const fala = falaDaSiri(r.texto, aguardando.length > 0);
    const descricoes = aguardando.map((a) => `[proposta: ${a.descricao}]`).join("\n");
    await guardar([...historico, { papel: "assistente", texto: [r.texto, descricoes].filter(Boolean).join("\n") }], aguardando.map((a) => a.id));
    evento("assistente_pedido", { correlation_id: correlationId, papel, canal: "voz", modelo: r.modelo, acoes: r.acoes.length, encerradas: pendentes.length, custo: r.custo, ms: Date.now() - inicio });
    return await dizer(fala, aguardando.length > 0 || /\?\s*$/.test(fala));
  } catch (err) {
    evento("bot_erro", { etapa: "assistente_voz", correlation_id: correlationId, erro: String(err).slice(0, 300) });
    return falar("Não consegui responder agora. Tente de novo em instantes.");
  }
}
