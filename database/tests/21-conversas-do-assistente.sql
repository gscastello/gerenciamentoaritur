-- Teste 21: conversas do Assistente guardadas por 30 dias, cada usuário vê só as suas (migração 202, #841 Fase 3).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 193-202.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_outro uuid;
  v_c1 uuid := gen_random_uuid();
  v_c2 uuid := gen_random_uuid();
  v_h jsonb; v_n int; v_total int;
begin
  select id into v_outro from users where id <> v_admin and active and deleted_at is null and not somente_leitura order by created_at limit 1;
  if v_outro is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-21@example.invalid') returning id into v_outro;
    if not exists (select 1 from users where id = v_outro) then
      insert into users (id, name, role) values (v_outro, 'Teste Sintetico Outro 21', 'atendente');
    end if;
  end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- a) service_role grava (inclui nome de passageiro: decisão do dono); o texto é limitado
  set local role service_role;
  insert into assistente_conversas (user_id, origem, correlation_id, papel, texto) values
    (v_admin, 'web', v_c1, 'usuario', 'Remarque a volta da Maria Teste Sintetico'),
    (v_admin, 'web', v_c1, 'arion', 'Proposta criada para Maria Teste Sintetico'),
    (v_outro, 'voz', v_c2, 'usuario', 'fala do outro usuario');
  begin
    insert into assistente_conversas (user_id, origem, correlation_id, papel, texto) values (v_admin, 'web', v_c1, 'usuario', repeat('x', 4001));
    reset role;
    raise exception 'FALHOU: texto acima do limite gravado';
  exception when check_violation then reset role;
  end;
  set local role service_role;
  begin
    insert into assistente_conversas (user_id, origem, correlation_id, papel, texto) values (v_admin, 'sms', v_c1, 'usuario', 'x');
    reset role;
    raise exception 'FALHOU: origem inválida gravada';
  exception when check_violation then reset role;
  end;

  -- b) service_role não atualiza nem apaga
  set local role service_role;
  begin
    update assistente_conversas set texto = 'x' where user_id = v_admin;
    reset role;
    raise exception 'FALHOU: service_role atualizou';
  exception when insufficient_privilege then reset role;
  end;
  set local role service_role;
  begin
    delete from assistente_conversas where user_id = v_admin;
    reset role;
    raise exception 'FALHOU: service_role apagou';
  exception when insufficient_privilege then reset role;
  end;

  -- c) authenticated só lê as próprias (RLS) e não insere, atualiza nem apaga
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"' || v_admin || '"}', true);
  set local role authenticated;
  select count(*) into v_n from assistente_conversas;
  reset role;
  assert v_n = 2, 'c: o admin deve ver só as 2 dele, viu ' || v_n;
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"' || v_outro || '"}', true);
  set local role authenticated;
  select count(*) into v_n from assistente_conversas where user_id = v_admin;
  reset role;
  assert v_n = 0, 'c: o outro usuário viu conversa do admin';
  set local role authenticated;
  begin
    insert into assistente_conversas (user_id, origem, correlation_id, papel, texto) values (v_outro, 'web', v_c2, 'usuario', 'x');
    reset role;
    raise exception 'FALHOU: authenticated inseriu';
  exception when insufficient_privilege then reset role;
  end;
  set local role authenticated;
  begin
    delete from assistente_conversas;
    reset role;
    raise exception 'FALHOU: authenticated apagou';
  exception when insufficient_privilege then reset role;
  end;
  set local role authenticated;
  begin
    update assistente_conversas set texto = 'x';
    reset role;
    raise exception 'FALHOU: authenticated atualizou';
  exception when insufficient_privilege then reset role;
  end;

  -- d) anon não vê nem insere
  set local role anon;
  begin
    perform 1 from assistente_conversas;
    reset role;
    raise exception 'FALHOU: anon leu';
  exception when insufficient_privilege then reset role;
  end;
  set local role anon;
  begin
    insert into assistente_conversas (user_id, origem, correlation_id, papel, texto) values (v_outro, 'web', v_c2, 'usuario', 'x');
    reset role;
    raise exception 'FALHOU: anon inseriu';
  exception when insufficient_privilege then reset role;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- e) RPC: só do próprio usuário, em ordem, agrupada por dia e por correlação
  set local role service_role;
  v_h := rpc_assistente_conversas(v_admin, 200, 30);
  reset role;
  assert (v_h->>'success')::boolean, 'e: ' || v_h::text;
  assert jsonb_array_length(v_h->'por_dia') = 1 and jsonb_array_length(v_h #> '{por_dia,0,conversas}') = 1, 'e: um dia, uma conversa';
  assert v_h #>> '{por_dia,0,conversas,0,correlation_id}' = v_c1::text, 'e: correlação';
  assert v_h #>> '{por_dia,0,conversas,0,mensagens,0,papel}' = 'usuario' and v_h #>> '{por_dia,0,conversas,0,mensagens,1,papel}' = 'arion', 'e: ordem';
  assert position('fala do outro usuario' in v_h::text) = 0, 'e: vazou conversa do outro';
  set local role service_role;
  v_h := rpc_assistente_conversas(v_outro, 200, 30);
  reset role;
  assert position(v_c1::text in v_h::text) = 0 and position(v_c2::text in v_h::text) > 0, 'e: o outro vê só o seu';

  -- f) identidade e acesso da RPC
  set local role service_role;
  assert (rpc_assistente_conversas(null, 200, 30)->>'codigo') = 'SEM_IDENTIDADE', 'f: ator nulo';
  assert (rpc_assistente_conversas(gen_random_uuid(), 200, 30)->>'codigo') = 'SEM_IDENTIDADE', 'f: ator inexistente';
  reset role;
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"' || v_outro || '"}', true);
  set local role authenticated;
  begin
    perform rpc_assistente_conversas(v_admin, 200, 30);
    reset role;
    raise exception 'FALHOU: authenticated executou a RPC';
  exception when insufficient_privilege then reset role;
  end;
  set local role anon;
  begin
    perform rpc_assistente_conversas(v_admin, 200, 30);
    reset role;
    raise exception 'FALHOU: anon executou a RPC';
  exception when insufficient_privilege then reset role;
  end;
  set local role authenticated;
  begin
    perform fn_purgar_assistente_conversas(30);
    reset role;
    raise exception 'FALHOU: authenticated executou a purga';
  exception when insufficient_privilege then reset role;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- g) limite: no máximo 200 mensagens (as mais recentes) e mínimo 1
  insert into assistente_conversas (user_id, origem, correlation_id, papel, texto)
    select v_admin, 'web', gen_random_uuid(), 'usuario', 'm' || g from generate_series(1, 210) g;
  set local role service_role;
  v_h := rpc_assistente_conversas(v_admin, 100000, 30);
  select sum(jsonb_array_length(c -> 'mensagens')) into v_total
    from jsonb_array_elements(v_h -> 'por_dia') d, jsonb_array_elements(d -> 'conversas') c;
  assert (v_h->>'limite')::int = 200 and v_total = 200, 'g: teto de 200, veio ' || v_total;
  v_h := rpc_assistente_conversas(v_admin, 0, 100);
  select sum(jsonb_array_length(c -> 'mensagens')) into v_total
    from jsonb_array_elements(v_h -> 'por_dia') d, jsonb_array_elements(d -> 'conversas') c;
  reset role;
  assert (v_h->>'limite')::int = 1 and (v_h->>'dias')::int = 30 and v_total = 1, 'g: piso 1 e dias até 30';

  -- h) retenção: a purga remove o que passou de 30 dias e mantém o recente; a RPC já não mostra o velho
  delete from assistente_conversas where user_id = v_admin and texto like 'm%';
  insert into assistente_conversas (user_id, origem, correlation_id, papel, texto, criado_em) values
    (v_admin, 'web', gen_random_uuid(), 'usuario', 'velha 31 dias', now() - interval '31 days'),
    (v_admin, 'web', gen_random_uuid(), 'usuario', 'velha 45 dias', now() - interval '45 days'),
    (v_admin, 'web', gen_random_uuid(), 'usuario', 'recente 29 dias', now() - interval '29 days');
  set local role service_role;
  v_h := rpc_assistente_conversas(v_admin, 200, 30);
  reset role;
  assert position('velha 31 dias' in v_h::text) = 0 and position('recente 29 dias' in v_h::text) > 0, 'h: RPC mostra só 30 dias';
  v_n := fn_purgar_assistente_conversas(30);
  assert v_n >= 2, 'h: a purga removeu ' || v_n;
  assert not exists (select 1 from assistente_conversas where texto in ('velha 31 dias', 'velha 45 dias')), 'h: velha sobrou';
  assert exists (select 1 from assistente_conversas where texto = 'recente 29 dias'), 'h: recente sumiu';
  assert (select count(*) from assistente_conversas where correlation_id in (v_c1, v_c2)) = 3, 'h: as de hoje sumiram';
  assert exists (select 1 from cron.job where jobname = 'assistente-conversas-purga'), 'h: purga não agendada';

  raise exception 'OK: conversas do Assistente: escrita só service_role, cada usuário vê as suas, sem update/delete, 30 dias com purga agendada, limite de 200';
end $$;
