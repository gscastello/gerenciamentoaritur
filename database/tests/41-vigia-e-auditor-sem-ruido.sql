-- Teste 41: vigia exige 5 timeouts na hora e auditor não abre tarefa por "sem conversa"/"desembarque" (230, #841).
-- Falha contra a 163/173 e passa na 230. Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_auditor_token');
  v_conv uuid; v_r jsonb; v_res uuid; v_n int;
begin
  -- 1) vigia: 4 timeouts na hora não abrem tarefa; o quinto abre UMA
  delete from net._http_response;
  insert into net._http_response (id, status_code, created) select g, null, now() - interval '30 minutes' from generate_series(9001, 9004) g;
  perform fn_vigiar_tarefas();
  select count(*) into v_n from bot_tarefas where tipo = 'rotina_sem_rodar' and chave like 'http_timeout:%'
     and criado_em > now() - interval '1 minute';
  assert v_n = 0, '1: 4 timeouts não abrem tarefa (' || v_n || ')';
  insert into net._http_response (id, status_code, created) values (9005, null, now() - interval '40 minutes');
  perform fn_vigiar_tarefas();
  perform fn_vigiar_tarefas();
  select count(*) into v_n from bot_tarefas where tipo = 'rotina_sem_rodar' and chave like 'http_timeout:%'
     and criado_em > now() - interval '1 minute';
  assert v_n = 1, '1: 5 timeouts abrem uma tarefa só (' || v_n || ')';

  -- 2) auditor: "sem conversa" e "desembarque não informado" só registram; problema real abre tarefa
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000411') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-07-21', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-21', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Quarenta', 'p_customer_phone', '98900000411', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-41-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'Reserva sem conversa registrada');
  assert exists (select 1 from auditoria_reservas where reservation_id = v_res), '2: registrou na auditoria';
  assert not exists (select 1 from bot_tarefas where tipo = 'auditor' and chave = 'auditor:' || v_res), '2: sem conversa não vira tarefa';
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'Desembarque não informado pelo cliente');
  assert not exists (select 1 from bot_tarefas where tipo = 'auditor' and chave = 'auditor:' || v_res), '2: desembarque não informado não vira tarefa';
  perform fn_auditor_registrar(v_tok, v_res, 'erro', 'Cliente pediu Volta 27/12 e só a Ida existe');
  assert exists (select 1 from bot_tarefas where tipo = 'auditor' and chave = 'auditor:' || v_res and estado = 'aguardando_humano'), '2: problema real vira tarefa';

  raise exception 'OK: vigia e auditor sem ruído';
end $$;
