-- Teste 14: proposta persistida e executor atômico do Assistente (migrações 193-196, #841).
-- Dados sintéticos (telefones 98900014xx, viagens em 2099, "Teste Sintetico"); o raise final desfaz tudo.
-- service_role é simulado como nos outros testes: claims com role service_role + set local role. Rode DEPOIS de aplicar 193-196.
-- Não é corrida real: a prova da concorrência é a trava (select ... for update) + o replay do resultado (letra b).
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_outro uuid;
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_corr  uuid := gen_random_uuid();
  v_p jsonb; v_pid uuid; v_r jsonb; v_r2 jsonb; v_res uuid; v_res2 uuid; v_op uuid; v_ex jsonb;
  v_antes jsonb; v_antes_pax jsonb; v_args jsonb; v_n int; v_tkt uuid; v_draft uuid;
begin
  select id into v_outro from users where id <> v_admin and active and deleted_at is null and not somente_leitura order by created_at limit 1;
  if v_outro is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-14@example.invalid') returning id into v_outro;
    if not exists (select 1 from users where id = v_outro) then
      insert into users (id, name, role) values (v_outro, 'Teste Sintetico Outro', 'atendente');
    end if;
  end if;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values
    ('2099-05-10', 'ida', v_veic, 10, 'agendada', now()),
    ('2099-05-11', 'ida', v_veic, 10, 'agendada', now()),
    ('2099-05-12', 'ida', v_veic, 2, 'agendada', now()),
    ('2099-05-13', 'ida', v_veic, 10, 'cancelada', now());
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  v_args := jsonb_build_object('p_trip_date', '2099-05-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Quatorze',
    'p_customer_phone', '98900001401', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');

  -- a) criar: a proposta é gravada, o executor cria UMA reserva e registra quem pediu, quem confirmou, motor e correlação
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args, 'Criar reserva de teste', null, null, 50, null, v_corr);
  reset role;
  assert (v_p->>'success')::boolean, 'a: propor deveria gravar: ' || v_p::text;
  v_pid := (v_p->>'proposta_id')::uuid;
  assert (select estado from assistente_propostas where id = v_pid) = 'aguardando', 'a: nasce aguardando';
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean and v_r->>'codigo' = 'CONCLUIDA' and not (v_r->>'replay')::boolean, 'a: deveria concluir: ' || v_r::text;
  v_res := (v_r->>'reserva_id')::uuid;
  v_op := (v_r->>'operacao_id')::uuid;
  assert (select count(*) from reservations where whatsapp_source_message_id = 'assistente-' || v_pid) = 1, 'a: uma reserva';
  assert (select unit_price from reservations where id = v_res) = 50, 'a: preço oficial';
  assert exists (select 1 from bot_operacoes where id = v_op and motor = 'assistente' and estado = 'concluida'
                    and pedido_por = v_admin and confirmado_por = v_admin and correlation_id = v_corr and proposta_id = v_pid),
    'a: operação com motor, quem pediu, quem confirmou e correlation_id';
  assert exists (select 1 from assistente_propostas where id = v_pid and estado = 'concluida' and operacao_id = v_op and decidida_por = v_admin),
    'a: proposta concluída ligada à operação';
  assert (select count(*) from audit_logs where operacao_id = v_op and entity_table = 'reservations') >= 1, 'a: auditoria da reserva leva operacao_id';
  assert (select count(*) from bot_transicoes where entidade = 'proposta' and entidade_id = v_pid) = 2, 'a: histórico da proposta (2)';
  assert (select count(*) from bot_transicoes where entidade = 'operacao' and entidade_id = v_op) = 3, 'a: histórico da operação (3)';
  assert v_r->'depois'->>'quantidade' = '1', 'a: resultado traz o depois';

  -- b) o mesmo "confirmar" de novo (duplo clique, duas abas): devolve o resultado anterior, nada executa de novo
  set local role service_role;
  v_r2 := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r2->>'replay')::boolean and v_r2->>'operacao_id' = v_op::text and (v_r2->>'success')::boolean, 'b: replay do resultado: ' || v_r2::text;
  assert (select count(*) from reservations where whatsapp_source_message_id = 'assistente-' || v_pid) = 1, 'b: continua 1 reserva';
  assert (select count(*) from bot_operacoes where proposta_id = v_pid) = 1, 'b: continua 1 operação';

  -- c) proposta de outro usuário
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001402"}'::jsonb, 'Outra', null, null, 50, null, gen_random_uuid());
  v_pid := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_outro, 50);
  reset role;
  assert v_r->>'codigo' = 'PROPOSTA_DE_OUTRO' and not (v_r->>'success')::boolean, 'c: ' || v_r::text;
  assert (select estado from assistente_propostas where id = v_pid) = 'aguardando', 'c: a proposta segue aguardando';

  -- d) vencida: EXPIRADA (o gatilho trava expira_em; desligado só para fabricar o caso)
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set expira_em = now() - interval '1 minute' where id = v_pid;
  alter table assistente_propostas enable trigger trg_proposta_confere;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'EXPIRADA' and (select estado from assistente_propostas where id = v_pid) = 'expirada', 'd: ' || v_r::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || v_pid), 'd: nada foi criado';
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'EXPIRADA' and not (v_r->>'success')::boolean, 'd: estado final não volta: ' || v_r::text;

  -- e) papel e identidade: financeiro, só leitura, usuário inexistente e chamada sem service_role
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001403"}'::jsonb, 'Papel', null, null, 50, null, gen_random_uuid());
  reset role;
  v_pid := (v_p->>'proposta_id')::uuid;
  update users set role = 'financeiro' where id = v_admin;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  v_r2 := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args, 'Papel', null, null, 50, null, gen_random_uuid());
  reset role;
  assert v_r->>'codigo' = 'SEM_PERMISSAO' and v_r2->>'codigo' = 'SEM_PERMISSAO', 'e: financeiro: ' || v_r::text || v_r2::text;
  assert (select estado from assistente_propostas where id = v_pid) = 'aguardando', 'e: sem permissão não encerra a proposta';
  update users set role = 'admin' where id = v_admin;
  update users set somente_leitura = true where id = v_admin;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'SEM_IDENTIDADE', 'e: só leitura não age: ' || v_r::text;
  update users set somente_leitura = false where id = v_admin;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', gen_random_uuid(), 50);
  reset role;
  assert v_r->>'codigo' = 'SEM_IDENTIDADE', 'e: usuário inexistente: ' || v_r::text;
  perform set_config('request.jwt.claims', '', true);   -- sem login e sem service_role: p_actor é ignorado
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  assert v_r->>'codigo' = 'SEM_IDENTIDADE', 'e: p_actor sem service_role é ignorado: ' || v_r::text;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- f) quem tem login (authenticated) não executa direto: EXECUTE é só do service_role
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
    reset role;
    raise exception 'FALHOU: authenticated executou o executor';
  exception when insufficient_privilege then reset role;
  end;
  set local role anon;
  begin
    perform rpc_assistente_propor(v_admin, 'web', 'x', 'criar', v_args, 'x', null, null, 50, null, gen_random_uuid());
    reset role;
    raise exception 'FALHOU: anon executou o propor';
  exception when insufficient_privilege then reset role;
  end;
  assert not has_table_privilege('anon', 'assistente_propostas', 'select'), 'f: anon sem grant na tabela';
  assert not has_table_privilege('authenticated', 'assistente_propostas', 'insert'), 'f: authenticated só lê';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- g) mover+editar atômico: a quantidade não cabe no destino -> a reserva fica IDÊNTICA e a operação falha
  v_r := rpc_create_reservation(p_trip_date => '2099-05-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico Quatorze G',
    p_customer_phone => '98900001404', p_quantity => 1, p_unit_price => 50, p_whatsapp_source_message_id => 'teste-14-g',
    p_created_by => v_admin, p_customer_phone_secondary => null);
  v_res := (v_r->>'reservation_id')::uuid;
  select to_jsonb(r) into v_antes from reservations r where r.id = v_res;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.seq), '[]') into v_antes_pax from reservation_passengers x where x.reservation_id = v_res;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-05-12', 'p_new_direction', 'ida', 'p_new_route_point_code', null),
                       'edit', jsonb_build_object('p_quantity', 3, 'p_details', jsonb_build_object('dropoff_location', 'Teste Destino G'))),
    'Mudar G', v_res, null, null, null, gen_random_uuid());
  reset role;
  assert (v_p->>'success')::boolean, 'g: propor mudar: ' || v_p::text;
  set local role service_role;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'FALHOU' and not (v_r->>'success')::boolean, 'g: deveria falhar: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where r.id = v_res) = v_antes, 'g: reserva idêntica depois da falha';
  assert (select coalesce(jsonb_agg(to_jsonb(x) order by x.seq), '[]') from reservation_passengers x where x.reservation_id = v_res) = v_antes_pax,
    'g: passageiros idênticos depois da falha';
  assert (select estado from bot_operacoes where id = (v_r->>'operacao_id')::uuid) = 'falhou', 'g: operação falhou';
  assert (select estado from assistente_propostas where id = (v_p->>'proposta_id')::uuid) = 'falhou', 'g: proposta falhou';
  -- g2) "Quantidade inválida" depois de gravar os detalhes: tudo desfeito
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('edit', jsonb_build_object('p_quantity', 0, 'p_details', jsonb_build_object('dropoff_location', 'Teste Destino G2'))),
    'Mudar G2', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'FALHOU', 'g2: ' || v_r::text;
  assert (select to_jsonb(r) from reservations r where r.id = v_res) = v_antes, 'g2: os detalhes não ficaram gravados';
  -- g3) viagem de destino cancelada
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-05-13', 'p_new_direction', 'ida', 'p_new_route_point_code', null)),
    'Mudar G3', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'FALHOU' and v_r->>'mensagem' like 'VIAGEM_CANCELADA%', 'g3: ' || v_r::text;
  -- g4) mudar com sucesso (move + edit juntos) e depois cancelar
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('move', jsonb_build_object('p_new_trip_date', '2099-05-11', 'p_new_direction', 'ida', 'p_new_route_point_code', null),
                       'edit', jsonb_build_object('p_quantity', 2, 'p_details', jsonb_build_object('dropoff_location', 'Teste Destino G4'))),
    'Mudar G4', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 'g4: ' || v_r::text;
  assert (select t.trip_date from reservations r join trips t on t.id = r.trip_id where r.id = v_res) = '2099-05-11'
         and (select quantity from reservations where id = v_res) = 2
         and (select dropoff_location from reservations where id = v_res) = 'Teste Destino G4', 'g4: moveu e editou';
  assert (select count(*) from audit_logs where operacao_id = (v_r->>'operacao_id')::uuid) >= 2, 'g4: auditoria da mudança leva operacao_id';
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'cancelar', '{}'::jsonb, 'Cancelar G', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean and (select status from reservations where id = v_res) = 'cancelada', 'g4: cancelou: ' || v_r::text;
  assert not exists (select 1 from reservations where id = v_res and deleted_at is not null), 'g4: cancelar não apaga';

  -- h) a reserva mudou depois da proposta: RESERVA_MUDOU
  v_r := rpc_create_reservation(p_trip_date => '2099-05-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico Quatorze H',
    p_customer_phone => '98900001405', p_quantity => 1, p_unit_price => 50, p_whatsapp_source_message_id => 'teste-14-h',
    p_created_by => v_admin, p_customer_phone_secondary => null);
  v_res2 := (v_r->>'reservation_id')::uuid;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'cancelar', '{}'::jsonb, 'Cancelar H', v_res2, null, null, null, gen_random_uuid());
  reset role;
  -- now() é o mesmo em toda a transação do teste: a "mudança depois" é simulada recuando a versão guardada na proposta
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set reserva_versao = reserva_versao - interval '1 hour' where id = (v_p->>'proposta_id')::uuid;
  alter table assistente_propostas enable trigger trg_proposta_confere;
  set local role service_role;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'RESERVA_MUDOU' and (select status from reservations where id = v_res2) = 'confirmada', 'h: ' || v_r::text;
  assert (select estado from assistente_propostas where id = (v_p->>'proposta_id')::uuid) = 'expirada', 'h: proposta expirada';

  -- i) preço: valor diferente da tabela só com exceção aprovada; preço da tabela que mudou expira; sem tabela nunca vira 0
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar',
    v_args || '{"p_customer_phone":"98900001406","p_unit_price":80}'::jsonb, 'Preço 80', null, null, 100, 80, gen_random_uuid());
  v_pid := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 100);
  reset role;
  assert v_r->>'codigo' = 'PRECO_SEM_AUTORIZACAO' and (select estado from assistente_propostas where id = v_pid) = 'aguardando', 'i: ' || v_r::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || v_pid), 'i: nada criado sem exceção';
  set local role service_role;
  v_ex := rpc_solicitar_excecao_preco(v_pid, 80, 'Desconto combinado com a direção', v_admin);
  v_r2 := rpc_decidir_excecao_preco((v_ex->>'excecao_id')::uuid, true, v_admin);
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 100);
  reset role;
  assert (v_ex->>'success')::boolean and (v_r2->>'success')::boolean, 'i: exceção pedida e aprovada: ' || v_ex::text || v_r2::text;
  assert (v_r->>'success')::boolean and (select unit_price from reservations where id = (v_r->>'reserva_id')::uuid) = 80, 'i: com exceção aprovada passa: ' || v_r::text;

  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar',
    v_args || '{"p_customer_phone":"98900001407","p_unit_price":100}'::jsonb, 'Preço mudou', null, null, 100, null, gen_random_uuid());
  v_pid := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 120);
  reset role;
  assert v_r->>'codigo' = 'PRECO_MUDOU' and (select estado from assistente_propostas where id = v_pid) = 'expirada', 'i: ' || v_r::text;

  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar',
    (v_args - 'p_unit_price') || '{"p_customer_phone":"98900001408"}'::jsonb, 'Sem preço na tabela', null, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 'i: sem preço cria: ' || v_r::text;
  assert (select unit_price from reservations where id = (v_r->>'reserva_id')::uuid) is null, 'i: sem preço NÃO vira 0';
  assert (select extra_data->'a_confirmar' from reservations where id = (v_r->>'reserva_id')::uuid) ? 'valor', 'i: a_confirmar traz valor';

  -- j) resolver pendência grava quem resolveu
  insert into support_tickets (source, subject, detail, status) values ('manual', 'Teste Sintetico 14', 'teste', 'aberta') returning id into v_tkt;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'voz', 'teste-14', 'resolver_pendencia', '{}'::jsonb, 'Resolver pendência', null, v_tkt, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean and (select resolved_by from support_tickets where id = v_tkt) = v_admin
         and (select status from support_tickets where id = v_tkt) = 'resolvida', 'j: ' || v_r::text;

  -- k) estado final não volta, proposta não se apaga, recusa vale uma vez
  begin
    update assistente_propostas set estado = 'aguardando' where id = (v_p->>'proposta_id')::uuid;
    raise exception 'FALHOU: proposta concluída voltou a aguardando';
  exception when check_violation then null;
  end;
  set local role service_role;
  begin
    delete from assistente_propostas where id = (v_p->>'proposta_id')::uuid;
    reset role;
    raise exception 'FALHOU: service_role apagou proposta';
  exception when insufficient_privilege then reset role;
  end;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001409"}'::jsonb, 'Recusar', null, null, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'recusar', v_admin, null);
  v_r2 := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'RECUSADA' and (v_r2->>'codigo') = 'RECUSADA' and not (v_r2->>'success')::boolean, 'k: recusada não confirma: ' || v_r2::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || (v_p->>'proposta_id')), 'k: nada criado';

  -- l) painel e base de erros do Arion não contam as operações do Assistente (aqui há operações 'falhou' do Assistente)
  perform fn_erros_das_operacoes();
  assert not exists (select 1 from bot_correcoes where origem_chave in (select 'op:' || id from bot_operacoes where motor = 'assistente')),
    'l: erro de operação do Assistente foi para a base de erros do Arion';
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_arion_painel(7);
  reset role;
  assert (v_r->>'success')::boolean, 'l: admin vê o painel';
  assert coalesce((v_r->'operacoes'->>'falhou')::int, 0)
         = (select count(*) from bot_operacoes where motor = 'arion' and estado = 'falhou' and criado_em >= now() - interval '7 days'),
    'l: o painel do Arion conta só o motor arion: ' || v_r::text;

  -- m) preço obrigatório na confirmação quando a proposta traz preço e a tabela tem preço
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001410"}'::jsonb, 'Sem conferência', null, null, 50, null, gen_random_uuid());
  v_pid := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'PRECO_NAO_CONFERIDO' and (select estado from assistente_propostas where id = v_pid) = 'aguardando'
         and not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || v_pid), 'm: ' || v_r::text;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean, 'm: com a conferência passa: ' || v_r::text;

  -- n) preço pelo mudar (details.unit_price): conferência, exceção e nunca apagar o preço
  v_r := rpc_create_reservation(p_trip_date => '2099-05-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico Quatorze N',
    p_customer_phone => '98900001411', p_quantity => 1, p_unit_price => 50, p_whatsapp_source_message_id => 'teste-14-n',
    p_created_by => v_admin, p_customer_phone_secondary => null);
  v_res := (v_r->>'reservation_id')::uuid;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('edit', jsonb_build_object('p_details', jsonb_build_object('unit_price', 80))), 'Mudar preço N', v_res, null, 50, 80, gen_random_uuid());
  v_pid := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, null);
  v_r2 := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'PRECO_NAO_CONFERIDO' and v_r2->>'codigo' = 'PRECO_SEM_AUTORIZACAO', 'n: ' || v_r::text || v_r2::text;
  assert (select unit_price from reservations where id = v_res) = 50, 'n: preço intacto sem exceção';
  set local role service_role;
  v_ex := rpc_solicitar_excecao_preco(v_pid, 80, 'Desconto combinado com a direção', v_admin);
  v_r2 := rpc_decidir_excecao_preco((v_ex->>'excecao_id')::uuid, true, v_admin);
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean and (select unit_price from reservations where id = v_res) = 80, 'n: mudar preço com exceção aprovada: ' || v_r::text;
  -- unit_price nulo não apaga o preço: recusado ao propor e, se alguém gravar direto, recusado ao executar
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'mudar',
    jsonb_build_object('edit', jsonb_build_object('p_details', jsonb_build_object('unit_price', null, 'dropoff_location', 'Teste Destino N'))),
    'Apagar preço N', v_res, null, 50, null, gen_random_uuid());
  reset role;
  assert v_p->>'codigo' = 'DADOS_INVALIDOS', 'n: propor com unit_price nulo: ' || v_p::text;
  insert into assistente_propostas (user_id, origem, tipo, args, resumo, reserva_id, reserva_versao, correlation_id, expira_em)
  select v_admin, 'web', 'mudar', jsonb_build_object('edit', jsonb_build_object('p_details', jsonb_build_object('unit_price', null, 'dropoff_location', 'Teste Destino N'))),
         'Apagar preço N direto', v_res, r.updated_at, gen_random_uuid(), now() + interval '10 minutes'
    from reservations r where r.id = v_res
  returning id into v_pid;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, null);
  reset role;
  assert v_r->>'codigo' = 'FALHOU' and (select unit_price from reservations where id = v_res) = 80
         and (select dropoff_location from reservations where id = v_res) is distinct from 'Teste Destino N', 'n: executor recusa unit_price nulo: ' || v_r::text;

  -- o) rascunho: lançar fecha o rascunho; repetir não cria 2ª reserva; args têm de ser os do rascunho
  insert into reservation_drafts (phone, customer_name, trip_date, direction, quantity) values (null, 'Teste Sintetico Rascunho', '2099-05-10', 'ida', 1)
    returning id into v_draft;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'lancar_rascunho', v_args || '{"p_customer_phone":"98900001412"}'::jsonb, 'Lançar rascunho', null, v_draft, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean, 'o: lançar: ' || v_r::text;
  assert exists (select 1 from reservation_drafts where id = v_draft and status = 'lancada' and reservation_id = (v_r->>'reserva_id')::uuid
                    and resolved_by = v_admin and resolved_at is not null), 'o: o rascunho ficou lancada, com a reserva e quem lançou';
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'lancar_rascunho', v_args || '{"p_customer_phone":"98900001413"}'::jsonb, 'Lançar de novo', null, v_draft, 50, null, gen_random_uuid());
  v_r2 := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r2->>'codigo' = 'FALHOU' and not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || (v_p->>'proposta_id')),
    'o: repetir o lançamento não cria 2ª reserva: ' || v_r2::text;
  insert into reservation_drafts (phone, customer_name, trip_date, direction, quantity)
    values (fn_normalizar_telefone('98900001414'), 'Teste Sintetico Rascunho 2', '2099-05-10', 'ida', 1) returning id into v_draft;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'lancar_rascunho', v_args || '{"p_customer_phone":"98900001414","p_trip_date":"2099-05-11"}'::jsonb,
                               'Data diferente', null, v_draft, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'lancar_rascunho', v_args || '{"p_customer_phone":"98900001499"}'::jsonb,
                               'Telefone diferente', null, v_draft, 50, null, gen_random_uuid());
  v_r2 := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  reset role;
  assert v_r->>'codigo' = 'FALHOU' and v_r2->>'codigo' = 'FALHOU' and (select status from reservation_drafts where id = v_draft) = 'pronta',
    'o: args de outra data ou outro telefone não lançam o rascunho: ' || v_r::text || v_r2::text;

  -- p) conteúdo da proposta não muda (args, estado_original, sessao); concluída/falhou só com operação
  v_pid := (select id from assistente_propostas where estado = 'aguardando' and user_id = v_admin order by criada_em desc limit 1);
  assert v_pid is not null, 'p: sem proposta aguardando para o teste';
  begin update assistente_propostas set args = '{"x":1}'::jsonb where id = v_pid; raise exception 'FALHOU: args mudou';
  exception when check_violation then null; end;
  begin update assistente_propostas set estado_original = '{"x":1}'::jsonb where id = v_pid; raise exception 'FALHOU: estado_original mudou';
  exception when check_violation then null; end;
  begin update assistente_propostas set sessao = 'outra' where id = v_pid; raise exception 'FALHOU: sessao mudou';
  exception when check_violation then null; end;
  begin update assistente_propostas set estado = 'concluida' where id = v_pid; raise exception 'FALHOU: concluida sem operação';
  exception when check_violation then null; end;
  begin update assistente_propostas set estado = 'falhou' where id = v_pid; raise exception 'FALHOU: falhou sem operação';
  exception when check_violation then null; end;

  -- q) nenhuma saída deixa ator nulo no histórico: vencida, reserva mudou, preço mudou, substituída, operação
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001415"}'::jsonb, 'Subst 1', null, null, 50, null, gen_random_uuid());
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-14', 'criar', v_args || '{"p_customer_phone":"98900001416"}'::jsonb, 'Subst 2', null, null, 50, null, gen_random_uuid(), 10, true);
  reset role;
  assert (select count(*) from assistente_propostas where user_id = v_admin and motivo = 'SUBSTITUIDA') >= 1, 'q: houve substituída';
  assert not exists (select 1 from bot_transicoes bt where bt.entidade = 'proposta' and bt.por is null
                       and bt.entidade_id in (select id from assistente_propostas where user_id = v_admin)),
    'q: transição de proposta sem ator';
  assert not exists (select 1 from bot_transicoes bt where bt.entidade = 'operacao' and bt.por is null
                       and bt.entidade_id in (select id from bot_operacoes where motor = 'assistente')),
    'q: transição de operação do Assistente sem ator';

  -- r) deadlock e falha de serialização sobem (a proposta continua aguardando, nada de falha definitiva)
  insert into support_tickets (source, subject, detail, status) values ('manual', 'Teste Sintetico 14 r', 'teste', 'aberta') returning id into v_tkt;
  create function pg_temp.fn_teste_14_serializacao() returns trigger language plpgsql as $f$
  begin raise exception 'teste de serializacao' using errcode = '40001'; end $f$;
  create trigger trg_teste_14_serializacao before update on support_tickets for each row execute function pg_temp.fn_teste_14_serializacao();
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'voz', 'teste-14', 'resolver_pendencia', '{}'::jsonb, 'Resolver r', null, v_tkt, null, null, gen_random_uuid());
  reset role;
  begin
    set local role service_role;
    perform rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
    reset role;
    raise exception 'FALHOU: o erro de serialização foi engolido';
  exception when serialization_failure then reset role;
  end;
  assert (select estado from assistente_propostas where id = (v_p->>'proposta_id')::uuid) = 'aguardando'
         and not exists (select 1 from bot_operacoes where proposta_id = (v_p->>'proposta_id')::uuid), 'r: proposta intacta depois do erro retentável';
  drop trigger trg_teste_14_serializacao on support_tickets;

  raise exception 'OK: propostas persistidas, executor atômico com trava, replay, papel verificado, preço e auditoria';
end $$;
