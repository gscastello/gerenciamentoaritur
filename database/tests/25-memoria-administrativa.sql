-- Teste 25: memória administrativa do Arion (migração 206, #841 Fase 4, passo 4.7).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 204 e 206.
-- A tabela de casos entre os marcadores é a MESMA que o teste Deno (memoriaPura.test.ts) lê: banco e TS têm de concordar.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_atend uuid; v_atend2 uuid; v_fin uuid;
  -- CASOS-INICIO  [categoria, texto, com validade?, esperado (ok ou código)]
  v_casos constant jsonb := '[
    ["preferencia_atendimento", "responder com frases curtas e simpaticas", false, "ok"],
    ["linguagem", "o cliente chama o terminal de rodoviaria velha", false, "ok"],
    ["procedimento", "avisar a equipe no grupo quando o onibus quebrar", false, "ok"],
    ["linguagem", "curto", false, "CONTEUDO_INVALIDO"],
    ["linguagem", "         ", false, "CONTEUDO_INVALIDO"],
    ["inexistente", "o cliente chama o terminal de rodoviaria velha", false, "CATEGORIA_INVALIDA"],
    ["instrucao_cliente", "ligar para 98 98765 4321 antes de sair", false, "DADOS_PESSOAIS"],
    ["instrucao_cliente", "cliente de cpf 12345678901 prefere janela", false, "DADOS_PESSOAIS"],
    ["instrucao_cliente", "telefone 98987654321 do cliente novo", false, "DADOS_PESSOAIS"],
    ["instrucao_cliente", "o grupo tem 12 pessoas e 3 criancas", false, "ok"],
    ["linguagem", "hoje o cliente chama o terminal de rodoviaria", false, "TEMPORARIA_SEM_VALIDADE"],
    ["linguagem", "amanha avisar a equipe sobre o ponto novo", false, "TEMPORARIA_SEM_VALIDADE"],
    ["linguagem", "Esta semana o ponto de embarque muda de lugar", false, "TEMPORARIA_SEM_VALIDADE"],
    ["linguagem", "por enquanto o cliente prefere a janela", false, "TEMPORARIA_SEM_VALIDADE"],
    ["linguagem", "hoje o cliente chama o terminal de rodoviaria", true, "ok"],
    ["linguagem", "o cliente fala hojeano quando quer dizer agora", false, "ok"]
  ]'::jsonb;
  -- CASOS-FIM
  v_c jsonb; v_r jsonb; v_id uuid; v_id2 uuid; v_g uuid; v_n int; v_esp text; v_res text;
  v_futuro constant timestamptz := now() + interval '10 days';
