-- Teste 04: fn_bot_pode_agir e as três RPCs de gravação (criar, alterar, cancelar) respeitam o modo da conversa.
-- LIMITAÇÃO: "humano assume entre a checagem e a gravação" é simulado em série (muda o modo e chama a gravação);
-- a serialização real com rpc_transfer_to_human vem do `for share` na conversa e exigiria duas conexões para provar.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_outra uuid; v_r jsonb; v_res uuid; v_antes jsonb; v_args jsonb;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = '{"grupos":[],"piloto":{"ligado":false,"teto_usd_dia":1},"teto_usd_mes":120,"lugares_sem_confirmacao":31}' where key = 'bot_autonomia';
  insert into whatsapp_conversations (phone) values ('98900000031') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-06-10', 'ida', v_veic, 10, 'agendada', now());
  v_args := jsonb_build_object('p_trip_date', '2099-06-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Oito',
    'p_customer_phone', '98900000031', 'p_quantity', 2, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-04-a', 'p_extra_data', '{"origem":"agente"}'::jsonb);

  -- 1) conversa em modo ia: pode agir e cria
  assert fn_bot_pode_agir(v_conv) is null, '1: modo ia deveria poder agir';
  v_r := rpc_bot_criar_reserva(v_conv, v_args);
  assert (v_r->>'success')::boolean, '1: criar em modo ia: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;

  -- 2) conversa em atendimento humano: as três gravações são recusadas e nada muda
  update whatsapp_conversations set attendance_mode = 'humano' where id = v_conv;
  assert fn_bot_pode_agir(v_conv) like '%humano%', '2: humano deveria recusar';
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, null, 3, null, '[]'::jsonb, v_admin);
  assert v_r->>'code' = 'BOT_NAO_PODE_AGIR' and not (v_r->>'success')::boolean, '2: alterar recusado: ' || v_r::text;
  v_r := rpc_bot_cancelar_reserva(v_conv, v_res, v_admin);
  assert v_r->>'code' = 'BOT_NAO_PODE_AGIR' and not (v_r->>'success')::boolean, '2: cancelar recusado: ' || v_r::text;
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-04-b","p_customer_phone":"98900000032"}'::jsonb);
  assert v_r->>'code' = 'BOT_NAO_PODE_AGIR' and not (v_r->>'success')::boolean, '2: criar recusado: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '2: reserva idêntica';
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'teste-04-b'), '2: nada criado';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status = 'confirmado') = 2, '2: passageiros intactos';

  -- 3) humano assume ENTRE a checagem e a gravação: a checagem passou, o modo muda, a gravação é recusada
  update whatsapp_conversations set attendance_mode = 'ia' where id = v_conv;
  assert fn_bot_pode_agir(v_conv) is null, '3: checagem passa em modo ia';
  update whatsapp_conversations set attendance_mode = 'humano' where id = v_conv;
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, null, 3, null, '[]'::jsonb, v_admin);
  assert v_r->>'code' = 'BOT_NAO_PODE_AGIR', '3: gravação recusada após a troca: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '3: reserva idêntica';
  update whatsapp_conversations set attendance_mode = 'ia' where id = v_conv;

  -- 4) modo geral manual vale para todas as conversas
  update settings set value = '{"mode":"manual"}' where key = 'attendance_mode';
  assert fn_bot_pode_agir(v_conv) like '%humano%', '4: modo manual global recusa';
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  assert fn_bot_pode_agir(v_conv) is null, '4: volta ao normal';

  -- 5) a equipe escreveu há menos de 10 minutos: recusa; há mais de 10: libera
  update whatsapp_conversations set equipe_escreveu_em = now() - interval '2 minutes' where id = v_conv;
  assert fn_bot_pode_agir(v_conv) like '%10 minutos%', '5: equipe recente recusa';
  update whatsapp_conversations set equipe_escreveu_em = now() - interval '11 minutes' where id = v_conv;
  assert fn_bot_pode_agir(v_conv) is null, '5: equipe antiga libera';

  -- 6) piloto ligado e passageiro fora da lista: recusa
  update settings set value = '{"grupos":[],"piloto":{"ligado":true,"teto_usd_dia":1},"teto_usd_mes":120,"lugares_sem_confirmacao":31}' where key = 'bot_autonomia';
  assert fn_bot_pode_agir(v_conv) like '%fora do piloto%', '6: fora do piloto recusa';
  update settings set value = '{"grupos":[],"piloto":{"ligado":false,"teto_usd_dia":1},"teto_usd_mes":120,"lugares_sem_confirmacao":31}' where key = 'bot_autonomia';

  -- 6b) conversa de outro telefone não altera nem cancela a reserva
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  insert into whatsapp_conversations (phone) values ('98900000035') returning id into v_outra;
  v_r := rpc_bot_alterar_reserva(v_outra, v_res, null, null, 3, null, '[]'::jsonb, v_admin);
  assert v_r->>'code' = 'RESERVA_NAO_E_DO_CLIENTE', '6b: alterar de outro: ' || v_r::text;
  v_r := rpc_bot_cancelar_reserva(v_outra, v_res, v_admin);
  assert v_r->>'code' = 'RESERVA_NAO_E_DO_CLIENTE', '6b: cancelar de outro: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '6b: reserva idêntica';

  -- 7) conversa inexistente ou apagada
  assert fn_bot_pode_agir(gen_random_uuid()) = 'conversa não encontrada', '7: inexistente';
  update whatsapp_conversations set deleted_at = now() where id = v_conv;
  assert fn_bot_pode_agir(v_conv) = 'conversa não encontrada', '7: apagada';

  raise exception 'OK: autorização do bot por modo, equipe, piloto e troca no meio';
end $$;
