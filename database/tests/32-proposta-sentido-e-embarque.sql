-- Teste 32: proposta 'mudar' do Assistente (196, #841 lacuna 7): trocar SENTIDO (Ida <-> Volta), ponto de EMBARQUE e endereço.
-- Prova trips.direction, audit_logs.operacao_id, ponto da Ida recusado na Volta com a reserva idêntica, e rua/bairro editáveis.
-- Dados sintéticos (telefone 98900003201, viagens em 2099); o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv  uuid; v_res uuid; v_p jsonb; v_r jsonb; v_op uuid; v_antes jsonb; v_pax jsonb;
  v_ponto_ida text := (select code from route_points where direction = 'ida' and deleted_at is null and code <> 'busca' order by code limit 1);
  v_ponto_volta text := (select code from route_points where direction = 'volta' and deleted_at is null order by code limit 1);
begin
  assert v_ponto_ida is not null and v_ponto_volta is not null, 'precisa de um ponto da Ida e um da Volta';
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900003201') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values
    ('2099-08-10', 'ida', v_veic, 10, 'agendada', now()),
    ('2099-08-11', 'volta', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object(
    'p_trip_date', '2099-08-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Trinta e Dois',
    'p_customer_phone', '98900003201', 'p_quantity', 1, 'p_unit_price', 50, 'p_route_point_code', v_ponto_ida, 'p_created_by', v_admin,
    'p_whatsapp_source_message_id', 'teste-32-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar reserva de apoio: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- s1) ponto da IDA com destino na VOLTA: recusa "Ponto de embarque inexistente nesse sentido" e a reserva fica idêntica
  v_antes := (select to_jsonb(r) from reservations r where r.id = v_res);
  select coalesce(jsonb_agg(to_jsonb(x) order by x.seq), '[]') into v_pax from reservation_passengers x where x.reservation_id = v_res;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-32', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-08-11', 'p_new_direction', 'volta', 'p_new_route_point_code', v_ponto_ida)),
    'Mudar sentido com ponto errado', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'FALHOU' and not (v_r->>'success')::boolean and v_r->>'mensagem' like '%Ponto de embarque inexistente nesse sentido%', 's1: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where r.id = v_res) = v_antes, 's1: reserva idêntica';
  assert (select coalesce(jsonb_agg(to_jsonb(x) order by x.seq), '[]') from reservation_passengers x where x.reservation_id = v_res) = v_pax, 's1: passageiros idênticos';
  assert (select direction from trips t join reservations r on r.trip_id = t.id where r.id = v_res) = 'ida', 's1: segue na Ida';

  -- s2) Ida -> Volta com ponto válido da Volta: viagem, sentido e ponto mudam; a operação e a auditoria levam o mesmo id
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-32', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-08-11', 'p_new_direction', 'volta', 'p_new_route_point_code', v_ponto_volta)),
    'Mudar sentido', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean and v_r->>'codigo' = 'CONCLUIDA', 's2: ' || v_r::text;
  v_op := (v_r->>'operacao_id')::uuid;
  assert (select t.direction::text || t.trip_date::text from reservations r join trips t on t.id = r.trip_id where r.id = v_res) = 'volta2099-08-11', 's2: trips.direction = volta';
  assert (select rp.code from reservations r join route_points rp on rp.id = r.route_point_id where r.id = v_res) = v_ponto_volta, 's2: ponto da Volta';
  assert (select count(*) from audit_logs where operacao_id = v_op and entity_table = 'reservations' and entity_id = v_res) >= 1, 's2: auditoria com operacao_id';
  assert exists (select 1 from bot_operacoes where id = v_op and motor = 'assistente' and estado = 'concluida' and pedido_por = v_admin), 's2: operação do assistente concluída';

  -- s3) volta para a Ida com o ponto da Ida: sentido contrário também vale
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-32', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-08-10', 'p_new_direction', 'ida', 'p_new_route_point_code', v_ponto_ida)),
    'Voltar para a Ida', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 's3: ' || v_r::text;
  assert (select t.direction from reservations r join trips t on t.id = r.trip_id where r.id = v_res) = 'ida', 's3: de volta à Ida';

  -- s4) só o ponto de embarque, no mesmo sentido (sem trocar de viagem): ponto novo da Ida
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-32', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-08-10', 'p_new_direction', 'ida', 'p_new_route_point_code', 'rodoviaria')),
    'Mudar só o embarque', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 's4: ' || v_r::text;
  assert (select rp.code from reservations r join route_points rp on rp.id = r.route_point_id where r.id = v_res) = 'rodoviaria', 's4: ponto trocado';

  -- s5) editar rua e bairro (endereço de busca): grava e a auditoria leva a operação
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-32', 'mudar',
    jsonb_build_object('edit', jsonb_build_object('p_details', jsonb_build_object('street', 'Rua Teste Trinta e Dois', 'pickup_neighborhood', 'Bairro Teste 32'))),
    'Mudar endereço', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 's5: ' || v_r::text;
  assert (select street from reservations where id = v_res) = 'Rua Teste Trinta e Dois' and (select pickup_neighborhood from reservations where id = v_res) = 'Bairro Teste 32', 's5: rua e bairro gravados';
  assert (select count(*) from audit_logs where operacao_id = (v_r->>'operacao_id')::uuid and entity_id = v_res) >= 1, 's5: auditoria com operacao_id';

  raise exception 'OK: proposta mudar: sentido Ida<->Volta, ponto de embarque, ponto da Ida recusado na Volta sem alterar nada, rua e bairro, com operacao_id na auditoria';
end $$;
