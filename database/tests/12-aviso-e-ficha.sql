-- Teste 12: aviso "em cima da hora" (182) e ficha do cliente (183). Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_r jsonb; v_res uuid; v_cli uuid; v_trip uuid; v_ficha jsonb;
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true); -- fora do Supabase a sessão não é "postgres"
  -- 1) janela: 2099-07-22 é quarta (Ida 05:00); 2099-07-20 é segunda (04:00)
  assert fn_em_cima_da_hora('2099-07-22', 'ida', '2099-07-22 03:30-03'), '1: 1h30 antes';
  assert not fn_em_cima_da_hora('2099-07-22', 'ida', '2099-07-22 02:30-03'), '1: 2h30 antes';
  assert fn_em_cima_da_hora('2099-07-20', 'ida', '2099-07-20 02:30-03'), '1: segunda sai antes';
  assert not fn_em_cima_da_hora('2099-07-22', 'volta', '2099-07-22 14:30-03'), '1: depois da janela';

  -- 2) reserva em viagem em rota hoje avisa uma vez por ação; viagem distante não avisa
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000094') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-22', 'ida', v_veic, 10, 'agendada', now()), ('2099-07-29', 'ida', v_veic, 10, 'agendada', now());
  select id into v_trip from trips where trip_date = v_hoje and direction = 'volta' and deleted_at is null;
  if v_trip is null then
    insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
      values (v_hoje, 'volta', v_veic, 10, 'em_andamento', now()) returning id into v_trip;
  else
    update trips set status = 'em_andamento', finished_at = null, sales_closed_at = null, capacity = 60 where id = v_trip;
  end if;
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-22', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Ficha', 'p_customer_phone', '98900000094', 'p_quantity', 1, 'p_unit_price', 10,
    'p_route_point_code', 'busca', 'p_pickup_neighborhood', 'Bairro Teste', 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-12-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  select customer_id into v_cli from reservations where id = v_res;
  assert not exists (select 1 from app_notifications where reservation_id = v_res and kind = 'em_cima_da_hora'), '2: viagem distante';

  update reservations set trip_id = v_trip,
    route_point_id = (select id from route_points where direction = 'volta' and code = 'pirapemas' and deleted_at is null) where id = v_res;
  assert (select count(*) from app_notifications where reservation_id = v_res and kind = 'em_cima_da_hora') = 1, '2: entrou na viagem em rota';
  update reservations set status = 'cancelada' where id = v_res;
  assert (select count(*) from app_notifications where reservation_id = v_res and kind = 'em_cima_da_hora') = 1, '2: mesma transação não repete';
  assert not exists (select 1 from app_notifications where reservation_id = v_res and kind in ('cancelamento', 'mudanca_embarque')), '2: sem aviso dobrado';

  -- 3) ficha: duas confirmadas = costume; endereço entra; arquivado não volta
  update reservations set status = 'confirmada', trip_id = (select id from trips where trip_date = '2099-07-22' and direction = 'ida'),
    route_point_id = (select id from route_points where direction = 'ida' and code = 'busca' and deleted_at is null) where id = v_res;
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, pickup_neighborhood, created_by)
    select (select id from trips where trip_date = '2099-07-29' and direction = 'ida'), customer_id, route_point_id, type, 'confirmada', 1, pickup_neighborhood, created_by
      from reservations where id = v_res;
  select rpc_ficha_do_cliente(v_cli)->'ficha' into v_ficha;
  assert v_ficha->'costume'->0 @> '{"sentido":"ida","ponto":"busca","dia":"quarta","viagens":2}', '3: costume ' || v_ficha::text;
  assert v_ficha->'enderecos'->0->>'bairro' = 'Bairro Teste', '3: endereço ' || v_ficha::text;
  update bot_customer_notes set ficha = jsonb_set(ficha, '{enderecos,0,arquivado_em}', '"2099-01-01"') where customer_id = v_cli;
  perform fn_ficha_atualizar(v_cli);
  assert rpc_ficha_do_cliente(v_cli)->'ficha'->'enderecos' = '[]'::jsonb, '3: arquivado não volta';

  raise exception 'OK: aviso em cima da hora e ficha';
end $$;
