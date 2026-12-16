-- Teste 02: idempotência da criação (wa_message_id) e da operação (chave). Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_r jsonb; v_r2 jsonb; v_id uuid; v_op1 bot_operacoes; v_op2 bot_operacoes;
  v_args jsonb;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000011') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-04-10', 'ida', v_veic, 10, 'agendada', now()), ('2099-04-10', 'volta', v_veic, 10, 'agendada', now());
  v_args := jsonb_build_object('p_trip_date', '2099-04-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Tres',
    'p_customer_phone', '98900000011', 'p_quantity', 1, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-02-ida', 'p_extra_data', '{"origem":"agente"}'::jsonb);

  -- 1) a mesma chave duas vezes: uma só reserva, a segunda devolve a mesma
  v_r := rpc_bot_criar_reserva(v_conv, v_args);
  v_r2 := rpc_bot_criar_reserva(v_conv, v_args);
  assert (v_r->>'success')::boolean and v_r->>'message' = 'created', '1: primeira deveria criar: ' || v_r::text;
  assert (v_r2->>'success')::boolean and v_r2->>'message' = 'idempotent_replay', '1: segunda deveria ser replay: ' || v_r2::text;
  assert v_r->>'reservation_id' = v_r2->>'reservation_id', '1: mesma reserva nas duas chamadas';
  assert (select count(*) from reservations where whatsapp_source_message_id = 'teste-02-ida') = 1, '1: uma só linha em reservations';
  assert (select count(*) from reservation_passengers where reservation_id = (v_r->>'reservation_id')::uuid) = 1, '1: um só passageiro';

  -- 2) chaves por viagem (Ida/Volta) para o mesmo cliente: duas reservas distintas
  v_r2 := rpc_bot_criar_reserva(v_conv, v_args || '{"p_direction":"volta","p_whatsapp_source_message_id":"teste-02-volta"}'::jsonb);
  assert (v_r2->>'success')::boolean and v_r2->>'message' = 'created', '2: a Volta é outra viagem e outra chave: ' || v_r2::text;
  assert v_r2->>'reservation_id' <> v_r->>'reservation_id', '2: reservas distintas';
  assert (select count(distinct trip_id) from reservations where whatsapp_source_message_id in ('teste-02-ida','teste-02-volta')) = 2, '2: em viagens diferentes';

  -- 3) chave nova, mesma pessoa, mesma viagem, sem autorização: barrada como duplicada (nada é criado)
  v_r2 := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-02-dup"}'::jsonb);
  assert not (v_r2->>'success')::boolean and v_r2->>'code' = 'RESERVA_DUPLICADA', '3: deveria barrar duplicada: ' || v_r2::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'teste-02-dup'), '3: nada foi gravado';

  -- 4) compra legítima adicional (chave nova + permitir_duplicada): segunda reserva permitida
  v_r2 := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-02-extra","p_extra_data":{"origem":"agente","permitir_duplicada":"true"}}'::jsonb);
  assert (v_r2->>'success')::boolean and v_r2->>'message' = 'created', '4: compra adicional legítima deveria passar: ' || v_r2::text;
  assert (select count(*) from reservations where trip_id = (select trip_id from reservations where whatsapp_source_message_id = 'teste-02-ida') and deleted_at is null) = 2, '4: duas reservas na Ida';

  -- 5) operação do bot: a mesma chave duas vezes é uma linha só e 'concluida' não muda mais
  v_op1 := rpc_operacao_registrar('teste-02-op', v_conv, 'criar', null, 'em_execucao');
  v_op2 := rpc_operacao_registrar('teste-02-op', v_conv, 'criar', null, 'em_execucao');
  assert v_op1.id = v_op2.id, '5: mesma operação';
  v_op2 := rpc_operacao_registrar('teste-02-op', v_conv, 'criar', null, 'concluida');
  assert v_op2.estado = 'concluida', '5: concluiu';
  v_op2 := rpc_operacao_registrar('teste-02-op', v_conv, 'criar', null, 'falhou');
  assert v_op2.estado = 'concluida', '5: concluida não volta atrás';
  assert (select count(*) from bot_operacoes where chave = 'teste-02-op') = 1, '5: uma só linha por chave';

  raise exception 'OK: idempotência de criação e de operação';
end $$;
