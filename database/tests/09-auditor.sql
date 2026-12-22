-- Teste 09: auditor em sombra (173). Só dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_auditor_token');
  v_conv uuid; v_r jsonb; v_res uuid; v_antes text;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000091') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-20', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-20', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Auditor', 'p_customer_phone', '98900000091', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-09-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  select to_jsonb(r)::text into v_antes from reservations r where id = v_res;

  -- 1) chave errada não lê nem grava
  begin
    perform fn_auditor_fila('errada');
    raise exception 'BUG: fila sem chave';
  exception when insufficient_privilege then null; end;
  begin
    perform fn_auditor_registrar('errada', v_res, 'ok');
    raise exception 'BUG: registrar sem chave';
  exception when insufficient_privilege then null; end;

  -- 2) conversa mexida há menos de 10 min espera; parada entra, sem nome nem telefone
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content) values (v_conv, 990091, 'cliente', 'meu numero 98900000091');
  assert not exists (select 1 from fn_auditor_pendentes() where reservation_id = v_res), '2: conversa ativa espera';
  update bot_observations set created_at = now() - interval '20 minutes' where conversation_id = v_conv;
  assert exists (select 1 from fn_auditor_pendentes() where reservation_id = v_res), '2: conversa parada entra';
  v_r := fn_auditor_fila(v_tok, 50);
  assert v_r::text not like '%98900000091%' and v_r::text not like '%Teste Sintetico%', '2: sem telefone/nome';

  -- 3) registrar: sai da fila, uma tarefa só, reserva intacta
  perform fn_auditor_registrar(v_tok, v_res, 'erro', repeat('x', 400));
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'de novo');
  assert not exists (select 1 from fn_auditor_pendentes() where reservation_id = v_res), '3: auditada sai';
  assert (select count(*) from bot_tarefas where tipo = 'auditor' and chave = 'auditor:' || v_res
          and estado = 'aguardando_humano' and length(descricao) = 300) = 1, '3: uma tarefa';
  assert (select to_jsonb(r)::text from reservations r where id = v_res) = v_antes, '3: sombra não muda a reserva';

  -- 3b) erro em viagem futura: uma pendência no app, sem duplicar; dúvida e viagem passada não abrem
  perform fn_auditor_registrar(v_tok, v_res, 'erro', 'repetido');
  assert (select count(*) from v_pendencias_atendimento where meta->>'reservation_id' = v_res::text) = 1, '3b: uma pendência';
  update support_tickets set status = 'resolvida' where meta->>'reservation_id' = v_res::text;
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'x');
  update trips set trip_date = '2000-07-20' where trip_date = '2099-07-20' and direction = 'ida';
  perform fn_auditor_registrar(v_tok, v_res, 'erro', 'passada');
  assert not exists (select 1 from v_pendencias_atendimento where meta->>'reservation_id' = v_res::text), '3b: dúvida/passada sem pendência';
  update trips set trip_date = '2099-07-20' where trip_date = '2000-07-20' and direction = 'ida';

  -- 4) revisor mexeu depois da auditoria: volta
  insert into revisoes_reservas (customer_id, assinatura, resultado, revisado_em)
    select customer_id, 'teste-09', 'corrigida', now() + interval '1 second' from reservations where id = v_res;
  assert exists (select 1 from fn_auditor_pendentes() where reservation_id = v_res), '4: volta para a fila';

  -- 5) permissões
  assert not has_table_privilege('anon', 'public.auditoria_reservas', 'select'), '5: anon sem SELECT';
  assert not has_function_privilege('anon', 'public.fn_auditor_disparar()', 'execute'), '5: anon não dispara';
  assert not has_function_privilege('anon', 'public.fn_auditor_pendentes()', 'execute'), '5: anon sem pendentes';

  raise exception 'OK: auditor em sombra';
end $$;