begin
  -- 0) casos compartilhados com o TS
  for v_c in select * from jsonb_array_elements(v_casos) loop
    v_res := coalesce(fn_memoria_conferir(v_c ->> 1, v_c ->> 0, case when (v_c -> 2)::boolean then v_futuro end), 'ok');
    assert v_res = v_c ->> 3, '0: divergente: ' || v_c::text || ' => ' || v_res;
  end loop;
  assert fn_memoria_conferir('aaaaaaaaaaaa', 'linguagem', now() - interval '1 day') = 'VALIDADE_INVALIDA', '0: validade no passado';
  assert fn_memoria_conferir('aaaaaaaaaaaa', 'linguagem', now() + interval '91 days') = 'VALIDADE_INVALIDA', '0: validade longa';
  assert fn_memoria_conferir(repeat('a', 801), 'linguagem', null) = 'CONTEUDO_INVALIDO', '0: 801 letras';

  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-25a@example.invalid') returning id into v_atend;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-25b@example.invalid') returning id into v_atend2;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-25c@example.invalid') returning id into v_fin;
  insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 25a', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_atend2, 'Teste Sintetico Atendente 25b', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_fin, 'Teste Sintetico Financeiro 25c', 'financeiro') on conflict (id) do update set role = 'financeiro';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;

  -- 1) salvar pessoal de baixo risco: ativa, com ator confirmado
  v_r := rpc_memoria_salvar(v_atend, 'responder sempre com frases curtas e simpaticas', 'preferencia_atendimento');
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'ativa' and v_r ->> 'risco' = 'baixo' and not (v_r ->> 'repetida')::boolean, '1: ' || v_r::text;
  v_id := (v_r ->> 'id')::uuid;
  v_r := rpc_memoria_salvar(v_atend, 'responder sempre com frases curtas e simpaticas', 'preferencia_atendimento');
  assert (v_r ->> 'repetida')::boolean and (v_r ->> 'id')::uuid = v_id, '1b: repetida não duplica: ' || v_r::text;
  assert rpc_memoria_salvar(null, 'responder sempre com frases curtas', 'preferencia_atendimento') ->> 'codigo' = 'SEM_IDENTIDADE', '1c: sem ator';
  assert rpc_memoria_salvar(v_fin, 'responder sempre com frases curtas', 'preferencia_atendimento') ->> 'codigo' = 'SEM_PERMISSAO', '1d: financeiro não guarda';
  assert rpc_memoria_listar(v_fin) ->> 'codigo' = 'SEM_PERMISSAO', '1e: financeiro não consulta';

  -- 2) recusas do servidor: telefone/documento, temporária sem validade, categoria; nome de passageiro passa
  assert rpc_memoria_salvar(v_atend, 'ligar para 98987654321 antes de sair', 'instrucao_cliente') ->> 'codigo' = 'DADOS_PESSOAIS', '2a: telefone';
  assert rpc_memoria_salvar(v_atend, 'amanha avisar a equipe sobre o ponto novo', 'linguagem') ->> 'codigo' = 'TEMPORARIA_SEM_VALIDADE', '2b: amanhã';
  assert rpc_memoria_salvar(v_atend, 'amanha avisar a equipe sobre o ponto novo', 'linguagem', p_expira_em => v_futuro) ->> 'success' = 'true', '2c: amanhã com validade vira nota';
  assert rpc_memoria_salvar(v_atend, 'a Maria Teste prefere sentar na janela', 'instrucao_cliente') ->> 'success' = 'true', '2d: nome de passageiro passa';
  assert rpc_memoria_salvar(v_atend, 'texto qualquer sobre linguagem aqui', 'banana') ->> 'codigo' = 'CATEGORIA_INVALIDA', '2e: categoria';
  assert rpc_memoria_salvar(v_atend, 'texto qualquer sobre linguagem aqui', 'linguagem', p_relevancia => 9) ->> 'codigo' = 'PARAMETRO_INVALIDO', '2f: relevância';

  -- 3) risco crítico: atendente não salva; admin salva em 'revisao' e só ele ativa; relevância limitada a 3
  v_r := rpc_memoria_salvar(v_atend, 'o preco da passagem para Pirapemas mudou', 'linguagem');
  assert v_r ->> 'codigo' = 'MEMORIA_CRITICA_SO_ADMIN', '3a: ' || v_r::text;
  v_r := rpc_memoria_salvar(v_admin, 'o preco da passagem para Pirapemas mudou', 'linguagem', p_relevancia => 5);
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'revisao' and v_r ->> 'risco' = 'critico', '3b: ' || v_r::text;
  v_id2 := (v_r ->> 'id')::uuid;
  reset role;
  assert (select relevancia = 3 and aprovado_por is null from arion_memoria where id = v_id2), '3c: relevância 3, sem aprovação';
  set local role service_role;
  assert rpc_memoria_estado(v_atend, v_id2, 'ativa') ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '3d: atendente não mexe na memória do admin';
  v_r := rpc_memoria_estado(v_admin, v_id2, 'ativa');
  reset role;
  assert (v_r ->> 'success')::boolean and (select estado = 'ativa' and aprovado_por = v_admin from arion_memoria where id = v_id2), '3e: ' || v_r::text;
  set local role service_role;
  -- corrigir texto crítico volta para revisão e apaga a aprovação
  v_r := rpc_memoria_salvar(v_admin, 'o preco da passagem para Pirapemas e combinado a parte', 'linguagem', v_id2);
  reset role;
  assert v_r ->> 'estado' = 'revisao' and (select aprovado_por is null from arion_memoria where id = v_id2), '3f: ' || v_r::text;
  set local role service_role;

  -- 4) corrigir guarda um nível de desfazer; arquivar; reativar
  v_r := rpc_memoria_salvar(v_atend, 'responder com frases curtas, simpaticas e diretas', 'preferencia_atendimento', v_id);
  reset role;
  assert (v_r ->> 'success')::boolean and (select conteudo_anterior = 'responder sempre com frases curtas e simpaticas' from arion_memoria where id = v_id), '4a: ' || v_r::text;
  set local role service_role;
  assert rpc_memoria_estado(v_atend, v_id, 'arquivada') ->> 'estado' = 'arquivada', '4b: arquivar';
  assert rpc_memoria_estado(v_atend, v_id, 'ativa') ->> 'estado' = 'ativa', '4c: reativar';
  assert rpc_memoria_estado(v_atend, v_id, 'revisao') ->> 'codigo' = 'PARAMETRO_INVALIDO', '4d: estado inválido';

  -- 5) escopo: global só admin; atendente não vê global; um atendente não vê nem mexe na pessoal de outro
  assert rpc_memoria_salvar(v_atend, 'procedimento geral para avisar a equipe', 'procedimento', p_escopo => 'global') ->> 'codigo' = 'MEMORIA_GLOBAL_SO_ADMIN', '5a';
  v_r := rpc_memoria_salvar(v_admin, 'procedimento geral para avisar a equipe', 'procedimento', p_escopo => 'global');
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'ativa', '5b: ' || v_r::text;
  v_g := (v_r ->> 'id')::uuid;
  assert not exists (select 1 from jsonb_array_elements(rpc_memoria_listar(v_atend) -> 'itens') i where (i ->> 'id')::uuid = v_g), '5c: atendente não vê global';
  assert exists (select 1 from jsonb_array_elements(rpc_memoria_listar(v_admin) -> 'itens') i where (i ->> 'id')::uuid = v_g), '5d: admin vê global';
  assert not exists (select 1 from jsonb_array_elements(rpc_memoria_listar(v_atend2) -> 'itens') i where (i ->> 'id')::uuid = v_id), '5e: outro atendente não vê a pessoal';
  assert not exists (select 1 from jsonb_array_elements(rpc_memoria_listar(v_admin) -> 'itens') i where (i ->> 'id')::uuid = v_id), '5f: admin também não vê a pessoal alheia';
  assert rpc_memoria_salvar(v_atend2, 'tentando mudar a memoria alheia agora', 'linguagem', v_id) ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '5g: corrigir alheia';
  assert rpc_memoria_estado(v_atend2, v_id, 'removida') ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '5h: remover alheia';
  assert rpc_memoria_estado(v_atend, v_g, 'removida') ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '5i: atendente não remove global';

  -- 6) listar: busca, categoria, estado; vencida some; limite
  assert jsonb_array_length(rpc_memoria_listar(v_atend, 'maria teste') -> 'itens') = 1, '6a: busca';
  assert jsonb_array_length(rpc_memoria_listar(v_atend, null, 'instrucao_cliente') -> 'itens') = 1, '6b: categoria';
  assert jsonb_array_length(rpc_memoria_listar(v_atend, null, null, 'arquivada') -> 'itens') = 0, '6c: estado';
  assert jsonb_array_length(rpc_memoria_listar(v_atend, null, null, null, 1) -> 'itens') = 1, '6d: limite';
  reset role;
  update arion_memoria set expira_em = now() - interval '1 minute' where responsavel = v_atend and conteudo like 'amanha avisar%';
  set local role service_role;
  assert jsonb_array_length(rpc_memoria_listar(v_atend, 'amanha avisar') -> 'itens') = 0, '6e: vencida some';

  -- 7) remover: apaga o texto de verdade, não aparece mais, não volta, deixa histórico sem o texto
  v_r := rpc_memoria_estado(v_atend, v_id, 'removida');
  assert (v_r ->> 'success')::boolean, '7a: ' || v_r::text;
  reset role;
  assert (select estado = 'removida' and conteudo = '[memória removida]' and conteudo_anterior is null from arion_memoria where id = v_id), '7b: texto apagado';
  assert not exists (select 1 from arion_memoria where conteudo like '%frases curtas%'), '7c: texto não sobrou em lugar nenhum';
  assert (select count(*) from audit_logs where entity_table = 'arion_memoria' and entity_id = v_id and performed_by = v_atend) = 5, '7d: criar, corrigir, arquivar, reativar e remover deixam rastro';
  assert not exists (select 1 from audit_logs where entity_table = 'arion_memoria' and (before_data::text ilike '%frases curtas%' or after_data::text ilike '%frases curtas%' or after_data::text ilike '%Pirapemas%')), '7e: auditoria sem o texto';
  set local role service_role;
  assert rpc_memoria_estado(v_atend, v_id, 'ativa') ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '7f: removida não volta';
  assert rpc_memoria_salvar(v_atend, 'novo texto para a memoria removida', 'linguagem', v_id) ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '7g: nem se corrige';

  -- 8) limite por pessoa
  reset role;
  insert into arion_memoria (conteudo, categoria, responsavel) select 'zz t25 memoria de enchimento ' || g, 'linguagem', v_atend2 from generate_series(1, 200) g;
  set local role service_role;
  assert rpc_memoria_salvar(v_atend2, 'mais uma memoria que passa do limite', 'linguagem') ->> 'codigo' = 'LIMITE_DE_MEMORIAS', '8a: limite de 200';
  assert (rpc_memoria_salvar(v_atend, 'outra pessoa continua podendo guardar', 'linguagem') ->> 'success')::boolean, '8b: limite é por pessoa';

  -- 9) privilégios e RLS
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_atend2, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_n from arion_memoria;
  assert v_n = 200, '9a: RLS: atendente vê só as suas (e nenhuma removida/global): ' || v_n;
  begin insert into arion_memoria (conteudo, categoria, responsavel) values ('insert direto nao pode passar', 'linguagem', v_atend2); assert false, '9b: insert direto';
  exception when insufficient_privilege then null; end;
  begin update arion_memoria set relevancia = 1; assert false, '9c: update direto';
  exception when insufficient_privilege then null; end;
  begin perform rpc_memoria_listar(v_atend2); assert false, '9d: authenticated chamou RPC de serviço';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  assert (select count(*) from arion_memoria where escopo = 'global') >= 1 and not exists (select 1 from arion_memoria where escopo = 'pessoal' and responsavel <> v_admin), '9e: admin vê global e nenhuma pessoal alheia';
  reset role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  begin delete from arion_memoria where id = v_g; assert false, '9f: service_role deletou';
  exception when insufficient_privilege then null; end;
  begin update arion_memoria set conteudo = 'service role mexendo direto na tabela' where id = v_g; assert false, '9g: service_role atualizou direto';
  exception when insufficient_privilege then null; end;
  begin perform 1 from arion_memoria limit 1; assert false, '9h: service_role leu a tabela direto';
  exception when insufficient_privilege then null; end;
  reset role;
  set local role anon;
  begin perform rpc_memoria_listar(v_admin); assert false, '9i: anon chamou RPC';
  exception when insufficient_privilege then null; end;
  reset role;

  -- 10) a memória não concede nada: nenhuma outra função a lê (autorização, preço, vaga, atendente)
  assert not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prosrc ilike '%arion_memoria%'
       and p.proname not in ('rpc_memoria_salvar', 'rpc_memoria_estado', 'rpc_memoria_listar', 'rpc_memoria_obter')),
    '10: só as RPCs da memória leem a tabela: ' || (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosrc ilike '%arion_memoria%' and p.proname not in ('rpc_memoria_salvar', 'rpc_memoria_estado', 'rpc_memoria_listar', 'rpc_memoria_obter'));
  assert not exists (select 1 from pg_policies where tablename <> 'arion_memoria' and (qual ilike '%arion_memoria%' or with_check ilike '%arion_memoria%')), '10b: nenhuma política lê a memória';

  raise exception 'OK: memória validada pelo servidor, crítica só admin e em revisão, escopo e RLS, remoção apaga o texto, limites, ninguém mais lê a tabela';
end $$;
