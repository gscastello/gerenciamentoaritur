-- Teste 38: fn_corretor_corrigir (218, #841). Dados sintéticos (telefones 989000038xx, viagens em 2099); o raise final desfaz tudo.
-- Falha contra a 216 (a função não existe) e passa na 218. Nada é enviado a passageiro: o aviso vira tarefa aguardando liberação.
do $$
declare
  v_bot uuid;
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_conv uuid; v_m uuid; v_m2 uuid; v_res uuid; v_res2 uuid; v_res3 uuid; v_p jsonb; v_r jsonb; v_d corretor_decisoes; v_n int; v_n0 int;
  v_wa0 int := (select count(*) from whatsapp_messages);
  v_ops0 int; v_x jsonb;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then   -- o banco local não traz o usuário do bot
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-38bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  assert v_bot is not null and v_admin is not null and v_veic is not null, 'dados base';
  assert not has_function_privilege('anon', 'public.fn_corretor_corrigir(jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_corretor_corrigir(jsonb)', 'execute')
     and has_function_privilege('service_role', 'public.fn_corretor_corrigir(jsonb)', 'execute'), 'só service_role executa';
  assert not has_table_privilege('anon', 'public.corretor_decisoes', 'select') and not has_table_privilege('anon', 'public.corretor_decisoes', 'insert'),
         'anon sem acesso à tabela';

  -- cenário
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar',
    'categorias', jsonb_build_object('endereco', 'aplicar', 'bairro', 'aplicar', 'quantidade', 'aplicar', 'ponto', 'aplicar', 'data', 'aplicar', 'sentido', 'aplicar'),
    'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80, 'equipe_quieta_min', 30) where key = 'corretor';
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values
    ('2099-08-10', 'ida', v_veic, 10, 'agendada', now()), ('2099-08-11', 'ida', v_veic, 10, 'agendada', now()),
    ('2099-08-12', 'ida', v_veic, 2, 'agendada', now());
  insert into whatsapp_conversations (phone) values ('98900003801') returning id into v_conv;
  v_res := (rpc_create_reservation(p_trip_date => '2099-08-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 38', p_customer_phone => '98900003801',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_pickup_neighborhood => 'Cohab', p_status => 'confirmada', p_extra_data => '{"origem":"agendado_equipe"}'::jsonb,
    p_whatsapp_source_message_id => 'teste-38-a', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  assert v_res is not null, 'reserva criada';
  update reservations set created_at = now() - interval '3 hours' where id = v_res;
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903801, 'cliente', 'Oi, quero 2 passagens para o dia 11 e embarco no Anil', now() - interval '30 minutes') returning id into v_m;

  -- 1) SOMBRA: roda tudo e desfaz; só a decisão fica; repetir não duplica
  update settings set value = jsonb_set(value, '{modo}', '"sombra"') where key = 'corretor';
  v_ops0 := (select count(*) from bot_operacoes where motor = 'corretor');
  v_p := jsonb_build_object('reservation_id', v_res, 'versao', (select updated_at from reservations where id = v_res), 'causa', 'leitura',
    'modulo', 'leitor do Agendado', 'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2',
    'evidencia', 'quero 2 passagens', 'mensagem_id', v_m)));
  set local role service_role;
  v_r := fn_corretor_corrigir(v_p);
  reset role;
  assert v_r ->> 'estado' = 'sombra' and (v_r ->> 'success')::boolean, '1: sombra: ' || v_r::text;
  assert (select quantity from reservations where id = v_res) = 1, '1: a reserva não mudou';
  assert (select count(*) from bot_operacoes where motor = 'corretor') = v_ops0, '1: sombra não deixa operação';
  assert not exists (select 1 from bot_correcoes where origem_chave like 'corretor:%'), '1: sombra não grava correção';
  assert (select count(*) from corretor_decisoes where reservation_id = v_res and estado = 'sombra') = 1, '1: uma decisão sombra';
  assert (select (depois ->> 'quantidade')::int from corretor_decisoes where reservation_id = v_res) = 2, '1: a sombra guarda o depois';
  v_r := fn_corretor_corrigir(v_p);
  assert (select count(*) from corretor_decisoes where reservation_id = v_res) = 1, '1: repetir a sombra não duplica';
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '1: sem sinal não entra na fila';

  -- 2) APLICA: quantidade 1 -> 2, total recalculado, operação 'corretor', auditoria com operacao_id, aviso só como tarefa
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_r := fn_corretor_corrigir(v_p);
  assert v_r ->> 'estado' = 'aplicada' and (v_r ->> 'aviso_necessario')::boolean and not (v_r ->> 'replay')::boolean, '2: aplicada: ' || v_r::text;
  assert (select quantity from reservations where id = v_res) = 2 and (select total_price from reservations where id = v_res) = 100, '2: quantidade e total';
  select * into v_d from corretor_decisoes where id = (v_r ->> 'decisao_id')::uuid;
  assert v_d.estado = 'aplicada' and v_d.categoria = 'quantidade' and v_d.operacao_id is not null and v_d.consolidar_em > now() + interval '71 hours', '2: decisão';
  assert (v_d.antes ->> 'quantidade')::int = 1 and (v_d.depois ->> 'quantidade')::int = 2, '2: antes e depois';
  assert (select motor from bot_operacoes where id = v_d.operacao_id) = 'corretor'
     and (select estado from bot_operacoes where id = v_d.operacao_id) = 'concluida'
     and (select correlation_id from bot_operacoes where id = v_d.operacao_id) = v_d.correlation_id, '2: operação motor corretor';
  assert exists (select 1 from audit_logs where operacao_id = v_d.operacao_id and entity_table = 'reservations' and entity_id = v_res), '2: auditoria com operacao_id';
  assert (select extra_data -> 'corretor' ->> 'decisao_id' from reservations where id = v_res) = v_d.id::text, '2: decisão no extra_data';
  assert exists (select 1 from bot_correcoes where origem_chave = 'corretor:' || v_d.id and status = 'corrigida' and area = 'leitura_agendado'
                   and reserva_id = v_res), '2: correção na base de erros';
  assert exists (select 1 from bot_tarefas where tipo = 'comunicacao' and chave = 'corretor-aviso:' || v_d.id and estado = 'aguardando_humano'), '2: aviso é tarefa aguardando liberação';
  assert v_d.aviso = 'pendente', '2: aviso pendente';
  assert (select count(*) from whatsapp_messages) = v_wa0, '2: nenhuma mensagem foi enviada';
  assert not exists (select 1 from rpc_comunicacao_pegar(10)), '2: a fila de reenvio não pega o aviso aguardando';

  -- 3) idempotência: o mesmo pedido de novo devolve o resultado anterior (replay) e não aplica de novo
  v_r := fn_corretor_corrigir(v_p);
  assert (v_r ->> 'replay')::boolean and v_r ->> 'estado' = 'aplicada' and (select quantity from reservations where id = v_res) = 2, '3: replay';
  assert (select count(*) from corretor_decisoes where reservation_id = v_res and estado = 'aplicada') = 1, '3: continua 1 decisão aplicada';

  -- 4) máx. 1 correção por reserva; versão velha = RESERVA_MUDOU
  v_p := jsonb_build_object('reservation_id', v_res, 'versao', (select updated_at from reservations where id = v_res),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'bairro', 'valor_correto', 'Anil', 'evidencia', 'embarco no Anil', 'mensagem_id', v_m)));
  v_r := fn_corretor_corrigir(v_p);
  assert v_r ->> 'codigo' = 'JA_CORRIGIDA' and v_r ->> 'acao_sugerida' = 'registrar', '4: só uma correção por reserva: ' || v_r::text;
  v_r := fn_corretor_corrigir(v_p || '{"versao":"2000-01-01T00:00:00Z"}'::jsonb);
  assert v_r ->> 'codigo' = 'RESERVA_MUDOU', '4: versão velha: ' || v_r::text;

  -- 5) prova literal conferida no banco
  v_res2 := (rpc_create_reservation(p_trip_date => '2099-08-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 38b', p_customer_phone => '98900003802',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_pickup_neighborhood => 'Cohab', p_status => 'confirmada', p_extra_data => '{"origem":"atendente"}'::jsonb,
    p_whatsapp_source_message_id => 'teste-38-b', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  update reservations set created_at = now() - interval '3 hours' where id = v_res2;
  insert into whatsapp_conversations (phone) values ('98900003802') returning id into v_conv;
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903802, 'cliente', 'queria o dia 11 e 2 vagas, vou no Anil', now() - interval '30 minutes') returning id into v_m2;
  v_p := jsonb_build_object('reservation_id', v_res2, 'versao', (select updated_at from reservations where id = v_res2),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'quero 5 vagas', 'mensagem_id', v_m2)));
  v_r := fn_corretor_corrigir(v_p);
  assert v_r ->> 'codigo' = 'PROVA_NAO_CONFERE', '5: evidência que não está na mensagem: ' || v_r::text;
  v_r := fn_corretor_corrigir(jsonb_set(v_p, '{achados,0,mensagem_id}', to_jsonb(v_m::text)));  -- mensagem de OUTRO cliente
  assert v_r ->> 'codigo' = 'PROVA_NAO_CONFERE', '5: mensagem de outro cliente: ' || v_r::text;
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903803, 'bot', 'ok, 2 vagas anotado', now() - interval '29 minutes') returning id into v_m;
  v_r := fn_corretor_corrigir(jsonb_set(jsonb_set(v_p, '{achados,0,evidencia}', '"2 vagas"'), '{achados,0,mensagem_id}', to_jsonb(v_m::text)));
  assert v_r ->> 'codigo' = 'PROVA_NAO_CONFERE', '5: fala do bot não é prova: ' || v_r::text;
  v_r := fn_corretor_corrigir(jsonb_set(v_p, '{achados,0,campo}', '"preco"'));
  assert v_r ->> 'codigo' = 'DADOS_INVALIDOS', '5: campo proibido (preço)';
  assert (select quantity from reservations where id = v_res2) = 1, '5: nada mudou';
  assert exists (select 1 from corretor_decisoes where reservation_id = v_res2 and estado = 'recusada' and codigo_recusa = 'PROVA_NAO_CONFERE'), '5: a recusa fica no livro-razão';

  -- 6) mover o dia: viagem nova, ponto no sentido, preço da tabela só quando a regra manda
  v_p := jsonb_build_object('reservation_id', v_res2, 'versao', (select updated_at from reservations where id = v_res2), 'preco_tabela', 70,
    'achados', jsonb_build_array(jsonb_build_object('campo', 'data', 'valor_correto', '2099-08-11', 'evidencia', 'queria o dia 11', 'mensagem_id', v_m2)));
  v_r := fn_corretor_corrigir(v_p);
  assert v_r ->> 'estado' = 'aplicada' and (v_r ->> 'aviso_necessario')::boolean, '6: mudou o dia: ' || v_r::text;
  assert (select t.trip_date from reservations r join trips t on t.id = r.trip_id where r.id = v_res2) = '2099-08-11', '6: viagem nova';
  assert (select unit_price from reservations where id = v_res2) = 70 and (select total_price from reservations where id = v_res2) = 70,
         '6: preço gravado pelo bot vai para a tabela';
  assert exists (select 1 from audit_logs where operacao_id = (select operacao_id from corretor_decisoes where id = (v_r ->> 'decisao_id')::uuid)), '6: auditoria';

  -- 7) duplicidade, vaga, viagem cancelada, ponto inválido
  v_res3 := (rpc_create_reservation(p_trip_date => '2099-08-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 38c', p_customer_phone => '98900003803',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-38-c', p_created_by => v_bot) ->> 'reservation_id')::uuid;
  perform rpc_create_reservation(p_trip_date => '2099-08-11', p_direction => 'ida', p_customer_name => 'Teste Sintetico 38c', p_customer_phone => '98900003803',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-38-d', p_created_by => v_bot, p_extra_data => '{"permitir_duplicada":"true"}'::jsonb);
  update reservations set created_at = now() - interval '3 hours' where id = v_res3;
  insert into whatsapp_conversations (phone) values ('98900003803') returning id into v_conv;
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903804, 'cliente', 'muda para o dia 11, 2 vagas, ponto outro, ponto xx', now() - interval '30 minutes') returning id into v_m;
  v_p := jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'data', 'valor_correto', '2099-08-11', 'evidencia', 'muda para o dia 11', 'mensagem_id', v_m)));
  v_r := fn_corretor_corrigir(v_p);
  assert v_r ->> 'codigo' = 'RESERVA_DUPLICADA', '7: já tem passagem na viagem de destino: ' || v_r::text;
  v_r := fn_corretor_corrigir(jsonb_set(v_p, '{achados,0}', '{"campo":"ponto","valor_correto":"xx","evidencia":"ponto xx"}'::jsonb || jsonb_build_object('mensagem_id', v_m)));
  assert v_r ->> 'codigo' = 'PONTO_INVALIDO', '7: ponto que não existe no sentido: ' || v_r::text;
  v_r := fn_corretor_corrigir(jsonb_set(v_p, '{achados,0}', '{"campo":"data","valor_correto":"2099-08-12","evidencia":"muda para o dia 11"}'::jsonb || jsonb_build_object('mensagem_id', v_m)));
  assert v_r ->> 'estado' = 'aplicada', '7: viagem de 2 lugares recebe 1: ' || v_r::text;
  -- viagem do dia 12 tem capacidade 2: a reserva (1) + outra (1) = cheia; aumentar para 2 não cabe
  perform rpc_create_reservation(p_trip_date => '2099-08-12', p_direction => 'ida', p_customer_name => 'Teste Sintetico 38e', p_customer_phone => '98900003805',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-38-e', p_created_by => v_bot);
  update settings set value = jsonb_set(value, '{limite_dia}', '10') where key = 'corretor';
  begin
    delete from corretor_decisoes;
    raise exception 'BUG: DELETE passou';
  exception when sqlstate '25006' then null; end;
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903805, 'cliente', 'na verdade somos 2 pessoas', now() - interval '20 minutes') returning id into v_m;
  update corretor_decisoes set estado = 'consolidada' where reservation_id = v_res3;  -- libera o "1 por reserva" só para a conta de vaga abaixo
  update corretor_decisoes set criada_em = now() - interval '40 days' where reservation_id = v_res3;
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'somos 2 pessoas', 'mensagem_id', v_m))));
  assert v_r ->> 'codigo' = 'SEM_VAGA', '7: não estoura a lotação: ' || v_r::text;
  assert (select quantity from reservations where id = v_res3) = 1, '7: quantidade intacta';

  -- 8) equipe: atendendo = esperar (não grava); pessoa mexeu depois da prova = registrar
  update whatsapp_conversations set equipe_escreveu_em = now() - interval '5 minutes' where id = v_conv;
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'somos 2 pessoas', 'mensagem_id', v_m))));
  assert v_r ->> 'codigo' = 'EQUIPE_ATENDENDO' and v_r ->> 'acao_sugerida' = 'esperar', '8: equipe atendendo: ' || v_r::text;
  assert not exists (select 1 from corretor_decisoes where reservation_id = v_res3 and codigo_recusa = 'EQUIPE_ATENDENDO'), '8: esperar não fica gravado';
  update whatsapp_conversations set equipe_escreveu_em = null where id = v_conv;
  update reservations set street = 'Rua feita pela equipe', updated_by = v_admin where id = v_res3;
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'somos 2 pessoas', 'mensagem_id', v_m))));
  assert v_r ->> 'codigo' = 'EQUIPE_MEXEU_DEPOIS' and v_r ->> 'acao_sugerida' = 'registrar', '8: pessoa mexeu depois: ' || v_r::text;

  -- 9) encomenda nunca; freios de configuração
  v_x := fn_corretor_pode_agir(v_conv, v_res3, array['quantidade'], null);
  assert (v_x ->> 'pode')::boolean and v_x ->> 'acao' = 'corrigir', '9: pode_agir liberado sem prova nova: ' || v_x::text;
  update settings set value = jsonb_set(value, '{ligado}', 'false') where key = 'corretor';
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'somos 2 pessoas', 'mensagem_id', v_m))));
  assert v_r ->> 'codigo' = 'DESLIGADO', '9: desligado: ' || v_r::text;
  update settings set value = jsonb_set(jsonb_set(value, '{ligado}', 'true'), '{categorias,quantidade}', '"desligada"') where key = 'corretor';
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res3, 'versao', (select updated_at from reservations where id = v_res3),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', 'somos 2 pessoas', 'mensagem_id', v_m))));
  assert v_r ->> 'codigo' = 'CATEGORIA_DESLIGADA', '9: categoria desligada: ' || v_r::text;
  update settings set value = jsonb_set(value, '{categorias,quantidade}', '"aplicar"') where key = 'corretor';
  update settings set value = jsonb_set(value, '{limite_dia}', '0') where key = 'corretor';
  v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res2, 'versao', (select updated_at from reservations where id = v_res2),
    'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', '2 vagas', 'mensagem_id', v_m2))));
  assert v_r ->> 'codigo' = 'LIMITE_DIA', '9: limite do dia: ' || v_r::text;
  assert not exists (select 1 from corretor_decisoes where reservation_id = v_res2 and codigo_recusa = 'LIMITE_DIA'), '9: limite não fica gravado';

  -- 10) viagem que já saiu
  assert fn_corretor_viagem_aberta('2099-08-10', 'ida') and not fn_corretor_viagem_aberta('2000-01-01', 'ida'), '10: viagem aberta ou já saiu';
  update trips set status = 'em_andamento' where trip_date = '2099-08-10' and direction = 'ida';
  assert not fn_corretor_viagem_aberta('2099-08-10', 'ida'), '10: em andamento não é aberta';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada em todo o teste';
  raise exception 'OK: corretor corrigir: sombra desfaz, aplica com operação e auditoria, replay, 1 por reserva, prova no banco, vaga, duplicidade, equipe, desligado, viagem que saiu e aviso só como tarefa';
end $$;
