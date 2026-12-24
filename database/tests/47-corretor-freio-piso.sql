-- Teste 47: o freio do Corretor usa denominador piso de 1.000 reservas (231, #841). Falha contra a 221 e passa na 231.
-- Dados sintéticos (telefone 989000047xx, viagem em 2099); o raise final desfaz tudo.
do $$
declare
  v_bot uuid; v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_x uuid; v_j jsonb;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-47bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar') where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-12-11', 'ida', v_veic, 20, 'agendada', now());
  v_x := (rpc_create_reservation(p_trip_date => '2099-12-11', p_direction => 'ida', p_customer_name => 'Teste Sintetico 471',
    p_customer_phone => '98900004701', p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
    p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-47-1', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  delete from corretor_decisoes;

  -- 1 erro com poucas reservas (a base de teste tem 1): o piso de 1.000 não derruba o Corretor todo
  insert into corretor_decisoes (chave, reservation_id, acao, estado, motivo, criada_em) values ('teste-47-e1', v_x, 'corrigir', 'aplicada', 'mexida_por_pessoa', now());
  v_j := fn_corretor_freio();
  assert (v_j ->> 'erros_14d')::int = 1 and not (v_j ->> 'estourou')::boolean and (v_j ->> 'denominador')::int = 1000
     and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '1: 1 erro, poucas reservas: ' || v_j::text;
  v_j := fn_corretor_freio(1);
  assert not (v_j ->> 'estourou')::boolean and (v_j ->> 'reservas_14d')::int = 1, '1: o relatório continua vendo a contagem real: ' || v_j::text;

  -- 2 erros em 14 dias: a regra do freio global segue valendo com poucas reservas
  insert into corretor_decisoes (chave, reservation_id, acao, estado, motivo, criada_em) values ('teste-47-e2', v_x, 'corrigir', 'aplicada', 'mexida_por_pessoa', now());
  v_j := fn_corretor_freio(10);
  assert (v_j ->> 'estourou')::boolean and (v_j ->> 'modo_antes') = 'aplicar'
     and (select value ->> 'modo' from settings where key = 'corretor') = 'sombra', '2: 2 erros com poucas reservas estouram: ' || v_j::text;

  -- limites do piso: 2 erros passam com 2.000 reservas e estouram com 1.999
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_j := fn_corretor_freio(2000);
  assert not (v_j ->> 'estourou')::boolean and (v_j ->> 'denominador')::int = 2000, '3: 2/2000 passa: ' || v_j::text;
  v_j := fn_corretor_freio(1999);
  assert (v_j ->> 'estourou')::boolean and (select value ->> 'modo' from settings where key = 'corretor') = 'sombra', '3: 2/1999 estoura: ' || v_j::text;

  raise exception 'OK: freio do Corretor com denominador piso de 1.000 (1 erro em poucas reservas passa; 2 erros em 14 dias estouram)';
end $$;
