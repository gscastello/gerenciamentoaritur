-- Teste 07b: login válido que NÃO está em public.users (fn_has_role devolve NULL) não pode passar nas RPCs de painel.
-- Era a lacuna da issue #727 (PR #728, migração 167): `not NULL` é NULL e o `if` não disparava.
-- ACHADO (NÃO corrigido aqui: é produção): rpc_bot_acerto (devolve a precisão do bot e nomes da equipe) ainda usa `if not fn_has_role(...)` sem coalesce, então
-- o login sem cadastro passa. Hoje este teste FALHA com 'ACHADO: ...'; passa quando a guarda ganhar o coalesce.
do $$
declare
  v_sem uuid := gen_random_uuid();  -- sub de JWT que não existe em users
  v_vazaram text[] := '{}';
  c record; v_txt text;
begin
  assert not exists (select 1 from users where id = v_sem), 'sem cadastro';
  perform set_config('request.jwt.claims', json_build_object('sub', v_sem, 'role', 'authenticated')::text, true);
  -- cada comando devolve texto; barrado = exceção 42501 ou resposta jsonb com success=false
  for c in select * from (values
      ('rpc_tarefas_painel', 'select count(*)::text from rpc_tarefas_painel()'),
      ('rpc_tarefa_resolver', 'select rpc_tarefa_resolver(gen_random_uuid(), ''cancelada'')::text'),
      ('rpc_licao_reverter', 'select rpc_licao_reverter(gen_random_uuid(), 0)::text'),
      ('rpc_arion_painel', 'select rpc_arion_painel(7)::text'),
      ('rpc_bot_acerto', 'select rpc_bot_acerto(7)::text'),
      ('rpc_bot_casos_a_conferir', 'select rpc_bot_casos_a_conferir()::text'),
      ('rpc_bot_learning_stats', 'select rpc_bot_learning_stats()::text')) t(nome, cmd)
  loop
    set local role authenticated;
    begin
      execute c.cmd into v_txt;
      reset role;
      if v_txt !~ '"success": false' then v_vazaram := v_vazaram || c.nome; end if;   -- passou da guarda
    exception when insufficient_privilege then reset role;
              when others then reset role; v_vazaram := v_vazaram || c.nome;      -- passou da guarda e falhou depois
    end;
  end loop;
  assert v_vazaram = '{}', 'ACHADO: login sem cadastro passa a guarda em: ' || v_vazaram::text;
  raise exception 'OK: login sem cadastro barrado em todas as RPCs de painel';
end $$;
