-- Teste 40: fn_corretor_perguntar (220, #841). Dados sintéticos (telefones 989000040xx, viagem em 2099); o raise final desfaz tudo.
-- Falha contra a 219 (a função não existe) e passa na 220. Nada é enviado ao cliente: a pergunta vira tarefa aguardando liberação.
do $$
declare
  v_bot uuid;
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_corretor_token');
  v_wa0 int := (select count(*) from whatsapp_messages);
  v_conv uuid; v_a uuid; v_b uuid; v_ver timestamptz; v_r jsonb; v_id uuid;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-40bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar', 'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80,
    'equipe_quieta_min', 30, 'aviso_liberado', true) where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-10-10', 'ida', v_veic, 20, 'agendada', now());
  insert into whatsapp_conversations (phone) values ('98900004001') returning id into v_conv;
  v_a := (rpc_create_reservation(p_trip_date => '2099-10-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 401',
    p_customer_phone => '98900004001', p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
    p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-40-1', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  v_b := (rpc_create_reservation(p_trip_date => '2099-10-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 402',
    p_customer_phone => '98900004002', p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
    p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-40-2', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  insert into whatsapp_conversations (phone) values ('98900004002');
  v_ver := (select updated_at from reservations where id = v_a);

  -- 0) settings: as duas chaves nascem false sem pisar no que já existe (aviso_liberado = true fica)
  update settings set value = jsonb_build_object('aviso_liberado', false, 'pergunta_liberada', false) || value where key = 'corretor';
  assert (select (value ->> 'aviso_liberado')::boolean from settings where key = 'corretor') is true, '0: não sobrescreve o que existe';
  assert (select (value ->> 'pergunta_liberada')::boolean from settings where key = 'corretor') is false, '0: pergunta_liberada nasce false';

  -- 1) token, formato e grants
  begin perform fn_corretor_perguntar('errada', v_a, v_ver, 'cidade'); raise exception 'BUG: perguntar sem chave';
  exception when insufficient_privilege then null; end;
  assert fn_corretor_perguntar(v_tok, v_a, v_ver, 'inventada') ->> 'codigo' = 'DADOS_INVALIDOS', '1: código fora da lista';
  assert fn_corretor_perguntar(v_tok, v_a, null, 'cidade') ->> 'codigo' = 'DADOS_INVALIDOS', '1: sem versão';
  assert fn_corretor_perguntar(v_tok, gen_random_uuid(), v_ver, 'cidade') ->> 'codigo' = 'RESERVA_NAO_ENCONTRADA', '1: reserva inexistente';
  assert fn_corretor_perguntar(v_tok, v_a, v_ver - interval '1 second', 'cidade') ->> 'codigo' = 'RESERVA_MUDOU', '1: versão velha';
  assert has_function_privilege('anon', 'public.fn_corretor_perguntar(text,uuid,timestamptz,text,uuid)', 'execute'), '1: vai por token, como o registrar';

  -- 2) sombra: grava a decisão, mas não entra em ja_perguntado nem abre tarefa
  update settings set value = jsonb_set(value, '{modo}', '"sombra"') where key = 'corretor';
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade');
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'sombra', '2: sombra: ' || v_r::text;
  assert not exists (select 1 from bot_tarefas where chave = 'corretor-aviso:' || (v_r ->> 'decisao_id')), '2: sombra não abre tarefa';
  assert not exists (select 1 from corretor_decisoes d where d.reservation_id = v_a and d.achados ->> 'codigo' is not null), '2: sombra fora de ja_perguntado';
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';

  -- 3) aplicar: decisão perguntada, aviso pendente, tarefa aguardando, ja_perguntado na fila
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade', gen_random_uuid());
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'perguntada' and not (v_r ->> 'replay')::boolean, '3: perguntou: ' || v_r::text;
  v_id := (v_r ->> 'decisao_id')::uuid;
  assert (select acao || '/' || estado || '/' || aviso from corretor_decisoes where id = v_id) = 'perguntar/perguntada/pendente', '3: decisão gravada';
  assert (select count(*) from corretor_decisoes where reservation_id = v_a and acao = 'perguntar') = 1, '3: a sombra virou a decisão real (mesma chave)';
  assert exists (select 1 from bot_tarefas where tipo = 'comunicacao' and chave = 'corretor-aviso:' || v_id and estado = 'aguardando_humano'
                   and dados ->> 'motivo' = 'pergunta_do_corretor'), '3: pergunta só como tarefa';
  -- é a mesma expressão de ja_perguntado em fn_corretor_fila (217)
  assert (select jsonb_agg(distinct d.achados ->> 'codigo') from corretor_decisoes d where d.reservation_id = v_a and d.acao = 'perguntar' and d.achados ->> 'codigo' is not null) = '["cidade"]'::jsonb,
         '3: ja_perguntado carrega o código';

  -- 4) idempotência e uma pergunta por reserva
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'cidade');
  assert (v_r ->> 'replay')::boolean and (v_r ->> 'decisao_id')::uuid = v_id, '4: repetir = replay: ' || v_r::text;
  v_r := fn_corretor_perguntar(v_tok, v_a, v_ver, 'sem_sentido');
  assert v_r ->> 'codigo' = 'JA_PERGUNTADO' and not (v_r ->> 'success')::boolean, '4: segunda pergunta na mesma reserva: ' || v_r::text;
  assert (select count(*) from corretor_decisoes where reservation_id = v_a and acao = 'perguntar') = 1, '4: continua 1 decisão';

  -- 5) o desfecho do envio entra pela rotina que já conta o aviso
  v_r := fn_corretor_aviso_resolver(v_tok, v_id, 'enviado');
  assert (v_r ->> 'success')::boolean and (select aviso from corretor_decisoes where id = v_id) = 'enviado'
     and (select estado from bot_tarefas where chave = 'corretor-aviso:' || v_id) = 'concluida', '5: desfecho: ' || v_r::text;

  -- 6) trava da conversa: equipe atendendo agora = esperar, nada gravado
  update whatsapp_conversations set equipe_escreveu_em = now() where phone = '98900004002';
  v_r := fn_corretor_perguntar(v_tok, v_b, (select updated_at from reservations where id = v_b), 'cidade');
  assert v_r ->> 'codigo' = 'EQUIPE_ATENDENDO' and not exists (select 1 from corretor_decisoes where reservation_id = v_b), '6: equipe atendendo: ' || v_r::text;

  -- 7) desligado
  update settings set value = jsonb_set(value, '{ligado}', 'false') where key = 'corretor';
  assert fn_corretor_perguntar(v_tok, v_b, (select updated_at from reservations where id = v_b), 'cidade') ->> 'codigo' = 'DESLIGADO', '7: desligado';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada em todo o teste';
  raise exception 'OK: corretor perguntar: grava a pergunta idempotente, uma por reserva, sombra fora de ja_perguntado, tarefa aguardando liberação, trava da conversa e desligado; settings sem sobrescrever';
end $$;
