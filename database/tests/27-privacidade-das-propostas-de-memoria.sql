-- Teste 27: privacidade das propostas de memória (migração 208, #841 Fase 4).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 193, 206, 207 e 208.
-- O texto de uma memória removida não pode ficar em assistente_propostas (args, resumo), nem em operação, transição ou auditoria.
do $$
declare
  v_atend uuid; v_atend2 uuid;
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_p jsonb; v_r jsonb; v_s jsonb; v_c jsonb; v_x jsonb;
  v_ps uuid; v_pc uuid; v_pr uuid; v_pa uuid; v_pb uuid; v_mem uuid; v_mem2 uuid; v_ver text; v_n int;
  v_hash text; v_antes jsonb; v_depois jsonb; v_dir uuid; v_msg text;
begin
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-27a@example.invalid') returning id into v_atend;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-27b@example.invalid') returning id into v_atend2;
  insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 27a', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_atend2, 'Teste Sintetico Atendente 27b', 'atendente') on conflict (id) do update set role = 'atendente';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;

  -- 1) guardar por proposta: com a memória viva a proposta guarda o texto (é a cópia do que a pessoa pediu)
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'segredo sensivel alfa do atendimento', 'p_categoria', 'linguagem'),
    E'Memória: Jeito de falar\nCampo: Texto\nNovo: segredo sensivel alfa do atendimento', null, null, null, null, gen_random_uuid());
  v_ps := (v_p ->> 'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_ps, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean, '1a: ' || v_r::text;
  v_mem := (v_r ->> 'memoria_id')::uuid;
  reset role;
  assert (select args ->> 'p_conteudo' = 'segredo sensivel alfa do atendimento' and resumo like '%alfa%' from assistente_propostas where id = v_ps), '1b: memória viva, proposta intacta';
  v_hash := (select encode(sha256(convert_to(resumo || (args ->> 'p_conteudo'), 'UTF8')), 'hex') from assistente_propostas where id = v_ps);
  set local role service_role;

  -- 2) corrigir por proposta: o texto antigo fica no resumo ("Atual"), o novo nos args
  v_ver := rpc_memoria_obter(v_atend, v_mem) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_corrigir',
    jsonb_build_object('p_conteudo', 'segredo sensivel beta do atendimento', 'p_categoria', 'linguagem', 'p_versao', v_ver),
    E'Memória: Jeito de falar\nCampo: Texto\nAtual: segredo sensivel alfa do atendimento\nNovo: segredo sensivel beta do atendimento', null, v_mem, null, null, gen_random_uuid());
  v_pc := (v_p ->> 'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pc, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean, '2a: ' || v_r::text;

  -- 3) remover por proposta (o executor da 207, sem mudança): todas as propostas da memória perdem o texto
  v_ver := rpc_memoria_obter(v_atend, v_mem) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_remover', jsonb_build_object('p_versao', v_ver),
    E'Memória: Jeito de falar\nCampo: Texto\nAtual: segredo sensivel beta do atendimento\nNovo: será esquecido', null, v_mem, null, null, gen_random_uuid());
  v_pr := (v_p ->> 'proposta_id')::uuid;
  reset role;
  select to_jsonb(p) - 'args' - 'resumo' into v_antes from assistente_propostas p where id = v_ps;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pr, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean, '3a: ' || v_r::text;
  reset role;
  assert (select estado = 'removida' and conteudo = '[memória removida]' from arion_memoria where id = v_mem), '3b: memória removida';
  assert (select count(*) from assistente_propostas where id in (v_ps, v_pc, v_pr)
            and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.'
            and jsonb_typeof(args -> 'texto_apagado') = 'object' and length(args #>> '{texto_apagado,sha256}') = 64 and args #>> '{texto_apagado,em}' is not null) = 3,
         '3c: as três propostas (guardar, corrigir, remover) sem texto e com o hash';
  assert (select args #>> '{texto_apagado,sha256}' from assistente_propostas where id = v_ps) = v_hash, '3d: o hash é o do texto que foi apagado';
  select to_jsonb(p) - 'args' - 'resumo' into v_depois from assistente_propostas p where id = v_ps;
  assert v_antes = v_depois, '3e: tipo, ator, estado, ids, datas e resultado da proposta não mudaram: ' || v_antes::text || ' / ' || v_depois::text;
  assert (select estado = 'concluida' and operacao_id is not null and user_id = v_atend and alvo_id = v_mem from assistente_propostas where id = v_pr), '3f: a remoção segue concluída, com operação e alvo';
  assert (select args ->> 'p_versao' = v_ver from assistente_propostas where id = v_pr), '3g: o que não é texto (versão) fica';
  -- em lugar nenhum do rastro sobrou o texto
  assert not exists (select 1 from assistente_propostas where (args::text || resumo || coalesce(resultado::text, '') || coalesce(motivo, '')) ilike '%sensivel%'), '3h: assistente_propostas';
  assert not exists (select 1 from bot_operacoes where (coalesce(pedido::text, '') || coalesce(resultado::text, '') || coalesce(erro, '')) ilike '%sensivel%'), '3i: bot_operacoes';
  assert not exists (select 1 from bot_transicoes where (coalesce(motivo, '') || coalesce(dados::text, '')) ilike '%sensivel%'), '3j: bot_transicoes';
  assert not exists (select 1 from audit_logs where (coalesce(before_data::text, '') || coalesce(after_data::text, '')) ilike '%sensivel%'), '3k: audit_logs';
  assert (select count(*) from bot_transicoes where entidade = 'proposta' and entidade_id = v_pr and para = 'concluida') = 1, '3l: o histórico de transições continua';

  -- 4) recusa, expiração, substituição e falha: nunca viraram memória e perdem o texto na hora
  set local role service_role;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'segredo sensivel gama recusado', 'p_categoria', 'linguagem'),
    'Texto: segredo sensivel gama recusado', null, null, null, null, gen_random_uuid());
  assert rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'recusar', v_atend, null) ->> 'codigo' = 'RECUSADA', '4a';
  reset role;
  assert (select estado = 'recusada' and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.' from assistente_propostas where id = (v_p ->> 'proposta_id')::uuid), '4b: recusada sem texto';
  assert not exists (select 1 from arion_memoria where conteudo like '%gama%'), '4c: nada foi guardado';

  set local role service_role;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'segredo sensivel delta vencido', 'p_categoria', 'linguagem'),
    'Texto: segredo sensivel delta vencido', null, null, null, null, gen_random_uuid());
  v_pa := (v_p ->> 'proposta_id')::uuid;
  reset role;
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set expira_em = now() - interval '1 minute' where id = v_pa;
  alter table assistente_propostas enable trigger trg_proposta_confere;
  set local role service_role;
  assert rpc_assistente_decidir(v_pa, 'confirmar', v_atend, null) ->> 'codigo' = 'EXPIRADA', '4d';
  reset role;
  assert (select estado = 'expirada' and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.' from assistente_propostas where id = v_pa), '4e: expirada sem texto';

  set local role service_role;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'segredo sensivel epsilon trocado', 'p_categoria', 'linguagem'),
    'Texto: segredo sensivel epsilon trocado', null, null, null, null, gen_random_uuid());
  v_pa := (v_p ->> 'proposta_id')::uuid;
  v_s := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'texto novo que vale no lugar', 'p_categoria', 'linguagem'),
    'Texto: texto novo que vale no lugar', null, null, null, null, gen_random_uuid(), p_substituir => true);
  assert (v_s ->> 'success')::boolean, '4f: ' || v_s::text;
  reset role;
  assert (select estado = 'substituida' and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.' from assistente_propostas where id = v_pa), '4g: substituída sem texto';
  assert (select estado = 'aguardando' and args ->> 'p_conteudo' = 'texto novo que vale no lugar' from assistente_propostas where id = (v_s ->> 'proposta_id')::uuid), '4h: a nova, que aguarda, mantém o texto';

  -- falha: crítica de atendente escapou do propor (inserida direto): falha no executor e o texto some
  insert into assistente_propostas (user_id, origem, motor, tipo, args, resumo, correlation_id, expira_em)
  values (v_atend, 'web', 'assistente', 'memoria_salvar', jsonb_build_object('p_conteudo', 'o preco sensivel zeta da passagem mudou', 'p_categoria', 'linguagem'),
          'Texto: o preco sensivel zeta da passagem mudou', gen_random_uuid(), now() + interval '10 minutes') returning id into v_pb;
  set local role service_role;
  assert rpc_assistente_decidir(v_pb, 'confirmar', v_atend, null) ->> 'codigo' = 'MEMORIA_CRITICA_SO_ADMIN', '4i';
  reset role;
  assert (select estado = 'falhou' and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.' and motivo like 'MEMORIA_CRITICA_SO_ADMIN%' from assistente_propostas where id = v_pb), '4j: falhou sem texto, com o motivo';

  -- 5) remoção direta (a tela, sem proposta): a proposta que criou a memória também perde o texto; a de outra pessoa não
  set local role service_role;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'segredo sensivel eta guardado', 'p_categoria', 'linguagem'),
    'Texto: segredo sensivel eta guardado', null, null, null, null, gen_random_uuid());
  v_ps := (v_p ->> 'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_ps, 'confirmar', v_atend, null);
  v_mem2 := (v_r ->> 'memoria_id')::uuid;
  v_x := rpc_assistente_propor(v_atend2, 'web', 'teste-27', 'memoria_salvar', jsonb_build_object('p_conteudo', 'memoria do outro atendente permanece', 'p_categoria', 'linguagem'),
    'Texto: memoria do outro atendente permanece', null, null, null, null, gen_random_uuid());
  assert (rpc_assistente_decidir((v_x ->> 'proposta_id')::uuid, 'confirmar', v_atend2, null) ->> 'success')::boolean, '5a';
  assert (rpc_memoria_estado(v_atend, v_mem2, 'removida') ->> 'success')::boolean, '5b';
  reset role;
  assert (select estado = 'concluida' and not (args ? 'p_conteudo') and resumo = 'Texto da memória apagado.' from assistente_propostas where id = v_ps), '5c: removida pela tela, proposta sem texto';
  assert (select args ->> 'p_conteudo' = 'memoria do outro atendente permanece' from assistente_propostas where id = (v_x ->> 'proposta_id')::uuid), '5d: proposta de outra memória intacta';
  -- arquivar não apaga nada (a memória segue existindo)
  select id into v_dir from arion_memoria where responsavel = v_atend2 and conteudo like 'memoria do outro%';
  set local role service_role;
  assert (rpc_memoria_estado(v_atend2, v_dir, 'arquivada') ->> 'success')::boolean, '5e';
  reset role;
  assert (select args ->> 'p_conteudo' = 'memoria do outro atendente permanece' from assistente_propostas where id = (v_x ->> 'proposta_id')::uuid), '5f: arquivar não apaga o texto da proposta';

  -- 6) a função: idempotente, só para propostas decididas, só de memória, só service_role
  assert fn_memoria_apagar_texto_das_propostas(v_ps, null) = 0 and fn_memoria_apagar_texto_das_propostas(null, v_mem2) = 0, '6a: repetir não muda nada';
  assert fn_memoria_apagar_texto_das_propostas(null, null) = 0, '6b: sem alvo não apaga nada';
  assert fn_memoria_apagar_texto_das_propostas((v_s ->> 'proposta_id')::uuid, null) = 0
     and (select args ->> 'p_conteudo' from assistente_propostas where id = (v_s ->> 'proposta_id')::uuid) = 'texto novo que vale no lugar', '6c: proposta que aguarda não é apagada';
  insert into assistente_propostas (user_id, origem, motor, tipo, args, resumo, correlation_id, expira_em, estado, motivo)
  values (v_atend, 'web', 'assistente', 'ensinar', jsonb_build_object('p_conteudo', 'lição que não é memória'), 'Texto: lição que não é memória', gen_random_uuid(),
          now() + interval '10 minutes', 'recusada', 'RECUSADA') returning id into v_pa;
  assert fn_memoria_apagar_texto_das_propostas(v_pa, null) = 0 and (select args ->> 'p_conteudo' from assistente_propostas where id = v_pa) = 'lição que não é memória', '6d: só proposta de memória';
  assert not has_function_privilege('anon', 'fn_memoria_apagar_texto_das_propostas(uuid,uuid)', 'execute')
     and not has_function_privilege('authenticated', 'fn_memoria_apagar_texto_das_propostas(uuid,uuid)', 'execute')
     and has_function_privilege('service_role', 'fn_memoria_apagar_texto_das_propostas(uuid,uuid)', 'execute'), '6e: só service_role';
  assert not has_function_privilege('authenticated', 'fn_proposta_de_memoria_apaga_texto()', 'execute'), '6f';
  begin
    set local role authenticated;
    perform fn_memoria_apagar_texto_das_propostas(v_ps, null);
    reset role;
    assert false, '6g: authenticated não pode chamar';
  exception when insufficient_privilege then
    reset role;
  end;

  -- 7) a imutabilidade das propostas segue valendo: só o apagamento da função, só nesse recorte
  begin
    update assistente_propostas set resumo = 'outro texto' where id = v_ps;
    assert false, '7a: proposta decidida não muda';
  exception when check_violation then null; end;
  perform set_config('app.apagar_texto_da_proposta', 'on', true);
  begin
    update assistente_propostas set motivo = 'mexi' where id = v_ps;
    assert false, '7b: com o sinal ligado, outro campo continua recusado';
  exception when check_violation then null; end;
  begin
    update assistente_propostas set args = args || '{"x": 1}'::jsonb where id = v_ps;
    assert false, '7c: com o sinal ligado, args com outra chave continua recusado';
  exception when check_violation then null; end;
  begin
    update assistente_propostas set resumo = 'Texto da memória apagado.', args = (args - 'p_conteudo') || '{"texto_apagado": {"em": "x"}}'::jsonb where id = v_pa;
    assert false, '7d: com o sinal ligado, proposta que não é de memória continua recusada';
  exception when check_violation then null; end;
  begin
    update assistente_propostas set args = args || jsonb_build_object('p_conteudo', 'texto voltou') where id = v_ps;
    assert false, '7e: o texto não volta';
  exception when check_violation then null; end;
  perform set_config('app.apagar_texto_da_proposta', '', true);

  -- 8) o corpo do executor não foi tocado e só há uma versão de cada função
  assert (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('rpc_assistente_decidir', 'rpc_assistente_propor', 'rpc_memoria_estado')) = 3, '8a: uma versão de cada';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.prosrc ilike '%arion_memoria%'
                        and p.proname not in ('rpc_memoria_salvar', 'rpc_memoria_estado', 'rpc_memoria_listar', 'rpc_memoria_obter')), '8b: só as RPCs da memória leem a tabela';

  raise exception 'OK: proposta de memória perde o texto ao remover a memória, recusar, expirar, substituir ou falhar; o hash fica; o resto da proposta e a imutabilidade seguem; só service_role apaga';
end $$;
