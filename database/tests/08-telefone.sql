-- Teste 08: telefone normalizado; com e sem o nono dígito (e com 55, +, espaços) casam o mesmo cliente.
-- Número sintético (DDD 98, linha 8765-4321).
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_c1 uuid; v_c2 uuid; v_conv uuid; v_r jsonb; v_f text;
begin
  -- 1) normalização
  assert fn_normalizar_telefone('+55 (98) 98765-4321') = '98987654321', '1: com 55, + e máscara';
  assert fn_normalizar_telefone('5598987654321') = '98987654321', '1: com 55';
  assert fn_normalizar_telefone('098987654321') = '98987654321', '1: zero à esquerda';
  assert fn_normalizar_telefone('(98) 8765-4321') = '9887654321', '1: sem o nono dígito continua sem';
  assert fn_normalizar_telefone(null) = '', '1: nulo vira vazio';

  -- 2) as variantes de uma forma incluem a outra (com e sem o nono dígito)
  assert '9887654321' = any (fn_variantes_telefone('98987654321')), '2: com nono -> variante sem nono';
  assert '98987654321' = any (fn_variantes_telefone('9887654321')), '2: sem nono -> variante com nono';

  -- 3) cliente salvo COM o nono é achado por qualquer forma
  insert into customers (name, phone, created_by) values ('Teste Sintetico Dez', '98987654321', v_admin) returning id into v_c1;
  foreach v_f in array array['98987654321', '5598987654321', '+55 98 98765-4321', '9887654321', '559887654321', '(98) 8765-4321'] loop
    assert fn_cliente_por_telefone(v_f) = v_c1, '3: cliente com nono achado por ' || v_f;
  end loop;
  assert fn_cliente_por_telefone('98987654322') is distinct from v_c1, '3: número diferente não casa';
  update customers set deleted_at = now() where id = v_c1;

  -- 4) cliente salvo SEM o nono (cadastro antigo) é achado pela forma com o nono
  insert into customers (name, phone, created_by) values ('Teste Sintetico Onze', '9887654321', v_admin) returning id into v_c2;
  assert fn_cliente_por_telefone('98987654321') = v_c2, '4: sem nono achado pela forma com nono';
  assert fn_cliente_por_telefone('5598987654321') = v_c2, '4: sem nono achado pela forma com 55';

  -- 5) a criação de reserva reaproveita o mesmo cliente nas duas formas (nenhum cliente duplicado)
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98987654321') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-08-10', 'ida', v_veic, 10, 'agendada', now()), ('2099-08-11', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-08-10', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Onze', 'p_customer_phone', '5598987654321', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-08-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, '5: criar com 55 + nono: ' || v_r::text;
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-08-11', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Onze', 'p_customer_phone', '(98) 8765-4321', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-08-b', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, '5: criar sem nono: ' || v_r::text;
  assert (select count(distinct customer_id) from reservations where whatsapp_source_message_id in ('teste-08-a', 'teste-08-b')) = 1,
    '5: as duas reservas são do mesmo cliente';
  assert (select customer_id from reservations where whatsapp_source_message_id = 'teste-08-a') = v_c2, '5: é o cliente já cadastrado';
  assert (select count(*) from customers where deleted_at is null and phone in ('98987654321', '9887654321')) = 1, '5: nenhum cliente duplicado';

  -- 6) telefone inválido é recusado e não grava nada
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-08-10', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Doze', 'p_customer_phone', '12345', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-08-c', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert not (v_r->>'success')::boolean and v_r->>'message' like 'Telefone inválido%', '6: telefone curto recusado: ' || v_r::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'teste-08-c'), '6: nada gravado';

  raise exception 'OK: telefone com e sem nono dígito casa o mesmo cliente';
end $$;
