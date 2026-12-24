-- Teste 35: motor 'arion' só para ensino e rpc_ensinar_ao_bot pelo ator efetivo (215, #841). Dados sintéticos; o raise final desfaz tudo.
-- Falha contra a 207/204 (motor sempre 'assistente'; somente_leitura/inativo ainda ensinava) e passa na 215.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_aten uuid := gen_random_uuid();
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_p jsonb; v_r jsonb;
begin
  insert into auth.users (id, email) values (v_aten, 'teste-35@example.invalid');
  if not exists (select 1 from users where id = v_aten) then insert into users (id, name, role) values (v_aten, 'Teste Sintetico 35', 'atendente'); end if;
  update users set role = 'atendente', active = true, somente_leitura = false where id = v_aten;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-09-12', 'ida', v_veic, 10, 'agendada', now());
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- a) motor: ensinar grava 'arion'; criar continua 'assistente'
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-35', 'ensinar',
    jsonb_build_object('p_tipo', 'fato', 'p_titulo', 'Teste sintetico 35', 'p_conteudo', 'conteudo sintetico do teste trinta e cinco'), 'ensinar teste', null, null, null, null, gen_random_uuid());
  assert (v_p->>'success')::boolean, 'a: propor ensinar: ' || v_p::text;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r->>'success')::boolean, 'a: decidir ensinar: ' || v_r::text;
  reset role;
  assert (select motor from bot_operacoes where proposta_id = (v_p->>'proposta_id')::uuid) = 'arion', 'a: ensinar grava motor arion';

  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-35', 'criar',
    jsonb_build_object('p_trip_date', '2099-09-12', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico 35', 'p_customer_phone', '98900003501',
      'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro'), 'criar teste', null, null, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  reset role;
  assert (v_r->>'success')::boolean, 'a: decidir criar: ' || v_r::text;
  assert (select motor from bot_operacoes where proposta_id = (v_p->>'proposta_id')::uuid) = 'assistente', 'a: criar grava motor assistente';

  -- b) ator efetivo: somente leitura e inativo não ensinam; ativo ensina
  update users set somente_leitura = true where id = v_aten;
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('fato', 'Teste sintetico 35 b', 'conteudo sintetico do teste trinta e cinco b', v_aten);
  reset role;
  assert not (v_r->>'success')::boolean, 'b: somente_leitura não ensina: ' || v_r::text;
  update users set somente_leitura = false, active = false where id = v_aten;
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('fato', 'Teste sintetico 35 b', 'conteudo sintetico do teste trinta e cinco b', v_aten);
  reset role;
  assert not (v_r->>'success')::boolean, 'b: inativo não ensina: ' || v_r::text;
  update users set active = true where id = v_aten;
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('fato', 'Teste sintetico 35 b', 'conteudo sintetico do teste trinta e cinco b', v_aten);
  reset role;
  assert (v_r->>'success')::boolean, 'b: ativo ensina: ' || v_r::text;

  -- c) com login (auth.uid) vale o login, p_actor é ignorado
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_aten)::text, true);
  set local role authenticated;
  v_r := rpc_ensinar_ao_bot('fato', 'Teste sintetico 35 c', 'conteudo sintetico do teste trinta e cinco c', v_admin);
  reset role;
  assert (v_r->>'success')::boolean, 'c: login ativo ensina: ' || v_r::text;
  raise exception 'OK: ensinar grava motor arion, demais tipos assistente; ensino exige ator ativo e não somente_leitura';
end $$;
