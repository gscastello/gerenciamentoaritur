-- Teste 22: "Corrigir" substitui SÓ a proposta indicada (migração 203, #841 Fase 3).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 193-203.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_outro uuid;
  v_args jsonb := jsonb_build_object('p_trip_date', '2099-06-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Vinte e Dois',
    'p_customer_phone', '98900002201', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');
  v_a uuid; v_b uuid; v_c uuid; v_n uuid; v_p jsonb; v_corr uuid := gen_random_uuid();
begin
  select id into v_outro from users where id <> v_admin and active and deleted_at is null and not somente_leitura order by created_at limit 1;
  if v_outro is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-22@example.invalid') returning id into v_outro;
    if not exists (select 1 from users where id = v_outro) then
      insert into users (id, name, role) values (v_outro, 'Teste Sintetico Outro 22', 'atendente');
    end if;
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;

  -- duas propostas abertas do mesmo usuário (A = a que será corrigida; B = outra, não pode ser tocada) e uma de outro usuário
  v_a := (rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar A', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_b := (rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args || '{"p_customer_phone":"98900002202"}', 'Criar B', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_c := (rpc_assistente_propor(v_outro, 'web', 't22', 'criar', v_args || '{"p_customer_phone":"98900002203"}', 'Criar C', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  reset role;

  -- a) corrige A: a nova nasce aguardando, A vira substituida, B e C ficam como estavam
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args || '{"p_trip_date":"2099-06-11"}', 'Criar A corrigida', null, null, 50, null, v_corr,
                               10, false, 'assistente', v_a);
  reset role;
  assert (v_p->>'success')::boolean, 'a: deveria criar: ' || v_p::text;
  v_n := (v_p->>'proposta_id')::uuid;
  assert (select estado from assistente_propostas where id = v_n) = 'aguardando', 'a: a nova aguarda';
  assert (select estado from assistente_propostas where id = v_a) = 'substituida', 'a: A substituída';
  assert exists (select 1 from assistente_propostas where id = v_a and motivo = 'SUBSTITUIDA' and decidida_por = v_admin and decidida_em is not null), 'a: A com motivo e quem';
  assert (select estado from assistente_propostas where id = v_b) = 'aguardando', 'a: B (outra do mesmo usuário) intacta';
  assert (select estado from assistente_propostas where id = v_c) = 'aguardando', 'a: C (de outro) intacta';
  assert exists (select 1 from bot_transicoes where entidade = 'proposta' and entidade_id = v_a and de = 'aguardando' and para = 'substituida' and por = v_admin),
    'a: histórico registra a substituição de A';

  -- b) A de novo (replay / duas abas): já decidida, nada é criado
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar A de novo', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', v_a);
  reset role;
  assert not (v_p->>'success')::boolean and v_p->>'codigo' = 'PROPOSTA_JA_DECIDIDA', 'b: ' || v_p::text;
  assert (select count(*) from assistente_propostas where user_id = v_admin and resumo = 'Criar A de novo') = 0, 'b: nada criado';

  -- c) proposta de outro usuário ou id inexistente: SUBSTITUICAO_INVALIDA, nada criado, a de outro intacta
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar roubo', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', v_c);
  reset role;
  assert not (v_p->>'success')::boolean and v_p->>'codigo' = 'SUBSTITUICAO_INVALIDA', 'c: ' || v_p::text;
  assert (select estado from assistente_propostas where id = v_c) = 'aguardando', 'c: C continua aguardando';
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar fantasma', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', gen_random_uuid());
  reset role;
  assert v_p->>'codigo' = 'SUBSTITUICAO_INVALIDA', 'c: id inexistente: ' || v_p::text;
  assert (select count(*) from assistente_propostas where resumo in ('Criar roubo', 'Criar fantasma')) = 0, 'c: nada criado';

  -- d) já recusada (não só substituída) também é PROPOSTA_JA_DECIDIDA
  set local role service_role;
  perform rpc_assistente_decidir(v_b, 'recusar', v_admin, null);
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar sobre recusada', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', v_b);
  reset role;
  assert v_p->>'codigo' = 'PROPOSTA_JA_DECIDIDA', 'd: ' || v_p::text;

  -- e) vencida (ainda 'aguardando' no banco) também é PROPOSTA_JA_DECIDIDA
  insert into assistente_propostas (user_id, origem, tipo, args, resumo, correlation_id, expira_em)
    values (v_admin, 'web', 'criar', v_args, 'Criar vencida', gen_random_uuid(), now() - interval '1 minute') returning id into v_b;
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar sobre vencida', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', v_b);
  reset role;
  assert v_p->>'codigo' = 'PROPOSTA_JA_DECIDIDA', 'e: ' || v_p::text;

  -- f) atômico: a criação estoura (valor fora de numeric(10,2)) e a antiga NÃO é substituída
  v_a := (select id from assistente_propostas where id = v_n);
  begin
    set local role service_role;
    perform rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar estoura', null, null, 50, 99999999999, gen_random_uuid(), 10, false, 'assistente', v_a);
    reset role;
    raise exception 'FALHOU: f: deveria estourar';
  exception when numeric_value_out_of_range then reset role;
  end;
  assert (select estado from assistente_propostas where id = v_a) = 'aguardando', 'f: a antiga continua aguardando quando a criação falha';

  -- g) sem p_substitui_id nada muda (comportamento antigo) e a voz continua substituindo as pendentes da sessão
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 't22', 'criar', v_args, 'Criar sem corrigir', null, null, 50, null, gen_random_uuid());
  reset role;
  assert (v_p->>'success')::boolean and (select estado from assistente_propostas where id = v_a) = 'aguardando', 'g: sem id não substitui';
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'voz', 'voz:t22', 'criar', v_args, 'Criar voz 1', null, null, 50, null, gen_random_uuid());
  v_p := rpc_assistente_propor(v_admin, 'voz', 'voz:t22', 'criar', v_args, 'Criar voz 2', null, null, 50, null, gen_random_uuid(), 10, true);
  reset role;
  assert (select estado from assistente_propostas where resumo = 'Criar voz 1') = 'substituida', 'g: voz substitui as pendentes da sessão';

  -- h) só service_role executa (assinatura nova)
  assert not has_function_privilege('authenticated', 'public.rpc_assistente_propor(uuid,text,text,text,jsonb,text,uuid,uuid,numeric,numeric,uuid,int,boolean,text,uuid)', 'execute'), 'h: authenticated não executa';
  assert has_function_privilege('service_role', 'public.rpc_assistente_propor(uuid,text,text,text,jsonb,text,uuid,uuid,numeric,numeric,uuid,int,boolean,text,uuid)', 'execute'), 'h: service_role executa';
  assert (select count(*) from pg_proc where proname = 'rpc_assistente_propor') = 1, 'h: uma só assinatura (sem sobrecarga ambígua)';

  raise exception 'OK: teste 22 (corrigir proposta) passou';
end $$;
