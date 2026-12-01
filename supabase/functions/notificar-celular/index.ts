// supabase/functions/notificar-celular/index.ts
//
// Manda um aviso do sino para o celular de quem deve receber (issue #570). Chamada só pelo
// gatilho trg_aviso_para_o_celular (database/145), com a chave da rotina do revisor (x-rotina).
// Quem recebe sai de fn_aparelhos_do_aviso (tipo escolhido pelo admin, pendência só a urgente,
// mesma regra de quem vê no sino). Aparelho que não existe mais (404/410) é apagado.
//
// Deploy: verify_jwt = false (confere a x-rotina). Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.

import webpush from "npm:web-push@3.6.7";
import { aparelhoMorto, conteudoDoCelular } from "../_shared/celularPuro.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";

const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const evento = (nome: string, dados: Record<string, unknown>) => console.log(JSON.stringify({ evento: nome, ...dados }));

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ success: false, message: "Método não permitido." }, 405);
  const chave = req.headers.get("x-rotina") ?? "";
  if (!chave) return json({ success: false, message: "Não autorizado." }, 401);
  const { data: autorizada } = await supabaseAdmin.rpc("fn_rotina_autorizada", { p_nome: "revisor", p_token: chave });
  if (autorizada !== true) return json({ success: false, message: "Não autorizado." }, 401);
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    evento("celular_erro", { motivo: "sem_chaves_vapid" });
    return json({ success: false, message: "Faltam as chaves VAPID." }, 500);
  }

  let id = "";
  try {
    id = String((await req.json())?.id ?? "");
  } catch {
    /* corpo inválido cai no teste abaixo */
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ success: false, message: "Pedido inválido." }, 400);

  const { data: aviso, error: e1 } = await supabaseAdmin
    .from("app_notifications")
    .select("id, kind, title, body, trip_date, direction, meta")
    .eq("id", id)
    .maybeSingle();
  const { data: aparelhos, error: e2 } = await supabaseAdmin.rpc("fn_aparelhos_do_aviso", { p_id: id });
  if (e1 || e2 || !aviso) {
    evento("celular_erro", { id, motivo: (e1 ?? e2)?.message ?? "aviso_nao_achado" });
    return json({ success: false, message: "Aviso não encontrado." }, 404);
  }

  webpush.setVapidDetails("https://gerenciamentoaritur.vercel.app", VAPID_PUBLIC, VAPID_PRIVATE);
  // "hoje" no fuso da operação (Maranhão), para "volta de hoje" / "de amanhã"
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Fortaleza" }).format(new Date());
  const conteudo = JSON.stringify(conteudoDoCelular(aviso, hoje));
  let enviados = 0;
  let mortos = 0;
  let falhas = 0;
  await Promise.all(
    // deno-lint-ignore no-explicit-any
    (aparelhos ?? []).map(async (a: any) => {
      try {
        await webpush.sendNotification(
          { endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } },
          conteudo,
          { TTL: 60 * 60 * 12, urgency: "high" },
        );
        enviados += 1;
      } catch (e) {
        const status = Number((e as { statusCode?: number })?.statusCode ?? 0);
        if (aparelhoMorto(status)) {
          mortos += 1;
          await supabaseAdmin.from("push_aparelhos").delete().eq("endpoint", a.endpoint);
        } else {
          falhas += 1;
          evento("celular_erro", { id, status, motivo: String((e as Error)?.message ?? e).slice(0, 200) });
        }
      }
    }),
  );
  evento("celular_aviso_enviado", { id, kind: aviso.kind, enviados, mortos, falhas });
  return json({ success: true, enviados, mortos, falhas });
});
