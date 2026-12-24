-- Teste 17: preço vazio nunca vira R$ 0 (197) e tarefa 'comunicacao' escala na hora para a equipe (198/162/165).
-- Exige as migrações 197 e 198 aplicadas. Dados sintéticos (98900000171, 2099); o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_r jsonb; v_res reservations; v_args jsonb; v_j jsonb; v_t bot_tarefas;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = '{"grupos":[],"piloto":{"ligado":false,"teto_usd_dia":1},"teto_usd_mes":120,"lugares_sem_confirmacao":31}' where key = 'bot_autonomia';
  insert into whatsapp_conversations (phone) values ('98900000171') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-10', 'ida', v_veic, 10, 'agendada', now());
  v_args := jsonb_build_object('p_trip_date', '2099-07-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Dezessete',
    'p_customer_phone', '98900000171', 'p_quantity', 2, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-17-a', 'p_extra_data', '{"origem":"agente"}'::jsonb);

  -- 1) passagem sem preço: unit/total nulos (nunca 0) e a_confirmar com "valor"
  v_r := rpc_bot_criar_reserva(v_conv, v_args);
  assert (v_r->>'success')::boolean, '1: criar sem preço: ' || v_r::text;
  select * into v_res from reservations where id = (v_r->>'reservation_id')::uuid;
  assert v_res.unit_price is null and v_res.total_price is null, '1: preço vazio não vira 0: ' || coalesce(v_res.unit_price::text, 'null');
  assert v_res.extra_data->'a_confirmar' = '["valor"]'::jsonb and v_res.extra_data->>'origem' = 'agente', '1: a_confirmar valor: ' || v_res.extra_data::text;

  -- 2) a_confirmar que já existia é mantido e "valor" entra uma vez só
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-17-b","p_customer_phone":"98900000172","p_extra_data":{"origem":"agente","a_confirmar":["embarque","valor"]}}'::jsonb);
  select * into v_res from reservations where id = (v_r->>'reservation_id')::uuid;
  assert v_res.extra_data->'a_confirmar' = '["embarque","valor"]'::jsonb and v_res.unit_price is null, '2: sem duplicar valor: ' || v_res.extra_data::text;

  -- 3) preço informado é gravado como veio (e 0 explícito não é tocado)
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-17-c","p_customer_phone":"98900000173","p_unit_price":35}'::jsonb);
  select * into v_res from reservations where id = (v_r->>'reservation_id')::uuid;
  assert v_res.unit_price = 35 and v_res.total_price = 70 and not (v_res.extra_data ? 'a_confirmar'), '3: preço informado intacto';
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-17-d","p_customer_phone":"98900000174","p_unit_price":0}'::jsonb);
  select * into v_res from reservations where id = (v_r->>'reservation_id')::uuid;
  assert v_res.unit_price = 0 and not (v_res.extra_data ? 'a_confirmar'), '3: zero explícito intacto';

  -- 4) encomenda segue como era (sem a_confirmar do valor)
  v_r := rpc_bot_criar_reserva(v_conv, v_args || '{"p_whatsapp_source_message_id":"teste-17-e","p_customer_phone":"98900000175","p_type":"encomenda"}'::jsonb);
  select * into v_res from reservations where id = (v_r->>'reservation_id')::uuid;
  assert v_res.type = 'encomenda' and v_res.unit_price = 0 and not (v_res.extra_data ? 'a_confirmar'), '4: encomenda inalterada';

  -- 5) comunicação: falha de gravidade alta vira pendência da equipe na hora (uma pendência, repetir não duplica)
  v_j := rpc_tarefa_iniciar('comunicacao', 'teste-17:conv:msg', '{"feitos":1}'::jsonb);
  assert (v_j->>'pode')::boolean, '5: inicia tarefa de comunicação: ' || v_j::text;
  v_t := rpc_tarefa_terminar((v_j->>'id')::uuid, 'falhou', '{"feitos":1}'::jsonb, 'envio falhou', 'alta');
  assert v_t.estado = 'aguardando_humano' and v_t.ticket_id is not null, '5: escalou na hora: ' || v_t.estado;
  v_j := rpc_tarefa_iniciar('comunicacao', 'teste-17:conv:msg');
  assert not (v_j->>'pode')::boolean, '5: repetir não executa de novo';
  assert (select count(*) from bot_tarefas where tipo = 'comunicacao' and chave = 'teste-17:conv:msg') = 1, '5: uma tarefa só';

  raise exception 'OK: preço vazio não vira R$ 0 e falha de comunicação escala na hora';
end $$;
