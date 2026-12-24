-- Teste 34: propor serializa por alvo (214, #841). Sequencial: prova o lock (pg_locks) e o efeito (1 aguardando por alvo). A corrida real fica no script de concorrência.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_a uuid; v_b uuid; v_r jsonb; v_n int; v_locks int;
  v_args jsonb := jsonb_build_object('p_trip_date', '2099-09-11', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico 34',
    'p_customer_phone', '98900003401', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');
begin
  assert (select count(*) from pg_proc where proname = 'rpc_assistente_propor' and pronamespace = 'public'::regnamespace) = 1, 'uma só assinatura de rpc_assistente_propor';
  assert pg_get_functiondef('public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)'::regprocedure) like '%pg_advisory_xact_lock%', 'a função usa o lock';
  assert has_function_privilege('service_role', 'public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)', 'execute')
     and not has_function_privilege('authenticated', 'public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)', 'execute')
     and not has_function_privilege('anon', 'public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)', 'execute'), 'EXECUTE só service_role';

  select count(*) into v_locks from pg_locks where locktype = 'advisory' and pid = pg_backend_pid();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  v_a := (rpc_assistente_propor(v_admin, 'web', 'teste-34', 'criar', v_args, 'primeira', null, null, 50, null, gen_random_uuid(), 10, true)->>'proposta_id')::uuid;
  v_b := (rpc_assistente_propor(v_admin, 'web', 'teste-34', 'criar', v_args, 'segunda', null, null, 50, null, gen_random_uuid(), 10, true)->>'proposta_id')::uuid;
  reset role;
  assert (select count(*) from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()) > v_locks, 'propor tomou lock de aviso (transacional)';
  select count(*) into v_n from assistente_propostas where user_id = v_admin and tipo = 'criar' and estado = 'aguardando' and args ->> 'p_customer_phone' = '98900003401';
  assert v_n = 1, 'só 1 aguardando para o alvo após duas substituições: ' || v_n;
  assert (select estado from assistente_propostas where id = v_a) = 'substituida' and (select estado from assistente_propostas where id = v_b) = 'aguardando', 'a 2ª substituiu a 1ª';

  -- contratos de erro mantidos
  set local role service_role;
  v_r := rpc_assistente_propor(v_admin, 'web', 'teste-34', 'criar', v_args, 'x', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', gen_random_uuid());
  assert v_r->>'codigo' = 'SUBSTITUICAO_INVALIDA', 'SUBSTITUICAO_INVALIDA: ' || v_r::text;
  v_r := rpc_assistente_propor(v_admin, 'web', 'teste-34', 'criar', v_args, 'x', null, null, 50, null, gen_random_uuid(), 10, false, 'assistente', v_a);
  reset role;
  assert v_r->>'codigo' = 'PROPOSTA_JA_DECIDIDA', 'PROPOSTA_JA_DECIDIDA: ' || v_r::text;
  raise exception 'OK: propor serializa por alvo (lock de aviso), 1 aguardando por alvo, erros e privilégios mantidos';
end $$;
