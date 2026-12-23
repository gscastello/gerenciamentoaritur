-- Teste 39: Corretor (218-219, #841): registrar, desfazer com o freio e disparo condicionado a segredo, fila e orçamento.
-- Dados sintéticos (telefones 989000039xx, viagens em 2099); o raise final desfaz tudo. Rodar SÓ no banco local: o disparo chama net.http_post
-- (no local é um stub; no Supabase seria uma chamada real, com segredo falso, ao serviço de rotinas).
do $$
declare
  v_bot uuid; v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_corretor_token');
  v_conv uuid; v_m uuid; v_a uuid; v_b uuid; v_c uuid; v_r jsonb; v_da uuid; v_dc uuid; v_n int; v_ver timestamptz; v_op uuid; v_wa0 int := (select count(*) from whatsapp_messages); v_txt text;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-39bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  update settings set value = jsonb_build_object('ligado', true, 'modo', 'aplicar',
    'categorias', jsonb_build_object('endereco', 'aplicar', 'bairro', 'aplicar', 'quantidade', 'aplicar', 'ponto', 'aplicar', 'data', 'aplicar', 'sentido', 'aplicar'),
    'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80, 'equipe_quieta_min', 30) where key = 'corretor';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-10-10', 'ida', v_veic, 20, 'agendada', now());

  -- três reservas com a fala do cliente pedindo 2 vagas, e a correção aplicada em cada uma
  for i in 1..3 loop
    insert into whatsapp_conversations (phone) values ('9890000390' || i) returning id into v_conv;
    v_m := null;
    declare v_res uuid; begin
      v_res := (rpc_create_reservation(p_trip_date => '2099-10-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 39' || i,
        p_customer_phone => '9890000390' || i, p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50,
        p_payment_method => 'dinheiro', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-39-' || i, p_created_by => v_bot) ->> 'reservation_id')::uuid;
      update reservations set created_at = now() - interval '3 hours' where id = v_res;
      insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
        values (v_conv, 9903900 + i, 'cliente', 'quero 2 vagas por favor', now() - interval '30 minutes') returning id into v_m;
      v_r := fn_corretor_corrigir(jsonb_build_object('reservation_id', v_res, 'versao', (select updated_at from reservations where id = v_res),
        'causa', 'leitura', 'achados', jsonb_build_array(jsonb_build_object('campo', 'quantidade', 'valor_correto', '2', 'evidencia', '2 vagas', 'mensagem_id', v_m))));
      assert v_r ->> 'estado' = 'aplicada', 'setup ' || i || ': ' || v_r::text;
      if i = 1 then v_a := v_res; v_da := (v_r ->> 'decisao_id')::uuid;
      elsif i = 2 then v_b := v_res;
      else v_c := v_res; v_dc := (v_r ->> 'decisao_id')::uuid; end if;
    end;
  end loop;

  -- 1) desfazer: só admin; volta ao 'antes'; operação do corretor com auditoria; erro do corretor tira a categoria do automático
  v_r := rpc_corretor_desfazer(v_da, v_bot);
  assert v_r ->> 'codigo' = 'SEM_PERMISSAO', '1: atendente não desfaz: ' || v_r::text;
  assert not has_function_privilege('anon', 'public.rpc_corretor_desfazer(uuid,uuid)', 'execute')
     and has_function_privilege('authenticated', 'public.rpc_corretor_desfazer(uuid,uuid)', 'execute')
     and has_function_privilege('anon', 'public.fn_corretor_registrar(text,uuid,timestamptz,text,text,text,text,text,uuid)', 'execute'), '1: grants (registrar vai por token, como o auditor)';
  assert not has_function_privilege('authenticated', 'public.fn_corretor_desfazer_auto(uuid,text)', 'execute')
     and has_function_privilege('service_role', 'public.fn_corretor_desfazer_auto(uuid,text)', 'execute'), '1: o freio é só service_role';
  v_r := rpc_corretor_desfazer(v_da, v_admin);
  assert (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'DESFEITA' and (v_r ->> 'aviso_necessario')::boolean, '1: desfeita: ' || v_r::text;
  assert (select quantity from reservations where id = v_a) = 1 and (select total_price from reservations where id = v_a) = 50, '1: voltou ao antes';
  assert (select estado from corretor_decisoes where id = v_da) = 'desfeita' and (select desfeita_por from corretor_decisoes where id = v_da) = v_admin, '1: decisão desfeita por admin';
  select id into v_op from bot_operacoes where chave = 'corretor-desfazer:' || v_da;
  assert v_op is not null and (select motor from bot_operacoes where id = v_op) = 'corretor'
     and exists (select 1 from audit_logs where operacao_id = v_op and entity_id = v_a), '1: operação e auditoria do desfazer';
  assert exists (select 1 from bot_tarefas where tipo = 'comunicacao' and chave = 'corretor-aviso:' || v_da || ':desfeita' and estado = 'aguardando_humano'), '1: aviso do desfazer só como tarefa';
  assert (select value #>> '{categorias,quantidade}' from settings where key = 'corretor') = 'sombra', '1: a categoria voltou para sombra';
  -- com poucas reservas, 1 erro já passa de 1 por 1.000 (orçamento da 221, provado no teste 46): o modo cai para sombra; religa à mão para provar a regra dos 2 erros abaixo
  assert (select value ->> 'modo' from settings where key = 'corretor') = 'sombra', '1: 1 erro em poucas reservas estoura o orçamento';
  update settings set value = jsonb_set(value, '{modo}', '"aplicar"') where key = 'corretor';
  v_r := rpc_corretor_desfazer(v_da, v_admin);
  assert (v_r ->> 'replay')::boolean, '1: desfazer de novo = replay';

  -- 2) desfazer recusa se alguém mexeu depois (nada é desfeito por cima)
  update reservations set street = 'Rua que a equipe escreveu' where id = v_b;
  v_r := rpc_corretor_desfazer((select id from corretor_decisoes where reservation_id = v_b and estado = 'aplicada'), v_admin);
  assert v_r ->> 'codigo' = 'RESERVA_MUDOU' and (select quantity from reservations where id = v_b) = 2, '2: reserva mudou depois: ' || v_r::text;

  -- 3) freio global: o 2º erro em 14 dias põe o corretor todo em sombra; decisão que não é aplicada não desfaz
  v_r := fn_corretor_desfazer_auto(v_dc, 'teste');
  assert v_r ->> 'codigo' = 'DESFEITA' and (select quantity from reservations where id = v_c) = 1, '3: freio automático: ' || v_r::text;
  assert (select value ->> 'modo' from settings where key = 'corretor') = 'sombra', '3: 2 erros em 14 dias = tudo em sombra';
  insert into corretor_decisoes (chave, reservation_id, acao, estado) values ('teste-39-reg', v_b, 'registrar', 'registrada') returning id into v_op;
  assert (rpc_corretor_desfazer(v_op, v_admin) ->> 'codigo') = 'NAO_APLICADA', '3: só se desfaz o que foi aplicado';

  -- 4) registrar: token, lista fechada, idempotência, pendência única, máscara, tarefa do auditor
  v_ver := (select updated_at from reservations where id = v_b);
  begin perform fn_corretor_registrar('errada', v_b, v_ver, 'registrar', 'sem_erro', 'dado', 'x', 'n'); raise exception 'BUG: registrar sem chave';
  exception when insufficient_privilege then null; end;
  assert fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'motivo_inventado', 'dado', 'x', 'n') ->> 'codigo' = 'DADOS_INVALIDOS', '4: motivo fora da lista';
  assert fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'sem_erro', 'causa_inventada', 'x', 'n') ->> 'codigo' = 'DADOS_INVALIDOS', '4: causa fora da lista';
  insert into bot_tarefas (tipo, chave, descricao, responsavel, estado) values ('auditor', 'auditor:' || v_b, 'achado', 'equipe', 'aguardando_humano');
  v_r := fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'sem_erro', 'nao_e_erro', 'leitor', 'cliente 98900003902 mudou de ideia', gen_random_uuid());
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'registrada', '4: registrou: ' || v_r::text;
  assert (select nota from corretor_decisoes where id = (v_r ->> 'decisao_id')::uuid) = 'cliente [numero] mudou de ideia', '4: número mascarado na nota';
  assert (select estado from bot_tarefas where chave = 'auditor:' || v_b) = 'concluida', '4: sem_erro fecha a tarefa do auditor';
  assert (fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'sem_erro', 'nao_e_erro', 'leitor', 'outra nota') ->> 'replay')::boolean, '4: repetir = replay';
  assert (select count(*) from corretor_decisoes where reservation_id = v_b and motivo = 'sem_erro') = 1, '4: 1 decisão';
  perform fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'precisa_dono_preco', 'dado', 'leitor', 'valor fora da tabela');
  perform fn_corretor_registrar(v_tok, v_b, v_ver, 'registrar', 'cancelamento_pedido', 'dado', 'leitor', 'cliente quer cancelar');
  assert (select count(*) from support_tickets where status = 'aberta' and meta ->> 'corretor_reserva' = v_b::text) = 1, '4: uma só pendência aberta por reserva';
  assert (select meta ->> 'urgente' from support_tickets where meta ->> 'corretor_reserva' = v_b::text) = 'false', '4: viagem longe não é urgente';
  v_r := fn_corretor_registrar(v_tok, v_b, v_ver, 'esperar', null, null, null, null);
  assert v_r ->> 'estado' = 'esperando', '4: esperar';
  -- aviso: a Edge Function conta o desfecho com o token
  assert (fn_corretor_aviso_resolver(v_tok, v_op, 'enviado') ->> 'codigo') = 'SEM_AVISO_PENDENTE', '4: sem aviso pendente não resolve';
  v_r := fn_corretor_aviso_resolver(v_tok, v_da, 'enviado');
  assert (v_r ->> 'success')::boolean and (select aviso from corretor_decisoes where id = v_da) = 'enviado'
     and (select estado from bot_tarefas where chave = 'corretor-aviso:' || v_da) = 'concluida', '4: aviso resolvido: ' || v_r::text || (select aviso || '/' || estado from corretor_decisoes where id = v_da) || coalesce((select estado from bot_tarefas where chave = 'corretor-aviso:' || v_da), 'sem tarefa');

  -- 5) disparo: sem segredo, sem fila, intervalo, orçamento, desligado
  delete from vault.secrets where name in ('corretor_routine_id', 'corretor_fire_token');
  assert fn_corretor_disparar() = 'sem_segredos', '5: sem os segredos não dispara';
  perform vault.create_secret('rotina-falsa-39', 'corretor_routine_id', 'teste');
  perform vault.create_secret('token-falso-39', 'corretor_fire_token', 'teste');
  update bot_correcoes set status = 'descartada' where status = 'aberta';
  update support_tickets set status = 'resolvida' where status = 'aberta' and meta ? 'revisao_cliente';
  assert fn_corretor_disparar() = 'sem_fila', '5: sem fila não dispara';
  update settings set value = jsonb_set(value, '{modo}', '"sombra"') where key = 'corretor';
  insert into bot_correcoes (o_que_errou, o_certo, area, reserva_id, created_by) values ('o bot leu errado', 'era outro', 'leitura_agendado', v_c, v_bot);
  update bot_observations set created_at = now() - interval '2 hours';
  update corretor_decisoes set versao = versao - interval '1 minute' where reservation_id = v_c;  -- a reserva mudou depois da decisão
  assert exists (select 1 from fn_corretor_pendentes() where reservation_id = v_c), '5: a fila tem item';
  v_n := (select count(*) from corretor_disparos);
  v_txt := fn_corretor_disparar();
  assert v_txt = 'disparou' and (select count(*) from corretor_disparos) = v_n + 1, '5: dispara com segredo e fila: ' || v_txt;
  assert fn_corretor_disparar() = 'intervalo_minimo', '5: respeita o intervalo mínimo';
  update rotinas_chaves set ultimo_disparo = null where nome = 'corretor';
  update settings set value = jsonb_set(value, '{disparos_dia}', '1') where key = 'corretor';
  assert fn_corretor_disparar() = 'orcamento_do_plano', '5: respeita o orçamento do dia';
  update settings set value = jsonb_set(jsonb_set(value, '{disparos_dia}', '16'), '{ligado}', 'false') where key = 'corretor';
  assert fn_corretor_disparar() = 'desligado', '5: desligado não dispara';
  assert exists (select 1 from cron.job where jobname = 'disparar-corretor' and schedule = '*/15 * * * *'), '5: agendada a cada 15 min';
  assert not has_function_privilege('anon', 'public.fn_corretor_disparar()', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_corretor_disparar()', 'execute'), '5: ninguém de fora dispara';
  assert not has_table_privilege('anon', 'public.corretor_disparos', 'select') and not has_table_privilege('authenticated', 'public.corretor_disparos', 'select'), '5: tabela fechada';

  assert (select count(*) from whatsapp_messages) = v_wa0, 'nenhuma mensagem enviada em todo o teste';
  raise exception 'OK: corretor: desfazer só de admin e só se não mudou, freio por categoria e global, registrar idempotente com pendência única, disparo condicionado a segredo, fila e orçamento';
end $$;
