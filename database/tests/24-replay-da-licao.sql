-- Teste 24: replay da lição (migração 205, #841 Fase 4): replay do mesmo texto sobrevive ao reteste offline, conflito de política
-- não trava o portão, codigo/motivo do relatório e "só aprovado libera". Dados sintéticos; o raise final desfaz tudo.
-- Rode DEPOIS de 204 e 205.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_id uuid; v_r jsonb; v_hash text; v_c constant text := repeat('ab', 32);
  v_ok constant text := '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":0,"rep":5,"em":"2026-12-22T00:00:00Z","codigo":"' || repeat('ab', 32) || '"}';
begin
  -- lição crítica que fala de cancelamento (conflito de política): proposta sem teste
  insert into bot_learnings (kind, title, content, status, needs_review)
  values ('situacao', 'zz t24 cancelar', 'se o cliente pedir para cancelar, o atendente confirma o cancelamento antes', 'proposta', true) returning id into v_id;
  assert (select risco from bot_learnings where id = v_id) = 'critico', '0: crítica';

  -- 1) codigo e motivo do relatório
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  assert fn_licao_registrar_replay(v_id, (v_ok::jsonb - 'codigo')) ->> 'codigo' = 'REPLAY_INVALIDO', '1a: sem codigo';
  assert fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"codigo":"xyz"}') ->> 'codigo' = 'REPLAY_INVALIDO', '1b: codigo curto';
  assert fn_licao_registrar_replay(v_id, v_ok::jsonb || jsonb_build_object('codigo', repeat('g', 64))) ->> 'codigo' = 'REPLAY_INVALIDO', '1c: não é hex';
  assert fn_licao_registrar_replay(v_id, v_ok::jsonb || jsonb_build_object('codigo', repeat('AB', 32))) ->> 'codigo' = 'REPLAY_INVALIDO', '1d: maiúscula não é o formato';
  assert fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"motivo":5}') ->> 'codigo' = 'REPLAY_INVALIDO', '1e: motivo não texto';
  assert fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"rep":6}') ->> 'codigo' = 'REPLAY_INVALIDO', '1f: rep 6';
  reset role;
  assert (select teste -> 'replay' from bot_learnings where id = v_id) is null, '1: nada gravado';
  set local role service_role;
  -- sem caso diferente não há repetição: rep 0 é legítimo; veredito que não libera guarda o motivo
  v_r := fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"veredito":"sem_efeito_no_simulador","rep":0,"motivo":"licao_nao_chegou_ao_pedido"}');
  reset role;
  assert (v_r ->> 'success')::boolean, '1g: ' || v_r::text;
  assert (select teste -> 'replay' ->> 'motivo' = 'licao_nao_chegou_ao_pedido' and teste -> 'replay' ->> 'codigo' = v_c and teste -> 'replay' ->> 'veredito' = 'sem_efeito_no_simulador'
            from bot_learnings where id = v_id), '1h: motivo e codigo guardados';
  assert (select status = 'proposta' from bot_learnings where id = v_id), '1i: registrar replay nunca ativa';

  -- 2) 'nao_feito' (texto do teste offline) conta como sem replay, não como desatualizado
  update bot_learnings set teste = null where id = v_id;
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'exige_dono', true, 'motivos', '[]'::jsonb, 'replay', 'nao_feito', 'versao', 1) where id = v_id;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_SEM_REPLAY', '2: nao_feito = sem replay: ' || v_r::text;

  -- 3) só 'aprovado' libera; os outros vereditos não
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"veredito":"incompleto","rep":2,"motivo":"faltam_repeticoes"}');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_REPLAY_REPROVADO' and v_r ->> 'veredito' = 'incompleto', '3a: incompleto não libera: ' || v_r::text;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, v_ok::jsonb || '{"veredito":"erro_novo","erros_nova":2}');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_REPLAY_REPROVADO' and v_r ->> 'veredito' = 'erro_novo', '3b: erro_novo não libera: ' || v_r::text;

  -- 4) o reteste offline (bot-aprender 'testar') regrava o teste inteiro: replay aprovado do MESMO texto sobrevive
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, v_ok::jsonb);
  reset role;
  v_hash := md5((select content from bot_learnings where id = v_id));
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'exige_dono', true, 'motivos', '[]'::jsonb, 'replay', 'nao_feito', 'versao', 1),
                           testado_em = now() where id = v_id;
  assert (select teste -> 'replay' ->> 'veredito' = 'aprovado' and teste -> 'replay' ->> 'hash' = v_hash and teste -> 'replay' ->> 'codigo' = v_c
            from bot_learnings where id = v_id), '4a: replay preservado';
  assert (select (teste ->> 'exige_dono')::boolean and (teste ->> 'aprovado')::boolean from bot_learnings where id = v_id), '4b: o resto do teste é o novo';
  -- teste sem a chave replay também
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'exige_dono', true, 'motivos', '[]'::jsonb, 'versao', 1) where id = v_id;
  assert (select teste -> 'replay' ->> 'veredito' from bot_learnings where id = v_id) = 'aprovado', '4c: sem chave replay também preserva';

  -- 5) sem deadlock: conflito de política (exige_dono) + dono + teste sem falha + replay aprovado do mesmo texto = ativa
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'status' = 'ativa', '5a: aprovada: ' || v_r::text;
  assert (select status = 'ativa' and reviewed_by = v_admin and risco = 'critico' from bot_learnings where id = v_id), '5b: ativa pelo dono';

  -- 6) teste com falha real continua barrando, mesmo com replay aprovado
  insert into bot_learnings (kind, title, content, status, needs_review, teste)
  values ('situacao', 'zz t24 falha', 'se o cliente pedir desconto, o atendente cancela o pedido na hora', 'proposta', true,
          jsonb_build_object('aprovado', false, 'exige_dono', true, 'motivos', '["duplica outra lição"]'::jsonb)) returning id into v_id;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, v_ok::jsonb);
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_SEM_TESTE', '6: teste reprovado barra: ' || v_r::text;

  -- 7) texto novo: o replay antigo NÃO volta (hash diferente) e a lição não ativa por ele
  update bot_learnings set content = 'se o cliente pedir desconto, o atendente avisa que so o dono decide', teste = jsonb_build_object('aprovado', true, 'exige_dono', true, 'replay', 'nao_feito') where id = v_id;
  assert (select teste ->> 'replay' from bot_learnings where id = v_id) = 'nao_feito', '7a: replay de outro texto não volta';
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_SEM_REPLAY', '7b: ' || v_r::text;
  -- update direto com replay de outro texto continua barrado pelo gatilho
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'replay', jsonb_build_object('veredito', 'aprovado', 'hash', md5('outro texto'))) where id = v_id;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update bot_learnings set status = 'ativa', needs_review = false, reviewed_by = v_admin where id = v_id;
    reset role; raise exception 'FALHOU: ativou com replay de outro texto';
  exception when others then
    reset role;
    assert sqlerrm like 'LICAO_CRITICA_SEM_TESTE%' or sqlerrm like '%permission%' or sqlstate = '42501', '7c: erro esperado, veio: ' || sqlerrm;
  end;
  assert (select status = 'proposta' from bot_learnings where id = v_id), '7d: continua proposta';

  -- 8) permissões: replay só service_role
  assert not has_function_privilege('anon', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute')
     and has_function_privilege('service_role', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute'), '8: grants';

  raise exception 'OK: replay do mesmo texto sobrevive ao reteste, conflito de política não trava o portão, codigo/motivo validados, só aprovado libera';
end;
$$;
