-- Teste 45: fn_corretor_consolidar (221, #841): caso de regressão só depois de 72 h, sem duplicar, lição só como 'proposta',
-- pessoa que mexeu nos mesmos campos não consolida. Dados sintéticos (telefones 989000041xx, viagens em 2099); o raise final desfaz tudo.
-- Falha contra a 220 (a função não existe) e passa na 221. Nada é enviado a passageiro.
do $$
declare
  v_bot uuid; v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_m uuid; v_r jsonb; v_res uuid[] := '{}'; v_dec uuid[] := '{}'; v_x uuid; v_j jsonb; v_n int; v_casos0 int; v_lic0 int;
  v_wa0 int := (select count(*) from whatsapp_messages); v_caso uuid; v_src text;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-41bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  assert not has_function_privilege('anon', 'public.fn_corretor_consolidar()', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_corretor_consolidar()', 'execute')
     and has_function_privilege('service_role', 'public.fn_corretor_consolidar()', 'execute'), 'só service_role consolida';
  assert exists (select 1 from cron.job where jobname = 'corretor-consolidar' and schedule = '40 9 * * *')
     and exists (select 1 from cron.job where jobname = 'corretor-relatorio' and schedule = '40 10 * * *'), 'crons 06:40 e 07:40 de Fortaleza';

  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar',
    'categorias', jsonb_build_object('endereco', 'aplicar', 'bairro', 'aplicar', 'quantidade', 'aplicar', 'ponto', 'aplicar', 'data', 'aplicar', 'sentido', 'aplicar'),
    'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80, 'equipe_quieta_min', 30) where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-11-10', 'ida', v_veic, 20, 'agendada', now());

  -- quatro reservas com a fala "2 vagas" e a correção de quantidade aplicada; a 1ª veio da marca "Agendado" (vira caso), as outras não
  for i in 1..4 loop
    v_src := case when i = 1 then 'cw-9904100-agendado-1' else 'teste-41-' || i end;
    v_x := (rpc_create_reservation(p_trip_date => '2099-11-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 41' || i,
      p_customer_phone => '9890000410' || i, p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
      p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => v_src,
      p_extra_data => case when i = 1 then '{"origem":"agendado_equipe"}'::jsonb else '{}'::jsonb end, p_created_by => v_bot) ->> 'reservation_id')::uuid;
    update reservations set created_at = now() - interval '5 days' where id = v_x;
    insert into whatsapp_conversations (phone) values ('9890000410' || i) returning id into v_conv;
    insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
      values (v_conv, 9904100 + i, 'cliente', 'quero 2 vagas por favor', now() - interval '5 days' + interval '2 hours') returning id into v_m;
    if i = 1 then   -- a marca que lançou a reserva (o caso nasce dela)
      insert into bot_observations (conversation_id, chatwoot_conversation_id, chatwoot_message_id, author, content, created_at)
        values (v_conv, 9904100, 9904100, 'equipe', 'Agendado ☑️', now() - interval '5 days' + interval '1 hour');
    end if;
    v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_x, 'versao', (select updated_at from reservations where id = v_x),
      'causa', 'leitura', 'modulo', 'leitor do Agendado',
      'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', '2 vagas', 'mensagem_id', v_m))));
    assert v_r ->> 'estado' = 'aplicada', 'setup ' || i || ': ' || v_r::text;
    v_res := v_res || v_x; v_dec := v_dec || (v_r ->> 'decisao_id')::uuid;
  end loop;
  assert (select count(*) from corretor_decisoes where id = any (v_dec) and estado = 'aplicada' and consolidar_em > now() + interval '70 hours') = 4, 'setup: 72 h pela frente';
  v_casos0 := (select count(*) from bot_casos); v_lic0 := (select count(*) from bot_learnings);

  -- 1) antes das 72 h nada consolida, nada vira caso
  v_j := fn_corretor_consolidar();
  assert (v_j ->> 'consolidadas')::int = 0 and (select count(*) from bot_casos) = v_casos0, '1: antes de 72 h: ' || v_j::text;

  -- 2) passadas as 72 h; a 4ª foi mexida por uma pessoa nos mesmos campos (quantidade) e fica de fora
  update corretor_decisoes set criada_em = now() - interval '4 days', consolidar_em = now() - interval '1 day' where id = any (v_dec);
  update reservations set quantity = 1 where id = v_res[4];
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by, performed_at)
    values ('reservations', v_res[4], 'update', '{"quantity":2}', '{"quantity":1}', v_admin, now() - interval '2 days');
  v_j := fn_corretor_consolidar();
  assert (v_j ->> 'consolidadas')::int = 3 and (v_j ->> 'com_caso')::int = 1 and (v_j ->> 'sem_caso')::int = 2
     and (v_j ->> 'mexidas_por_pessoa')::int = 1, '2: contagens: ' || v_j::text;
  assert (select count(*) from corretor_decisoes where id = any (v_dec) and estado = 'consolidada') = 3, '2: três consolidadas';
  assert (select estado || '/' || motivo from corretor_decisoes where id = v_dec[4]) = 'aplicada/mexida_por_pessoa', '2: a mexida por pessoa não consolida';
  assert (select value #>> '{categorias,quantidade}' from settings where key = 'corretor') = 'sombra', '2: erro tira a categoria do automático';

  -- 3) o caso: só a leitura da marca; esperado = como a reserva ficou; a correção aponta o caso
  v_caso := (select caso_id from corretor_decisoes where id = v_dec[1]);
  assert v_caso is not null and (select caso_id from bot_casos c join bot_correcoes k on k.caso_id = c.id where k.id = (select correcao_id from corretor_decisoes where id = v_dec[1])) = v_caso, '3: caso preenchido na decisão e na correção';
  assert (select verificado and ativo and origem = 'correcao' and mensagem_id = 9904100 from bot_casos where id = v_caso), '3: caso verificado da marca';
  assert (select esperado -> 0 ->> 'acao' = 'criar' and (esperado -> 0 ->> 'quantity')::int = 2 and esperado -> 0 ->> 'trip_date' = '2099-11-10'
                 and jsonb_array_length(esperado) = 1 from bot_casos where id = v_caso), '3: esperado = leitura certa da marca';
  assert (select count(*) from bot_casos) = v_casos0 + 1, '3: um caso novo';
  assert (select caso_id is null and nota like 'sem caso:%' from corretor_decisoes where id = v_dec[2]), '3: fora do Agendado não vira caso, e diz por quê';

  -- 4) idempotência: rodar de novo não duplica caso, decisão nem lição
  v_j := fn_corretor_consolidar();
  assert (v_j ->> 'consolidadas')::int = 0 and (v_j ->> 'mexidas_por_pessoa')::int = 0 and (select count(*) from bot_casos) = v_casos0 + 1, '4: replay: ' || v_j::text;

  -- 5) lição: 3 consolidadas com a mesma causa/categoria/módulo = UMA proposta, nunca ativa, sem dado de passageiro
  assert (select count(*) from bot_learnings) = v_lic0 + 1, '5: uma lição';
  select count(*) into v_n from bot_learnings where origem = 'arion' and status = 'proposta' and needs_review and risco is not null
     and title like 'Corretor: quantidade / leitura / %' and content !~ '\d{6,}' and content like '%não ativa nada sozinho%';
  assert v_n = 1, '5: lição proposta (origem arion, precisa de revisão, com risco)';
  assert not exists (select 1 from bot_learnings where origem = 'arion' and status = 'ativa'), '5: nunca ativa';

  -- 6) menos de 3 não gera lição
  delete from bot_learnings where origem = 'arion' and title like 'Corretor:%';
  update corretor_decisoes set causa = 'regra' where id = v_dec[3];
  perform fn_corretor_consolidar();
  assert not exists (select 1 from bot_learnings where origem = 'arion' and title like 'Corretor:%'), '6: 2 do mesmo padrão não bastam';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada em todo o teste';
  raise exception 'OK: corretor consolida só depois de 72 h, gera caso sem duplicar, não consolida o que pessoa mexeu e só propõe lição (nunca ativa) com 3 repetições';
end $$;
