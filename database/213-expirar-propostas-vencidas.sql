-- 213 — Proposta 'aguardando' vencida que ninguém decide vira 'expirada' sozinha (Arion, #841, auditoria de aceite risco 6).
-- Antes só expirava quando alguém tentava confirmar (196). Agora uma varredura barata (pg_cron, a cada 10 min, índice por estado) marca
-- as vencidas com motivo 'EXPIRADA', sem ator (decidida_por nulo = sistema). O histórico (bot_transicoes) e a limpeza do texto de
-- memória (208) disparam pelos gatilhos de sempre. Só mexe em 'aguardando' com expira_em no passado. Idempotente.
create or replace function public.fn_expirar_propostas_vencidas()
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_n integer;
begin
  update assistente_propostas
     set estado = 'expirada', motivo = 'EXPIRADA', decidida_em = now()
   where estado = 'aguardando' and expira_em <= now();
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.fn_expirar_propostas_vencidas() from public, anon, authenticated, service_role;

do $$
begin
  perform cron.unschedule('assistente-propostas-expirar') where exists (select 1 from cron.job where jobname = 'assistente-propostas-expirar');
  perform cron.schedule('assistente-propostas-expirar', '*/10 * * * *', $job$ select public.fn_expirar_propostas_vencidas() $job$);
end $$;
