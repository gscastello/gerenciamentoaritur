-- Teste 01b: ACHADO (bug real, NÃO corrigido aqui: é produção). rpc_bot_alterar_reserva move a reserva para uma
-- viagem com trips.status = 'cancelada' (deleted_at nulo). O esperado seria recusar. Hoje este teste FALHA com 'BUG: ...'.
-- Quando o bug for corrigido, o resultado passa a ser 'OK: ...'.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_ta uuid; v_tc uuid; v_res uuid; v_r jsonb; v_antes jsonb;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000001') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-03-10', 'ida', v_veic, 4, 'agendada', now()) returning id into v_ta;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-03-11', 'volta', v_veic, 4, 'cancelada', now()) returning id into v_tc;
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object(
    'p_trip_date', '2099-03-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Um',
    'p_customer_phone', '98900000001', 'p_quantity', 2, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-01b-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar reserva de teste falhou: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  v_r := rpc_bot_alterar_reserva(v_conv, v_res, null, '{"trip_date":"2099-03-11","direction":"volta"}'::jsonb, null, null, '[]'::jsonb, v_admin);
  assert not (v_r->>'success')::boolean, 'BUG: reserva movida para viagem com status cancelada: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, 'BUG: reserva mudou apesar da recusa';
  raise exception 'OK: viagem cancelada recusada como destino';
end $$;
