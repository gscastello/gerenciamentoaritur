-- Teste 46: freio e orçamento de erro (1 erro por 1.000 reservas em 14 dias) e relatório diário do Corretor (221, #841).
-- Dados sintéticos (telefones 989000042xx, viagens em 2099); o raise final desfaz tudo. Falha contra a 220 e passa na 221.
do $$
declare
  v_bot uuid; v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_m uuid; v_r jsonb; v_x uuid; v_d uuid; v_dres uuid; v_j jsonb; v_t text; v_nt0 int := (select count(*) from app_notifications);
  v_wa0 int := (select count(*) from whatsapp_messages); v_corpo text;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-42bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  assert not has_function_privilege('anon', 'public.fn_corretor_freio(integer)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_corretor_relatorio(date)', 'execute')
     and has_function_privilege('service_role', 'public.fn_corretor_relatorio(date)', 'execute'), 'grants';
  -- o kind existe no check e os outros continuam valendo
  insert into app_notifications (kind, title) values ('corretor', 'x');
  insert into app_notifications (kind, title) values ('tarefa', 'x');
  delete from app_notifications where title = 'x';

  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar',
    'categorias', jsonb_build_object('endereco', 'aplicar', 'bairro', 'aplicar', 'quantidade', 'aplicar', 'ponto', 'aplicar', 'data', 'aplicar', 'sentido', 'aplicar'),
    'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80, 'equipe_quieta_min', 30) where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-12-10', 'ida', v_veic, 20, 'agendada', now());

  -- 1) sem erro nenhum o freio não mexe no modo
  v_j := fn_corretor_freio();
  assert (v_j ->> 'erros_14d')::int = 0 and not (v_j ->> 'estourou')::boolean
     and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '1: sem erro: ' || v_j::text;

  -- uma correção aplicada (ontem) e uma desfeita pelo dono: o erro é do Corretor
  for i in 1..2 loop
    v_x := (rpc_create_reservation(p_trip_date => '2099-12-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 42' || i,
      p_customer_phone => '9890000420' || i, p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
      p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-42-' || i, p_created_by => v_bot) ->> 'reservation_id')::uuid;
    update reservations set created_at = now() - interval '3 hours' where id = v_x;
    insert into whatsapp_conversations (phone) values ('9890000420' || i) returning id into v_conv;
    insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
      values (v_conv, 9904200 + i, 'cliente', 'quero 2 vagas por favor', now() - interval '30 minutes') returning id into v_m;
    v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_x, 'versao', (select updated_at from reservations where id = v_x),
      'causa', 'leitura', 'modulo', 'leitor', 'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', '2 vagas', 'mensagem_id', v_m))));
    assert v_r ->> 'estado' = 'aplicada', 'setup ' || i || ': ' || v_r::text;
    if i = 2 then v_d := (v_r ->> 'decisao_id')::uuid; v_dres := v_x; end if;
  end loop;
  update corretor_decisoes set criada_em = now() - interval '1 day' where acao = 'corrigir';

  -- 2) erro desfeito: a categoria vai para sombra e o orçamento (poucas reservas) estoura na hora, pelo gatilho
  v_r := rpc_corretor_desfazer(v_d, v_admin);
  assert v_r ->> 'codigo' = 'DESFEITA', '2: desfeita: ' || v_r::text;
  assert (select value #>> '{categorias,quantidade}' from settings where key = 'corretor') = 'sombra', '2: categoria em sombra';
  assert (select value #>> '{categorias,endereco}' from settings where key = 'corretor') = 'aplicar', '2: outras categorias seguem';
  assert (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '2: 1 erro em poucas reservas NÃO derruba o Corretor todo (piso de 1.000 no denominador, 231)';

  -- 3) o limite exato: 1 erro em 1.000 reservas passa; abaixo de 1.000 vale o piso (231), então 999 também passa; em 5.000 sobra folga
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_j := fn_corretor_freio(1000);
  assert not (v_j ->> 'estourou')::boolean and (v_j ->> 'erros_14d')::int = 1 and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '3: 1/1000 passa: ' || v_j::text;
  v_j := fn_corretor_freio(5000);
  assert not (v_j ->> 'estourou')::boolean and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '3: 1/5000 passa';
  v_j := fn_corretor_freio(999);
  assert not (v_j ->> 'estourou')::boolean and (v_j ->> 'reservas_14d')::int = 999 and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '3: 1/999 passa pelo piso: ' || v_j::text;
  -- erro fora da janela de 14 dias não conta
  update corretor_decisoes set desfeita_em = now() - interval '15 days' where id = v_d;
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_j := fn_corretor_freio(10);
  assert (v_j ->> 'erros_14d')::int = 0 and not (v_j ->> 'estourou')::boolean and (select value ->> 'modo' from settings where key = 'corretor') = 'aplicar', '3: erro de 15 dias atrás não conta';
  update corretor_decisoes set desfeita_em = now() - interval '1 day' where id = v_d;

  -- 4) relatório: ontem tem 1 corrigida, 1 desfeita, uma sombra, uma registrada para o dono e uma pergunta
  insert into corretor_decisoes (chave, reservation_id, acao, estado, criada_em) values ('teste-42-sombra', v_dres, 'corrigir', 'sombra', now() - interval '1 day');
  insert into corretor_decisoes (chave, reservation_id, acao, estado, motivo, criada_em) values ('teste-42-reg', v_dres, 'registrar', 'registrada', 'precisa_dono_preco', now() - interval '1 day');
  insert into corretor_decisoes (chave, reservation_id, acao, estado, criada_em) values ('teste-42-perg', v_dres, 'perguntar', 'perguntada', now() - interval '1 day');
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_t := fn_corretor_relatorio();
  assert v_t = 'enviado', '4: enviou: ' || v_t;
  select body into v_corpo from app_notifications where kind = 'corretor' and meta ->> 'dia' = ((now() at time zone 'America/Fortaleza')::date - 1)::text;
  assert v_corpo like 'Corretor (%): 1 corrigida(s) sozinho, 1 em sombra, 1 pergunta(s) ao cliente, 1 só registrada(s) (1 para você), 1 erro(s) desfeito(s) (reservas ' || left(v_dres::text, 8) || ')%',
         '4: contagens e id curto: ' || coalesce(v_corpo, 'sem texto');
  assert v_corpo like '%Orçamento de erro (14 dias): 1 erro(s) em % reservas, limite 1 por 1.000: %' and v_corpo like '%Modo: aplicar. Categorias em aplicar: %Fila agora: %', '4: orçamento, modo e fila';
  -- o id curto (8 hex) pode ter 6+ dígitos seguidos por acaso: tira-o antes de procurar telefone
  assert replace(v_corpo, left(v_dres::text, 8), '') !~ '\d{6,}' and v_corpo not ilike '%teste sintetico%' and array_length(string_to_array(v_corpo, E'\n'), 1) <= 6, '4: sem telefone, sem nome, até 6 linhas';
  assert (select count(*) from app_notifications) = v_nt0 + 1, '4: uma notificação';
  assert fn_corretor_relatorio() = 'ja_enviado' and (select count(*) from app_notifications) = v_nt0 + 1, '4: no mesmo dia não repete';
  assert fn_corretor_relatorio('2000-01-01') = 'sem_movimento' and (select count(*) from app_notifications) = v_nt0 + 1, '4: dia sem nada não manda';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada em todo o teste';
  raise exception 'OK: corretor freia por categoria e pelo orçamento de 1 erro por 1.000 reservas em 14 dias, e o relatório diário traz as contagens sem dado de passageiro';
end $$;
