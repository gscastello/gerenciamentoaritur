-- Teste 26: memória administrativa pela conversa (migração 207, #841 Fase 4, passo 4.8).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 203, 206 e 207 (a 207 redefine fn_assistente_pode, propor e decidir).
-- service_role é simulado como nos testes 14 e 25: claims com role service_role + set local role.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_atend uuid; v_atend2 uuid; v_fin uuid;
  v_corr uuid := gen_random_uuid();
  v_p jsonb; v_pid uuid; v_r jsonb; v_r2 jsonb; v_mem uuid; v_mem2 uuid; v_op uuid; v_ver text; v_n int; v_pid2 uuid;
  v_futuro constant timestamptz := now() + interval '10 days';
begin
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-26a@example.invalid') returning id into v_atend;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-26b@example.invalid') returning id into v_atend2;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-26c@example.invalid') returning id into v_fin;
  insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 26a', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_atend2, 'Teste Sintetico Atendente 26b', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_fin, 'Teste Sintetico Financeiro 26c', 'financeiro') on conflict (id) do update set role = 'financeiro';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 0) a matriz: admin e atendente guardam, corrigem e removem; financeiro e motorista não; papel nulo não
  assert fn_assistente_pode('admin', 'memoria_salvar') and fn_assistente_pode('atendente', 'memoria_corrigir') and fn_assistente_pode('atendente', 'memoria_remover'), '0a';
  assert not fn_assistente_pode('financeiro', 'memoria_salvar') and not fn_assistente_pode('financeiro', 'memoria_corrigir')
     and not fn_assistente_pode('financeiro', 'memoria_remover') and not fn_assistente_pode('motorista', 'memoria_salvar')
     and not fn_assistente_pode(null, 'memoria_salvar'), '0b: financeiro, motorista e nulo não gravam memória';
  assert fn_assistente_pode('atendente', 'criar') and fn_assistente_pode('admin', 'aprovar_excecao_preco') and not fn_assistente_pode('atendente', 'aprovar_excecao_preco'), '0c: o resto da matriz não mudou';

  set local role service_role;

  -- 1) salvar por proposta: nada grava antes do Confirmar; confirmar grava com o ator verificado, a operação e a auditoria
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'responder sempre com frases curtas e simpaticas', 'p_categoria', 'preferencia_atendimento', 'p_escopo', 'pessoal', 'p_relevancia', 4),
    'Memória: preferência de atendimento', null, null, null, null, v_corr);
  assert (v_p ->> 'success')::boolean, '1a: ' || v_p::text;
  v_pid := (v_p ->> 'proposta_id')::uuid;
  reset role;
  assert not exists (select 1 from arion_memoria where responsavel = v_atend), '1b: propor não grava memória';
  assert (select estado from assistente_propostas where id = v_pid) = 'aguardando', '1c';
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'CONCLUIDA' and not (v_r ->> 'replay')::boolean and v_r ->> 'memoria_id' is not null, '1d: ' || v_r::text;
  v_mem := (v_r ->> 'memoria_id')::uuid;
  v_op := (v_r ->> 'operacao_id')::uuid;
  reset role;
  assert (select estado = 'ativa' and responsavel = v_atend and escopo = 'pessoal' and relevancia = 4 and origem = 'conversa' from arion_memoria where id = v_mem), '1e: memória do ator, ativa';
  assert exists (select 1 from bot_operacoes where id = v_op and acao = 'memoria_salvar' and motor = 'assistente' and estado = 'concluida'
                    and pedido_por = v_atend and confirmado_por = v_atend and correlation_id = v_corr and proposta_id = v_pid), '1f: operação com ator e correlação';
  assert exists (select 1 from audit_logs where entity_table = 'arion_memoria' and entity_id = v_mem and action = 'create' and operacao_id = v_op and performed_by = v_atend), '1g: auditoria com operacao_id';
  assert not exists (select 1 from audit_logs where entity_table = 'arion_memoria' and (after_data::text ilike '%frases curtas%')), '1h: auditoria sem o texto';
  set local role service_role;

  -- 2) confirmar de novo não grava de novo (replay); outra proposta igual cai na memória que já existe
  v_r2 := rpc_assistente_decidir(v_pid, 'confirmar', v_atend, null);
  assert (v_r2 ->> 'success')::boolean and (v_r2 ->> 'replay')::boolean and v_r2 ->> 'operacao_id' = v_op::text, '2a: ' || v_r2::text;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'responder sempre com frases curtas e simpaticas', 'p_categoria', 'preferencia_atendimento', 'p_escopo', 'pessoal'),
    'Memória repetida', null, null, null, null, gen_random_uuid());
  v_r2 := rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_atend, null);
  assert (v_r2 ->> 'success')::boolean, '2b: ' || v_r2::text;
  reset role;
  assert (select count(*) from arion_memoria where responsavel = v_atend and conteudo like 'responder sempre com frases curtas%') = 1, '2c: uma memória só';
  set local role service_role;

  -- 3) corrigir por proposta: guarda o anterior; a versão vem da leitura (rpc_memoria_obter)
  v_ver := rpc_memoria_obter(v_atend, v_mem) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_corrigir',
    jsonb_build_object('p_conteudo', 'responder com frases curtas, simpaticas e diretas', 'p_categoria', 'preferencia_atendimento', 'p_relevancia', 3, 'p_versao', v_ver),
    'Corrigir memória', null, v_mem, null, null, gen_random_uuid());
  assert (v_p ->> 'success')::boolean, '3a: ' || v_p::text;
  v_pid := (v_p ->> 'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean and v_r ->> 'memoria_id' = v_mem::text, '3b: ' || v_r::text;
  reset role;
  assert (select conteudo = 'responder com frases curtas, simpaticas e diretas' and conteudo_anterior = 'responder sempre com frases curtas e simpaticas' from arion_memoria where id = v_mem), '3c: anterior guardado';
  assert exists (select 1 from audit_logs where entity_table = 'arion_memoria' and entity_id = v_mem and action = 'update' and operacao_id = (v_r ->> 'operacao_id')::uuid), '3d: auditoria da correção com operacao_id';
  set local role service_role;

  -- 4) a memória mudou depois da proposta: a proposta expira e nada muda (MEMORIA_MUDOU)
  v_ver := rpc_memoria_obter(v_atend, v_mem) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_corrigir',
    jsonb_build_object('p_conteudo', 'texto da proposta velha que nao pode valer', 'p_categoria', 'preferencia_atendimento', 'p_versao', v_ver),
    'Corrigir memória (velha)', null, v_mem, null, null, gen_random_uuid());
  v_pid := (v_p ->> 'proposta_id')::uuid;
  assert (rpc_memoria_salvar(v_atend, 'outra correcao feita por fora da proposta', 'preferencia_atendimento', v_mem) ->> 'success')::boolean, '4a';
  -- a transação do teste é uma só (now() não anda): faz de conta que a mudança veio numa transação posterior
  reset role;
  update arion_memoria set atualizado_em = clock_timestamp() + interval '5 seconds' where id = v_mem;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_atend, null);
  assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'MEMORIA_MUDOU', '4b: ' || v_r::text;
  reset role;
  assert (select estado = 'expirada' and motivo = 'MEMORIA_MUDOU' from assistente_propostas where id = v_pid), '4c';
  assert (select conteudo from arion_memoria where id = v_mem) = 'outra correcao feita por fora da proposta', '4d: memória intacta';
  set local role service_role;
  -- sem versão na proposta também não executa
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_corrigir',
    jsonb_build_object('p_conteudo', 'proposta sem versao nao deveria executar', 'p_categoria', 'preferencia_atendimento'),
    'Sem versão', null, v_mem, null, null, gen_random_uuid());
  assert rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_atend, null) ->> 'codigo' = 'MEMORIA_MUDOU', '4e: sem versão expira';

  -- 5) remover por proposta: apaga o texto de verdade e deixa rastro sem o texto
  v_ver := rpc_memoria_obter(v_atend, v_mem) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_remover', jsonb_build_object('p_versao', v_ver), 'Remover memória', null, v_mem, null, null, gen_random_uuid());
  assert (v_p ->> 'success')::boolean, '5a: ' || v_p::text;
  v_r := rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_atend, null);
  assert (v_r ->> 'success')::boolean, '5b: ' || v_r::text;
  reset role;
  assert (select estado = 'removida' and conteudo = '[memória removida]' and conteudo_anterior is null from arion_memoria where id = v_mem), '5c: texto apagado';
  assert exists (select 1 from audit_logs where entity_table = 'arion_memoria' and entity_id = v_mem and action = 'delete' and operacao_id = (v_r ->> 'operacao_id')::uuid), '5d: auditoria com operacao_id';
  assert not exists (select 1 from audit_logs where entity_table = 'arion_memoria' and entity_id = v_mem and (before_data::text ilike '%correcao feita%' or after_data::text ilike '%correcao feita%')), '5e: auditoria sem o texto';
  set local role service_role;
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_remover', jsonb_build_object('p_versao', v_ver), 'Remover de novo', null, v_mem, null, null, gen_random_uuid());
  assert v_p ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '5f: removida não se propõe de novo: ' || v_p::text;

  -- 6) papel: financeiro não propõe; outro atendente não vê a memória alheia; ator nulo ou inexistente nunca grava
  v_p := rpc_assistente_propor(v_fin, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'o financeiro nao pode guardar memoria', 'p_categoria', 'linguagem'), 'Financeiro', null, null, null, null, gen_random_uuid());
  assert v_p ->> 'codigo' = 'SEM_PERMISSAO', '6a: ' || v_p::text;
  assert rpc_assistente_propor(null, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'sem ator nao pode guardar memoria', 'p_categoria', 'linguagem'), 'Sem ator', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'SEM_IDENTIDADE', '6b';
  assert rpc_assistente_decidir(v_pid, 'confirmar', null, null) ->> 'codigo' = 'SEM_IDENTIDADE', '6c: decidir sem ator';
  v_r := rpc_memoria_salvar(v_atend, 'memoria pessoal do primeiro atendente', 'linguagem');
  v_mem2 := (v_r ->> 'id')::uuid;
  v_ver := rpc_memoria_obter(v_atend, v_mem2) #>> '{item,atualizado_em}';
  v_p := rpc_assistente_propor(v_atend2, 'web', 'teste-26', 'memoria_remover', jsonb_build_object('p_versao', v_ver), 'Remover alheia', null, v_mem2, null, null, gen_random_uuid());
  assert v_p ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '6d: outro atendente não propõe sobre a memória alheia: ' || v_p::text;
  assert rpc_memoria_obter(v_atend2, v_mem2) ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA' and rpc_memoria_obter(v_admin, v_mem2) ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '6e: nem o admin vê a pessoal alheia';
  assert rpc_memoria_obter(v_fin, v_mem2) ->> 'codigo' = 'SEM_PERMISSAO', '6f: financeiro não lê';
  -- a proposta de outra pessoa não é confirmada por quem não a fez
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'proposta do primeiro atendente aqui', 'p_categoria', 'linguagem'), 'Do primeiro', null, null, null, null, gen_random_uuid());
  v_pid := (v_p ->> 'proposta_id')::uuid;
  assert rpc_assistente_decidir(v_pid, 'confirmar', v_atend2, null) ->> 'codigo' = 'PROPOSTA_DE_OUTRO', '6g';

  -- 7) risco crítico e escopo: atendente não propõe crítica nem global; admin propõe e ela nasce em revisão
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'o preco da passagem para Pirapemas mudou', 'p_categoria', 'linguagem'), 'Crítica', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'MEMORIA_CRITICA_SO_ADMIN', '7a';
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'procedimento geral para avisar a equipe', 'p_categoria', 'procedimento', 'p_escopo', 'global'), 'Global', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'MEMORIA_GLOBAL_SO_ADMIN', '7b';
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'o preco da passagem para Pirapemas mudou', 'p_categoria', 'linguagem', 'p_relevancia', 5), 'Crítica do admin', null, null, null, null, gen_random_uuid());
  assert (v_p ->> 'success')::boolean, '7c: ' || v_p::text;
  v_r := rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r ->> 'success')::boolean and v_r ->> 'estado' = 'revisao', '7d: ' || v_r::text;
  reset role;
  assert (select estado = 'revisao' and risco = 'critico' and relevancia = 3 and aprovado_por is null from arion_memoria where id = (v_r ->> 'memoria_id')::uuid), '7e: nasce em revisão';
  -- defesa do executor: uma proposta crítica do atendente que escapou do propor (inserida direto) falha no Confirmar, sem gravar
  insert into assistente_propostas (user_id, origem, motor, tipo, args, resumo, correlation_id, expira_em)
  values (v_atend, 'web', 'assistente', 'memoria_salvar',
          jsonb_build_object('p_conteudo', 'o preco da passagem para Pirapemas mudou de novo', 'p_categoria', 'linguagem'), 'Crítica escapada', gen_random_uuid(), now() + interval '10 minutes')
  returning id into v_pid2;
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid2, 'confirmar', v_atend, null);
  assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'MEMORIA_CRITICA_SO_ADMIN', '7f: ' || v_r::text;
  reset role;
  assert (select estado = 'falhou' from assistente_propostas where id = v_pid2) and not exists (select 1 from arion_memoria where conteudo like '%de novo'), '7g: falhou e nada gravado';
  set local role service_role;
  -- admin global por proposta
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'procedimento geral para avisar a equipe', 'p_categoria', 'procedimento', 'p_escopo', 'global'), 'Global do admin', null, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r ->> 'success')::boolean, '7h: ' || v_r::text;
  assert rpc_memoria_obter(v_atend, (v_r ->> 'memoria_id')::uuid) ->> 'codigo' = 'MEMORIA_NAO_ENCONTRADA', '7i: atendente não vê a global';

  -- 8) privacidade e validade: o servidor recusa ao propor
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'ligar para 98987654321 antes de sair', 'p_categoria', 'instrucao_cliente'), 'Telefone', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'DADOS_PESSOAIS', '8a';
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'amanha avisar a equipe sobre o ponto novo', 'p_categoria', 'linguagem'), 'Temporária', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'TEMPORARIA_SEM_VALIDADE', '8b';
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'amanha avisar a equipe sobre o ponto novo', 'p_categoria', 'linguagem', 'p_expira_em', v_futuro), 'Nota com validade', null, null, null, null, gen_random_uuid());
  assert (v_p ->> 'success')::boolean, '8c: com validade passa: ' || v_p::text;
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'texto qualquer sobre linguagem aqui', 'p_categoria', 'banana'), 'Categoria', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'CATEGORIA_INVALIDA', '8d';
  assert rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_corrigir',
    jsonb_build_object('p_conteudo', 'corrigir sem dizer qual memoria', 'p_categoria', 'linguagem'), 'Sem alvo', null, null, null, null, gen_random_uuid()) ->> 'codigo' = 'DADOS_INVALIDOS', '8e: corrigir exige o alvo';

  -- 9) falha no executor (limite): vira falhou com o código da memória e nada fica pela metade
  reset role;
  insert into arion_memoria (conteudo, categoria, responsavel) select 'zz t26 memoria de enchimento ' || g, 'linguagem', v_atend2 from generate_series(1, 200) g;
  set local role service_role;
  v_p := rpc_assistente_propor(v_atend2, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'mais uma memoria que passa do limite', 'p_categoria', 'linguagem'), 'Passa do limite', null, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_atend2, null);
  assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'LIMITE_DE_MEMORIAS', '9a: ' || v_r::text;
  assert (rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'confirmar', v_atend2, null) ->> 'replay')::boolean, '9b: a falha também é replay';
  reset role;
  assert (select estado = 'falhou' from assistente_propostas where id = (v_p ->> 'proposta_id')::uuid) and (select count(*) from arion_memoria where responsavel = v_atend2) = 200, '9c';
  set local role service_role;

  -- 10) proposta vencida não executa
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'proposta vencida nao grava nada', 'p_categoria', 'linguagem'), 'Vencida', null, null, null, null, gen_random_uuid());
  v_pid := (v_p ->> 'proposta_id')::uuid;
  reset role;
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set expira_em = now() - interval '1 minute' where id = v_pid;
  alter table assistente_propostas enable trigger trg_proposta_confere;
  set local role service_role;
  assert rpc_assistente_decidir(v_pid, 'confirmar', v_atend, null) ->> 'codigo' = 'EXPIRADA', '10a';
  reset role;
  assert not exists (select 1 from arion_memoria where conteudo like 'proposta vencida%'), '10b';
  set local role service_role;

  -- 11) recusar não grava
  v_p := rpc_assistente_propor(v_atend, 'web', 'teste-26', 'memoria_salvar',
    jsonb_build_object('p_conteudo', 'proposta recusada nao grava nada', 'p_categoria', 'linguagem'), 'Recusada', null, null, null, null, gen_random_uuid());
  assert rpc_assistente_decidir((v_p ->> 'proposta_id')::uuid, 'recusar', v_atend, null) ->> 'codigo' = 'RECUSADA', '11a';
  reset role;
  assert not exists (select 1 from arion_memoria where conteudo like 'proposta recusada%'), '11b';

  -- 12) privilégios: só service_role executa as RPCs novas; a tabela continua sem escrita direta
  assert not has_function_privilege('anon', 'rpc_memoria_obter(uuid,uuid,boolean)', 'execute')
     and not has_function_privilege('authenticated', 'rpc_memoria_obter(uuid,uuid,boolean)', 'execute')
     and has_function_privilege('service_role', 'rpc_memoria_obter(uuid,uuid,boolean)', 'execute'), '12a: obter só service_role';
  assert not has_function_privilege('anon', 'rpc_assistente_decidir(uuid,text,uuid,numeric)', 'execute')
     and not has_function_privilege('authenticated', 'rpc_assistente_decidir(uuid,text,uuid,numeric)', 'execute')
     and has_function_privilege('service_role', 'rpc_assistente_decidir(uuid,text,uuid,numeric)', 'execute'), '12b: decidir só service_role';
  assert not has_function_privilege('anon', 'fn_memoria_exige_sucesso(jsonb)', 'execute') and not has_function_privilege('authenticated', 'fn_memoria_exige_sucesso(jsonb)', 'execute'), '12c';
  assert (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'rpc_assistente_propor') = 1, '12d: uma só versão de propor (ordem das migrações)';
  assert (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'rpc_assistente_decidir') = 1, '12e: uma só versão de decidir';

  -- 13) a memória não decide nada: só as RPCs da memória leem a tabela (decidir e propor chamam rpc_memoria_obter, não a tabela)
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.prosrc ilike '%arion_memoria%'
                        and p.proname not in ('rpc_memoria_salvar', 'rpc_memoria_estado', 'rpc_memoria_listar', 'rpc_memoria_obter')), '13a';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public' and p.proname in ('fn_assistente_pode', 'fn_papel_efetivo', 'fn_ator_efetivo', 'calcular_valor', 'rpc_create_reservation', 'rpc_bot_criar_reserva')
                        and p.prosrc ~* 'arion_memoria'), '13b: preço, vaga e autorização não leem a memória';

  raise exception 'OK: memória pela conversa: salvar, corrigir e remover só por proposta confirmada, replay, versão, financeiro bloqueado, crítica só admin, ator verificado e auditoria com operacao_id';
end $$;
