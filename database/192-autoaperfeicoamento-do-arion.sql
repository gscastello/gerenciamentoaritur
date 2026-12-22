-- 191-autoaperfeicoamento-do-arion.sql — Arion P3 (issue #833). Idempotente, sem grant novo.
--   * bot_learnings.origem aceita 'arion' (lição proposta a partir das correções recorrentes da equipe).
--   * Rotina diária (04:50) chama sentinela-pedidos com {"autoaperfeicoar":1}: grava lições `proposta` já testadas
--     offline (sem IA paga). Nada vira `ativa` sozinho: a ativação é do dono (bot_licoes_trava).
alter table public.bot_learnings drop constraint if exists bot_learnings_origem_check;
alter table public.bot_learnings add constraint bot_learnings_origem_check
  check (origem in ('aprendizado_ia', 'equipe', 'dono', 'arion'));

do $$
declare v_job bigint;
begin
  select jobid into v_job from cron.job where jobname = 'arion-autoaperfeicoamento';
  if v_job is not null then perform cron.unschedule(v_job); end if;
  perform cron.schedule(
    'arion-autoaperfeicoamento',
    '50 4 * * *',
    $cmd$
      select net.http_post(
        url := 'https://szwnsacgpsvioswrelqo.supabase.co/functions/v1/sentinela-pedidos',
        headers := jsonb_build_object(
          'content-type', 'application/json',
          'x-rotina', (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_revisor_token')
        ),
        body := '{"autoaperfeicoar":1}'::jsonb,
        timeout_milliseconds := 20000
      );
    $cmd$
  );
end $$;
