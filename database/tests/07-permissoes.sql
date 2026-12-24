-- Teste 07: permissões das RPCs e funções internas do bot (migrações 147-167) e do Assistente (193-196): anon sem EXECUTE em nenhuma;
-- authenticated só nas RPCs de painel (que conferem o papel); admin passa; não-admin é barrado nas só-admin.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_outro uuid := (select id from users where role <> 'admin' and active and deleted_at is null order by created_at limit 1);
  v_anon text[]; v_auth text[]; v_esperado text[];
  v_pat constant text := '^(rpc_(bot|tarefa|licao|arion|operacao|mensagens_paradas|pedido|caso)|fn_(bot|licao|tarefa|vigiar|operacao|reivindicar|piloto|vagas_para_o_bot))';
  v_antigas constant text[] := array['fn_bot_knowledge_touch', 'fn_bot_learnings_touch']; -- gatilhos anteriores à 147, retornam trigger
  v_n int; v_estado text;
begin
  -- 1) anon: nenhuma função interna ou RPC do bot é executável
  select coalesce(array_agg(p.proname order by p.proname), '{}') into v_anon
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname ~ v_pat and p.proname <> all (v_antigas)
     and has_function_privilege('anon', p.oid, 'execute');
  assert v_anon = '{}', '1: anon executa: ' || v_anon::text;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname ~ v_pat;
  assert v_n >= 30, '1: a consulta enxerga as funções (' || v_n || ')';

  -- 2) authenticated: só as RPCs de painel/conferência (cada uma confere o papel por dentro)
  v_esperado := array['rpc_arion_painel', 'rpc_arion_qualidade', 'rpc_bot_acerto', 'rpc_bot_casos_a_conferir', 'rpc_bot_learning_stats', 'rpc_caso_da_correcao',
                      'rpc_licao_decidir', 'rpc_licao_reverter', 'rpc_pedido_da_conversa', 'rpc_pedido_salvar', 'rpc_tarefa_resolver', 'rpc_tarefas_painel'];
  select coalesce(array_agg(distinct p.proname order by p.proname), '{}') into v_auth
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname ~ v_pat and p.proname <> all (v_antigas)
     and has_function_privilege('authenticated', p.oid, 'execute');
  assert v_auth = (select array_agg(x order by x) from unnest(v_esperado) x), '2: authenticated executa o conjunto errado: ' || v_auth::text;

  -- 3) escrita do bot (criar/alterar/cancelar/operação/tarefa) é só de service_role
  assert not has_function_privilege('authenticated', 'rpc_bot_criar_reserva(uuid,jsonb)', 'execute'), '3: criar';
  assert not has_function_privilege('authenticated', 'rpc_bot_cancelar_reserva(uuid,uuid,uuid)', 'execute'), '3: cancelar';
  assert not has_function_privilege('authenticated', 'rpc_tarefa_iniciar(text,text,jsonb,smallint,timestamptz)', 'execute'), '3: iniciar';
  assert has_function_privilege('service_role', 'rpc_bot_criar_reserva(uuid,jsonb)', 'execute'), '3: service_role executa criar';
  assert has_function_privilege('service_role', 'fn_vigiar_tarefas()', 'execute'), '3: service_role executa o vigia';

  -- 4) admin real passa nas RPCs só-admin; não-admin é barrado com 42501
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform count(*) from rpc_tarefas_painel();
  assert (rpc_arion_painel(7)->>'success')::boolean, '4: admin vê o painel do Arion';
  begin perform rpc_tarefa_resolver(gen_random_uuid(), 'cancelada'); raise exception 'FALHOU: sem exceção';
  exception when sqlstate 'P0002' then null; end;   -- passou da guarda e não achou a tarefa
  reset role;
  if v_outro is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', v_outro, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform count(*) from rpc_tarefas_painel(); reset role; raise exception 'FALHOU: não-admin viu o painel';
    exception when insufficient_privilege then null; end;
    set local role authenticated;
    assert not (rpc_arion_painel(7)->>'success')::boolean, '4: não-admin não vê o Arion (devolve success=false)';
    reset role;
  end if;

  -- 5) as RPCs de escrita do bot não rodam como authenticated nem como anon (permission denied na chamada)
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform rpc_tarefa_iniciar('lembrete_rodada', 'teste-07'); reset role; raise exception 'FALHOU: authenticated executou rpc_tarefa_iniciar';
  exception when insufficient_privilege then reset role; end;
  set local role anon;
  begin perform fn_vigiar_tarefas(); reset role; raise exception 'FALHOU: anon executou o vigia';
  exception when insufficient_privilege then reset role; end;

  -- 6) Assistente (193-196): proposta, executor, exceção de preço e a matriz de papéis só rodam como service_role
  select coalesce(array_agg(p.proname order by p.proname), '{}') into v_anon
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('rpc_assistente_propor', 'rpc_assistente_decidir', 'rpc_solicitar_excecao_preco', 'rpc_decidir_excecao_preco',
                       'fn_ator_efetivo', 'fn_papel_efetivo', 'fn_assistente_pode', 'fn_proposta_preco', 'fn_reserva_para_proposta',
                       'fn_assistente_exige_sucesso')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  assert v_anon = '{}', '6: anon/authenticated executam: ' || v_anon::text;
  assert has_function_privilege('service_role', 'rpc_assistente_decidir(uuid,text,uuid,numeric)', 'execute'), '6: service_role executa o executor';
  assert has_function_privilege('service_role', 'rpc_assistente_propor(uuid,text,text,text,jsonb,text,uuid,uuid,numeric,numeric,uuid,integer,boolean,text,uuid)', 'execute'), '6: service_role executa o propor';
  assert not has_table_privilege('anon', 'assistente_propostas', 'select') and not has_table_privilege('anon', 'excecoes_de_preco', 'select'), '6: anon sem grant nas tabelas novas';

  raise exception 'OK: anon sem EXECUTE, authenticated só nas RPCs de painel, admin passa, não-admin barrado';
end $$;
