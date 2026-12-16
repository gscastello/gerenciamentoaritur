-- Teste 05: cancelar é UPDATE de status, nunca DELETE; authenticated e anon não apagam nem atualizam reservas direto.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_r jsonb; v_res uuid; v_n int;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000041') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-10', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-10', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Nove', 'p_customer_phone', '98900000041', 'p_quantity', 2, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-05-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;

  -- 1) cancelamento pelo bot: a linha continua, status cancelada, passageiros cancelados, sem deleted_at
  v_r := rpc_bot_cancelar_reserva(v_conv, v_res, v_admin);
  assert (v_r->>'success')::boolean, '1: cancelar: ' || v_r::text;
  assert (select count(*) from reservations where id = v_res) = 1, '1: a linha continua existindo';
  assert (select status from reservations where id = v_res) = 'cancelada', '1: status cancelada';
  assert (select deleted_at from reservations where id = v_res) is null, '1: não é exclusão lógica';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status = 'cancelado') = 2, '1: passageiros cancelados, não apagados';

  -- 2) privilégios da tabela: nem anon nem authenticated têm DELETE/UPDATE; anon nem lê
  assert not has_table_privilege('anon', 'public.reservations', 'delete'), '2: anon sem DELETE';
  assert not has_table_privilege('authenticated', 'public.reservations', 'delete'), '2: authenticated sem DELETE';
  assert not has_table_privilege('authenticated', 'public.reservations', 'update'), '2: authenticated sem UPDATE direto';
  assert not has_table_privilege('anon', 'public.reservations', 'select'), '2: anon sem SELECT';
  assert not has_table_privilege('authenticated', 'public.reservation_passengers', 'delete'), '2: authenticated sem DELETE em passageiros';

  -- 3) na prática, como authenticated e como anon: DELETE é negado e a linha continua
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    delete from reservations where id = v_res;
    reset role;
    raise exception 'FALHOU: authenticated conseguiu executar DELETE';
  exception when insufficient_privilege then reset role;
  end;
  set local role anon;
  begin
    delete from reservations where id = v_res;
    reset role;
    raise exception 'FALHOU: anon conseguiu executar DELETE';
  exception when insufficient_privilege then reset role;
  end;
  assert (select count(*) from reservations where id = v_res) = 1, '3: a reserva continua lá';

  raise exception 'OK: cancelamento é UPDATE de status e DELETE é negado a anon/authenticated';
end $$;
