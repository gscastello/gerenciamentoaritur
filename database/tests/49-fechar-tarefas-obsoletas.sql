-- Teste 49: tarefas que se resolveram sozinhas fecham sozinhas (233, #841). Falha contra a 232 (a função não existe) e passa na 233.
-- Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_r jsonb; v_res uuid; v_job bigint; v_job2 bigint; v_j jsonb; v_hora text := to_char(now(), 'YYYY-MM-DD HH24');
begin
  assert not has_function_privilege('anon', 'public.fn_tarefas_fechar_obsoletas()', 'execute')
     and has_function_privilege('service_role', 'public.fn_tarefas_fechar_obsoletas()', 'execute'), 'grants';
  assert exists (select 1 from cron.job where jobname = 'fechar-tarefas-obsoletas'), 'cron agendado';

  -- rotinas: falha antiga com execução posterior ok fecha; falha sem execução posterior ok fica; sucesso ANTERIOR não vale
  insert into cron.job (jobname, schedule, command) values ('teste-49-a', '* * * * *', 'select 1') returning jobid into v_job;
  insert into cron.job (jobname, schedule, command) values ('teste-49-b', '* * * * *', 'select 1') returning jobid into v_job2;
  insert into cron.job_run_details (jobid, runid, status, start_time) values
    (v_job, 990001, 'failed', now() - interval '2 hours'), (v_job, 990002, 'succeeded', now() - interval '1 hour'),
    (v_job2, 990003, 'succeeded', now() - interval '3 hours'), (v_job2, 990004, 'failed', now() - interval '1 hour');
  insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade) values
    ('rotina_sem_rodar', v_job || ':990001', 'falhou a', 'equipe', 'aguardando_humano', 'media'),
    ('rotina_sem_rodar', v_job2 || ':990004', 'falhou b', 'equipe', 'aguardando_humano', 'media');
  -- http_timeout: 5 sem resposta na hora = fica; depois de normalizar = fecha
  delete from net._http_response;
  insert into net._http_response (id, status_code, created) select g, null, now() - interval '10 minutes' from generate_series(9101, 9105) g;
  insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade) values
    ('rotina_sem_rodar', 'http_timeout:' || v_hora, 'timeout', 'equipe', 'aguardando_humano', 'media');
  -- auditor: viagem futura fica; passada cancela
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900004901') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-07-23', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-23', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico 491', 'p_customer_phone', '98900004901', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-49-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade, dados) values
    ('auditor', 'auditor:' || v_res, 'achado', 'equipe', 'aguardando_humano', 'media', jsonb_build_object('reservation_id', v_res));

  v_j := fn_tarefas_fechar_obsoletas();
  assert (select estado from bot_tarefas where chave = v_job || ':990001') = 'concluida', '1: execução seguinte ok fecha: ' || v_j::text;
  assert (select resultado ->> 'fechada_sozinha' from bot_tarefas where chave = v_job || ':990001') = 'true', '1: marcado como fechada sozinha';
  assert (select estado from bot_tarefas where chave = v_job2 || ':990004') = 'aguardando_humano', '1: sem execução posterior ok fica';
  assert (select estado from bot_tarefas where chave = 'http_timeout:' || v_hora) = 'aguardando_humano', '2: 5 timeouts na hora: fica';
  assert (select estado from bot_tarefas where chave = 'auditor:' || v_res) = 'aguardando_humano', '3: viagem futura: fica';
  assert exists (select 1 from bot_transicoes where entidade = 'tarefa' and para = 'concluida'
                   and entidade_id = (select id from bot_tarefas where chave = v_job || ':990001') and motivo = 'rotina voltou a rodar'), '1: histórico com motivo';

  delete from net._http_response;
  update trips set trip_date = (now() at time zone 'America/Fortaleza')::date - 1 where trip_date = '2099-07-23';
  v_j := fn_tarefas_fechar_obsoletas();
  assert (select estado from bot_tarefas where chave = 'http_timeout:' || v_hora) = 'concluida', '2: timeouts normalizados: fecha: ' || v_j::text;
  assert (select estado from bot_tarefas where chave = 'auditor:' || v_res) = 'cancelada', '3: viagem passou: cancela: ' || v_j::text;
  assert (select estado from bot_tarefas where chave = v_job2 || ':990004') = 'aguardando_humano', '4: a outra segue aberta';

  -- idempotente: nada novo na segunda rodada
  v_j := fn_tarefas_fechar_obsoletas();
  assert (v_j ->> 'rotinas')::int = 0 and (v_j ->> 'http')::int = 0 and (v_j ->> 'auditor')::int = 0, '5: idempotente: ' || v_j::text;

  raise exception 'OK: fecha sozinha rotina_sem_rodar (execução seguinte ok, timeouts normalizados) e auditor de viagem passada, pelas transições válidas';
end $$;
