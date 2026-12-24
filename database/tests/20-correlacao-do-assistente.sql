-- Teste 20: correlação ponta a ponta do Assistente e histórico por usuário (migração 201, #841 passo 2.3).
-- Dados sintéticos (telefone 98900002001, viagem em 2099, "Teste Sintetico"); o raise final desfaz tudo. Rode DEPOIS de 193-201.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_outro uuid;
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_corr  uuid := gen_random_uuid();
  v_corr2 uuid := gen_random_uuid();
  v_p jsonb; v_pid uuid; v_r jsonb; v_h jsonb; v_g jsonb; v_op uuid; v_args jsonb; v_tkt uuid;
begin
  select id into v_outro from users where id <> v_admin and active and deleted_at is null and not somente_leitura order by created_at limit 1;
  if v_outro is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-20@example.invalid') returning id into v_outro;
    if not exists (select 1 from users where id = v_outro) then
      insert into users (id, name, role) values (v_outro, 'Teste Sintetico Outro 20', 'atendente');
    end if;
  end if;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-06-10', 'ida', v_veic, 10, 'agendada', now());
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_args := jsonb_build_object('p_trip_date', '2099-06-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Vinte',
    'p_customer_phone', '98900002001', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');

  -- a) propor e confirmar com correlação; o gasto de IA do mesmo pedido leva a mesma correlação
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-20', 'criar', v_args, 'Criar reserva de teste vinte', null, null, 50, null, v_corr);
  reset role;
  assert (v_p->>'success')::boolean, 'a: propor: ' || v_p::text;
  v_pid := (v_p->>'proposta_id')::uuid;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean, 'a: confirmar: ' || v_r::text;
  insert into assistente_uso (user_id, modelo, entrada, saida, custo_usd, correlation_id) values (v_admin, 'teste', 100, 20, 0.01, v_corr);
  insert into assistente_uso (user_id, modelo, entrada, saida, custo_usd) values (v_admin, 'teste', 1, 1, 0.5);   -- antigo, sem correlação

  -- b) a mesma correlação em proposta, operação, auditoria (pela operação) e uso
  select operacao_id into v_op from assistente_propostas where id = v_pid;
  assert v_op is not null, 'b: proposta concluída tem operação';
  assert (select correlation_id from assistente_propostas where id = v_pid) = v_corr, 'b: proposta';
  assert (select correlation_id from bot_operacoes where id = v_op) = v_corr, 'b: operação';
  assert (select count(*) from audit_logs a join bot_operacoes o on o.id = a.operacao_id where o.correlation_id = v_corr) >= 1, 'b: audit_logs chega à correlação pela operação';
  assert (select count(*) from assistente_uso where user_id = v_admin and correlation_id = v_corr) = 1, 'b: uso';

  -- c) histórico do próprio usuário: um grupo, com proposta, operação, resultado e gasto (só o da correlação)
  set local role service_role;
  v_h := rpc_assistente_historico(v_admin, 20);
  reset role;
  assert (v_h->>'success')::boolean, 'c: histórico: ' || v_h::text;
  select g into v_g from jsonb_array_elements(v_h->'grupos') g where g->>'correlation_id' = v_corr::text;
  assert v_g is not null, 'c: grupo da correlação';
  assert v_g #>> '{propostas,0,proposta_id}' = v_pid::text and v_g #>> '{propostas,0,estado}' = 'concluida', 'c: proposta concluída';
  assert v_g #>> '{propostas,0,operacao,id}' = v_op::text and v_g #>> '{propostas,0,operacao,estado}' = 'concluida', 'c: operação';
  assert (v_g #>> '{propostas,0,operacao,alteracoes_auditadas}')::int >= 1, 'c: contagem da auditoria';
  assert (v_g #>> '{propostas,0,resultado,success}')::boolean, 'c: resultado';
  assert (v_g #>> '{uso,pedidos}')::int = 1 and (v_g #>> '{uso,custo_usd}')::numeric = 0.01, 'c: gasto só da correlação';

  -- d) privacidade: sem telefone, nome do passageiro nem args no histórico
  assert position('98900002001' in v_h::text) = 0 and position('Teste Sintetico Vinte' in v_h::text) = 0
         and position('p_customer' in v_h::text) = 0, 'd: o histórico vazou dado do passageiro';

  -- e) outro usuário nunca vê o histórico de ninguém: o dele está vazio e o do admin não aparece
  set local role service_role;
  v_h := rpc_assistente_historico(v_outro, 20);
  reset role;
  assert (v_h->>'success')::boolean and not exists (select 1 from jsonb_array_elements(v_h->'grupos') g where g->>'correlation_id' = v_corr::text),
    'e: o outro usuário viu a correlação do admin';
  insert into support_tickets (source, subject, detail, status) values ('manual', 'Teste Sintetico 20', 'teste', 'aberta') returning id into v_tkt;
  set local role service_role;
  v_p := rpc_assistente_propor(v_outro, 'voz', 'teste-20', 'resolver_pendencia', '{}'::jsonb, 'Resolver do outro', null, v_tkt, null, null, v_corr2);
  v_h := rpc_assistente_historico(v_outro, 20);
  reset role;
  assert (v_p->>'success')::boolean, 'e: propor do outro: ' || v_p::text;
  begin
    assert jsonb_array_length(v_h->'grupos') = 1 and v_h #>> '{grupos,0,correlation_id}' = v_corr2::text, 'e: o outro vê só o seu grupo';
    assert position(v_corr::text in v_h::text) = 0, 'e: correlação do admin no histórico do outro';
  end;

  -- f) identidade e acesso: sem ator, ator inexistente, authenticated e anon
  set local role service_role;
  assert (rpc_assistente_historico(null, 20)->>'codigo') = 'SEM_IDENTIDADE', 'f: ator nulo';
  assert (rpc_assistente_historico(gen_random_uuid(), 20)->>'codigo') = 'SEM_IDENTIDADE', 'f: ator inexistente';
  reset role;
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"' || v_outro || '"}', true);
  set local role authenticated;
  begin
    perform rpc_assistente_historico(v_admin, 20);
    reset role;
    raise exception 'FALHOU: authenticated executou o histórico';
  exception when insufficient_privilege then reset role;
  end;
  set local role anon;
  begin
    perform rpc_assistente_historico(v_admin, 20);
    reset role;
    raise exception 'FALHOU: anon executou o histórico';
  exception when insufficient_privilege then reset role;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- g) limite: máximo de 50 propostas e mínimo de 1, qualquer que seja o pedido
  set local role service_role;
  assert (rpc_assistente_historico(v_admin, 100000)->>'limite')::int = 50, 'g: teto';
  assert (rpc_assistente_historico(v_admin, 0)->>'limite')::int = 1 and (rpc_assistente_historico(v_admin, null)->>'limite')::int = 20, 'g: piso e padrão';
  reset role;

  raise exception 'OK: correlação única em proposta, operação, auditoria e uso; histórico só do próprio usuário, sem dado do passageiro, com limite';
end $$;
