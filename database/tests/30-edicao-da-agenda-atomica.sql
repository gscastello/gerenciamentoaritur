-- Teste 30: rpc_edit_reservation (Agenda) é atômica: "Quantidade inválida" desfaz contato e detalhes (211, #841 lacuna 2).
-- Antes da 211 o contato e os detalhes eram gravados e só depois a quantidade 0 era recusada, sem desfazer.
-- Dados sintéticos; o raise final desfaz tudo. Esperado: 'OK: ...'.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv  uuid; v_res uuid; v_cust uuid; v_r jsonb; v_antes jsonb; v_cli_antes jsonb;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000030') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-04-10', 'ida', v_veic, 6, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object(
    'p_trip_date', '2099-04-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Trinta',
    'p_customer_phone', '98900000030', 'p_quantity', 2, 'p_unit_price', 10, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-30-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar reserva de teste falhou: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  v_cust := (select customer_id from reservations where id = v_res);

  -- 1) contato + detalhes + quantidade 0: recusa com a mesma mensagem e NADA do que veio antes fica gravado
  v_antes := (select to_jsonb(r) from reservations r where id = v_res);
  v_cli_antes := (select to_jsonb(c) from customers c where id = v_cust);
  v_r := rpc_edit_reservation(v_res, '{"dropoff_location":"Lugar Parcial","street":"Rua Parcial"}'::jsonb, 0, '{"name":"Nome Parcial"}'::jsonb, null, null, null, null, null, v_admin);
  assert not (v_r->>'success')::boolean and v_r->>'message' = 'Quantidade inválida.', '1: deveria recusar com a mensagem de sempre: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '1: reserva idêntica antes/depois';
  assert (select to_jsonb(c) from customers c where id = v_cust) = v_cli_antes, '1: cliente idêntico antes/depois';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 2, '1: passageiros intactos';

  -- 2) quantidade negativa: o mesmo
  v_r := rpc_edit_reservation(v_res, '{"street":"Rua Parcial"}'::jsonb, -1, null, null, null, null, null, null, v_admin);
  assert not (v_r->>'success')::boolean, '2: negativa deveria recusar';
  assert (select to_jsonb(r) from reservations r where id = v_res) = v_antes, '2: reserva idêntica';

  -- 3) caminho feliz continua igual: contato, detalhes e quantidade juntos
  v_r := rpc_edit_reservation(v_res, '{"street":"Rua Certa"}'::jsonb, 3, '{"name":"Nome Certo"}'::jsonb, null, null, null, null, null, v_admin);
  assert (v_r->>'success')::boolean and v_r->>'message' = 'edited', '3: edição válida deveria passar: ' || v_r::text;
  assert (select street from reservations where id = v_res) = 'Rua Certa', '3: detalhe gravado';
  assert (select name from customers where id = v_cust) = 'Nome Certo', '3: contato gravado';
  assert (select count(*) from reservation_passengers where reservation_id = v_res and status in ('confirmado','embarcado')) = 3, '3: 3 passageiros';

  -- 4) reserva inexistente: mesma resposta de antes
  v_r := rpc_edit_reservation(gen_random_uuid(), null, 1, null, null, null, null, null, null, v_admin);
  assert not (v_r->>'success')::boolean and v_r->>'message' = 'Reserva não encontrada.', '4: ' || v_r::text;

  raise exception 'OK: edição da Agenda atômica: quantidade inválida desfaz contato e detalhes; caminho feliz e mensagens iguais';
end $$;
