-- Teste 01: rpc_bot_alterar_reserva é atômica (viagem + quantidade) e não deixa estado parcial.
-- Dados 100% sintéticos, criados dentro da transação; o raise final desfaz tudo. Esperado: 'OK: ...'.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv  uuid; v_ta uuid; v_tb uuid; v_res uuid; v_r jsonb;
  v_antes jsonb; v_n int; v_aud int;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000001') returning id into v_conv;
  -- viagens de teste: Ida e Volta com 4 lugares (confirmadas = capacidade real)
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-03-10', 'ida', v_veic, 4, 'agendada', now()) returning id into v_ta;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-03-10', 'volta', v_veic, 4, 'agendada', now()) returning id into v_tb;

  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object(
    'p_trip_date', '2099-03-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Um',
    'p_customer_phone', '98900000001', 'p_quantity', 2, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-01-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar reserva de teste falhou: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;

  -- 1) sucesso: quantidade 2 -> 3 na mesma viagem, com auditoria da alteração
  select count(*) into v_aud from audit_logs where entity_id = v_res and after_data->>'acao' = 'alterada';
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, null, 3, null, '["quantidade"]'::jsonb, v_admin);
  assert (v_r->>'success')::boolean, 'alterar quantidade deveria dar certo: ' || v_r::text;
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 3, '1: 3 passageiros ativos';
  assert (select count(*) from audit_logs where entity_id = v_res and after_data->>'acao' = 'alterada') = v_aud + 1, '1: auditoria gravada na mesma transação';

  -- 2) quantidade acima das vagas reais (4 lugares): recusa e nada muda
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  select count(*) into v_n from reservation_passengers where reservation_id = v_res;
  select count(*) into v_aud from audit_logs where entity_id = v_res and after_data->>'acao' = 'alterada';
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, null, 9, null, '[]'::jsonb, v_admin);
  assert not (v_r->>'success')::boolean, '2: deveria recusar quantidade 9';
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '2: reserva idêntica antes/depois';
  assert (select count(*) from reservation_passengers where reservation_id = v_res) = v_n, '2: passageiros intactos';
  assert (select count(*) from audit_logs where entity_id = v_res and after_data->>'acao' = 'alterada') = v_aud, '2: recusa não grava auditoria de alteração';

  -- 3) Ida -> Volta com a quantidade final cabendo: viagem e quantidade juntas
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, '{"trip_date":"2099-03-10","direction":"volta"}'::jsonb, 4, null, '["viagem","quantidade"]'::jsonb, v_admin);
  assert (v_r->>'success')::boolean, '3: mover e aumentar deveria dar certo: ' || v_r::text;
  assert (select trip_id from reservations where id = v_res) = v_tb, '3: reserva na Volta';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 4, '3: 4 passageiros ativos';

  -- 4) destino cheio (outra reserva de 2 na Ida; a nossa tem 4): mover recusa e nada muda
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object(
    'p_trip_date', '2099-03-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Dois',
    'p_customer_phone', '98900000002', 'p_quantity', 2, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-01-b', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, '4: reserva de apoio: ' || v_r::text;
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, '{"trip_date":"2099-03-10","direction":"ida"}'::jsonb, null, null, '[]'::jsonb, v_admin);
  assert not (v_r->>'success')::boolean, '4: Ida tem só 2 vagas, a reserva tem 4: deveria recusar';
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '4: reserva idêntica após a recusa';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 4, '4: passageiros intactos';

  -- 5) erro no meio (direção inválida estoura o cast): a exceção sobe e o estado não fica parcial
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  begin
    perform rpc_bot_alterar_reserva(v_conv, v_res, '{"street":"Rua Parcial"}'::jsonb, '{"trip_date":"2099-03-10","direction":"lado"}'::jsonb, 3, null, '[]'::jsonb, v_admin);
    raise exception 'FALHOU: direção inválida deveria estourar';
  exception when invalid_text_representation then null;
  end;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '5: sem estado parcial após exceção';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 4, '5: passageiros intactos';

  -- 6) erro tratado dentro da edição (valor inválido): devolve falha e não aplica a quantidade
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, '{"payment_method":"inexistente"}'::jsonb, null, 3, null, '[]'::jsonb, v_admin);
  assert not (v_r->>'success')::boolean, '6: forma de pagamento inválida deveria falhar';
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '6: reserva idêntica';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 4, '6: quantidade não aplicada';

  -- 7) reserva inexistente
  v_r := rpc_bot_alterar_reserva(v_conv, gen_random_uuid(), null, null, 2, null, '[]'::jsonb, v_admin);
  assert not (v_r->>'success')::boolean, '7: reserva inexistente deveria falhar';

  raise exception 'OK: alteração atômica viagem+quantidade';
end $$;
