-- 233-fechar-tarefas-obsoletas.sql — vigia (#841): tarefas que se resolveram sozinhas fecham sozinhas
-- NÃO aplicada em produção. Requer a 162 (máquina de estados), a 163/230 (rotina_sem_rodar) e a 173 (auditor).
--
--   * fn_tarefas_fechar_obsoletas() (service_role; cron 'fechar-tarefas-obsoletas' a cada 10 min). Só mexe em tarefas
--     'aguardando_humano' e pela transição que fn_tarefa_transicao_valida já permite (aguardando_humano -> concluida/cancelada):
--       - rotina_sem_rodar 'jobid:runid': CONCLUÍDA quando uma execução posterior (runid maior) do mesmo job terminou 'succeeded';
--       - rotina_sem_rodar 'http_timeout:<hora>': CONCLUÍDA quando a última hora tem menos de 5 chamadas pg_net sem resposta;
--       - auditor: CANCELADA quando a viagem da reserva já passou (data de Fortaleza anterior a hoje): não há mais o que corrigir.
--     O motivo vai para o histórico (bot_transicoes) pelo app.tarefa_motivo e em resultado.fechada_sozinha. Devolve as contagens.
--   * Tarefa 'concluida' nunca muda (o gatilho 162 já barra), então o fechamento é definitivo e idempotente.
-- Idempotente.

create or replace function public.fn_tarefas_fechar_obsoletas()
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_http int; v_rot int := 0; v_ht int := 0; v_aud int := 0;
begin
  perform set_config('app.tarefa_motivo', 'rotina voltou a rodar', true);
  update bot_tarefas t
     set estado = 'concluida', resultado = jsonb_build_object('fechada_sozinha', true, 'motivo', 'execução seguinte da rotina deu certo')
   where t.tipo = 'rotina_sem_rodar' and t.estado = 'aguardando_humano' and t.chave ~ '^[0-9]+:[0-9]+$'
     and exists (select 1 from cron.job_run_details d
                  where d.jobid = split_part(t.chave, ':', 1)::bigint and d.runid > split_part(t.chave, ':', 2)::bigint
                    and d.status = 'succeeded');
  get diagnostics v_rot = row_count;

  perform set_config('app.tarefa_motivo', 'chamadas HTTP voltaram a responder', true);
  select count(*) into v_http from net._http_response where status_code is null and created > now() - interval '1 hour';
  if v_http < 5 then
    update bot_tarefas t
       set estado = 'concluida', resultado = jsonb_build_object('fechada_sozinha', true, 'motivo', 'menos de 5 chamadas sem resposta na última hora')
     where t.tipo = 'rotina_sem_rodar' and t.estado = 'aguardando_humano' and t.chave like 'http\_timeout:%';
    get diagnostics v_ht = row_count;
  end if;

  perform set_config('app.tarefa_motivo', 'viagem já passou', true);
  update bot_tarefas t
     set estado = 'cancelada', resultado = jsonb_build_object('fechada_sozinha', true, 'motivo', 'a viagem já passou')
   where t.tipo = 'auditor' and t.estado = 'aguardando_humano'
     and exists (select 1 from reservations r join trips v on v.id = r.trip_id
                  where r.id::text = t.dados ->> 'reservation_id' and v.trip_date < v_hoje);
  get diagnostics v_aud = row_count;

  perform set_config('app.tarefa_motivo', '', true);
  return jsonb_build_object('rotinas', v_rot, 'http', v_ht, 'auditor', v_aud);
end $$;
revoke all on function public.fn_tarefas_fechar_obsoletas() from public, anon, authenticated;
grant execute on function public.fn_tarefas_fechar_obsoletas() to service_role;

do $$
begin
  perform cron.unschedule('fechar-tarefas-obsoletas') where exists (select 1 from cron.job where jobname = 'fechar-tarefas-obsoletas');
  perform cron.schedule('fechar-tarefas-obsoletas', '*/10 * * * *', 'select public.fn_tarefas_fechar_obsoletas();');
end $$;
