-- Teste 51: fn_corretor_perguntar permite uma pergunta por CÓDIGO e por reserva (235, #841). Falha contra a 220 e passa na 235.
-- Dados sintéticos (telefone 989000051xx, viagem em 2099); o raise final desfaz tudo. Nada é enviado ao cliente.
do $$
declare
  v_bot uuid; v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_corretor_token');
  v_a uuid; v_ver timestamptz; v_r jsonb; v_id1 uuid; v_wa0 int := (select count(*) from whatsapp_messages);
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-51bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar', 'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80,
    'equipe_quieta_min', 30, 'aviso_liberado', true) where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-10-12', 'ida', v_veic, 20, 'agendada', now());
  insert into whatsapp_conversations (phone) values ('98900005101');
  v_a := (rpc_create_reservation(p_trip_date => '2099-10-12', p_direction => 'ida', p_customer_name => 'Teste Sintetico 511',
    p_customer_phone => '98900005101', p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
    p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-51-1', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  v_ver := (select updated_at from reservations where id = v_a);

  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade');
  assert v_r ->> 'estado' = 'perguntada', '1: primeira: ' || v_r::text;
  v_id1 := (v_r ->> 'decisao_id')::uuid;

  -- outro código na mesma reserva e versão: agora pode (antes era JA_PERGUNTADO)
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'sem_sentido');
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'perguntada' and (v_r ->> 'decisao_id')::uuid <> v_id1, '2: outro código passa: ' || v_r::text;
  assert (select count(*) from corretor_decisoes where reservation_id = v_a and acao = 'perguntar' and estado = 'perguntada') = 2, '2: 2 decisões, uma por código';
  assert (select count(*) from bot_tarefas where tipo = 'comunicacao' and dados ->> 'reservation_id' = v_a::text and estado = 'aguardando_humano') = 2, '2: uma tarefa por pergunta';

  -- o mesmo código de novo: replay na mesma versão; recusa se a reserva mudou e o código já foi perguntado
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade');
  assert (v_r ->> 'replay')::boolean and (v_r ->> 'decisao_id')::uuid = v_id1, '3: replay: ' || v_r::text;
  -- a decisão antiga veio de outra versão da reserva (outra chave): o código já perguntado continua barrado
  update corretor_decisoes set chave = 'teste-51-versao-antiga' where id = v_id1;
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade');
  assert v_r ->> 'codigo' = 'JA_PERGUNTADO' and not (v_r ->> 'success')::boolean, '3: mesmo código, outra chave: ' || v_r::text;
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'quantidade');
  assert v_r ->> 'estado' = 'perguntada', '3: terceiro código passa: ' || v_r::text;

  -- sombra do mesmo código não conta como perguntado
  assert (select count(*) from corretor_decisoes where reservation_id = v_a and acao = 'perguntar' and estado = 'sombra') = 0, '4: sem sombra';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada';
  raise exception 'OK: uma pergunta por código e por reserva; mesmo código não se repete';
end $$;
