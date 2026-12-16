-- Teste 03: a trava da viagem impede passar da capacidade e a recusa não deixa rastro.
-- LIMITAÇÃO: simulado em SERIE numa só sessão. Não é corrida real entre duas conexões: o que se prova aqui é a REGRA
-- (fn_check_trip_capacity conta os lugares do banco, com `select ... for update` na linha da viagem, e recusa); a
-- serialização entre sessões vem desse for update (não há pg_advisory_xact_lock) e só um teste de carga com duas
-- conexões provaria a espera real.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_tid uuid; v_r jsonb; v_args jsonb; v_locks int;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000021') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-05-10', 'ida', v_veic, 4, 'agendada', now()) returning id into v_tid;
  v_args := jsonb_build_object('p_trip_date', '2099-05-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Quatro',
    'p_customer_phone', '98900000021', 'p_quantity', 3, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-03-a', 'p_extra_data', '{"origem":"agente"}'::jsonb);

  -- 1) a primeira (3 de 4) entra
  v_r := rpc_bot_criar_reserva(v_conv, v_args);
  assert (v_r->>'success')::boolean, '1: 3 de 4 deveria entrar: ' || v_r::text;
  assert (select occupied from v_trip_occupancy where trip_id = v_tid) = 3, '1: 3 ocupados';

  -- 2) a segunda (2) somaria 5 > 4: recusada com a vaga real do banco, e sem reserva nem passageiro órfão
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_customer_name":"Teste Sintetico Cinco","p_customer_phone":"98900000022","p_quantity":2,"p_whatsapp_source_message_id":"teste-03-b"}'::jsonb);
  assert not (v_r->>'success')::boolean, '2: deveria recusar: ' || v_r::text;
  assert v_r->>'message' like 'CAPACIDADE_EXCEDIDA%', '2: motivo é a capacidade do banco: ' || v_r::text;
  assert v_r->>'message' like '%4 de 4%', '2: mensagem traz a ocupação real do banco (4 de 4 ao chegar no 2º passageiro): ' || v_r::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'teste-03-b'), '2: nenhuma reserva gravada';
  assert (select occupied from v_trip_occupancy where trip_id = v_tid) = 3, '2: ocupação continua 3';

  -- 3) a vaga que sobrou (1) ainda é vendida: a recusa não travou nada
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_customer_name":"Teste Sintetico Seis","p_customer_phone":"98900000023","p_quantity":1,"p_whatsapp_source_message_id":"teste-03-c"}'::jsonb);
  assert (v_r->>'success')::boolean, '3: a última vaga deveria entrar: ' || v_r::text;
  assert (select occupied from v_trip_occupancy where trip_id = v_tid) = 4, '3: viagem cheia (4 de 4)';

  -- 4) cheia: mais um é recusado; o bot enxerga 0 vaga pelo banco (fn_vagas_para_o_bot)
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_customer_name":"Teste Sintetico Sete","p_customer_phone":"98900000024","p_quantity":1,"p_whatsapp_source_message_id":"teste-03-d"}'::jsonb);
  assert not (v_r->>'success')::boolean, '4: viagem cheia deveria recusar';
  assert (fn_vagas_para_o_bot('2099-05-10', 'ida')->>'available')::int = 0, '4: vagas do bot = 0';

  -- 5) a trava é o lock de linha da viagem: depois de criar, esta transação segura a linha (FOR UPDATE)
  select count(*) into v_locks from pg_locks l
    join pg_class c on c.oid = l.relation and c.relname = 'trips'
   where l.pid = pg_backend_pid() and l.mode = 'RowShareLock' and l.granted;
  assert v_locks >= 1, '5: lock de linha em trips presente (RowShareLock)';

  raise exception 'OK: trava na viagem impede passar da capacidade';
end $$;
