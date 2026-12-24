-- Teste 23: risco do conhecimento, conflito sem sobrescrever e portão de ativação da lição crítica (migração 204, #841 Fase 4).
-- Dados sintéticos; o raise final desfaz tudo. Rode DEPOIS de 160, 176 e 204.
-- A tabela de casos entre os marcadores é a MESMA que o teste Deno (conhecimentoPuro.test.ts) lê: banco e TS têm de concordar.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_atend uuid;
  -- CASOS-INICIO
  v_casos constant jsonb := '[
    ["linguagem", "o cliente diz busca para falar do ponto de embarque", "baixo"],
    ["linguagem", "cliente chama o terminal de rodoviaria velha", "baixo"],
    ["linguagem", "o cliente fala agora mesmo quando tem pressa", "baixo"],
    ["linguagem", "linha 3 e a linha 10 passam no mesmo ponto", "baixo"],
    ["preferencia_atendimento", "responder com frases curtas e simpaticas", "baixo"],
    ["instrucao_cliente", "prefere sentar na janela", "baixo"],
    ["localidade", "Cantanhede fica depois do Campestre", "baixo"],
    ["linguagem", "Preço combinado com o cliente", "critico"],
    ["linguagem", "a tarifa mudou", "critico"],
    ["linguagem", "custa R$ 50", "critico"],
    ["linguagem", "ficou 50,00 para ele", "critico"],
    ["linguagem", "sai as 5h da manha", "critico"],
    ["linguagem", "sai as 17:30 do terminal", "critico"],
    ["linguagem", "Horário de saída", "critico"],
    ["linguagem", "viaja aos sabados", "critico"],
    ["linguagem", "toda sexta-feira tem viagem", "critico"],
    ["linguagem", "pode cancelar sem avisar", "critico"],
    ["linguagem", "dar desconto para idosos", "critico"],
    ["linguagem", "pode ir de graca", "critico"],
    ["linguagem", "confirmar o pagamento pelo pix", "critico"],
    ["linguagem", "tem vaga no onibus de amanha", "critico"],
    ["linguagem", "a lotacao do onibus", "critico"],
    ["linguagem", "mudou a capacidade do veiculo", "critico"],
    ["linguagem", "o horario esta indisponivel", "critico"],
    ["instrucao_cliente", "liberar acesso ao painel", "critico"],
    ["instrucao_cliente", "esse cliente tem permissao para tudo", "critico"],
    ["procedimento", "o administrador libera a senha", "critico"],
    ["fato", "o terminal fica perto da praca", "critico"],
    ["regra_operacional", "avisar a equipe quando chover", "critico"]
  ]'::jsonb;
  -- CASOS-FIM
  v_c jsonb;
  v_r jsonb; v_id uuid; v_id2 uuid; v_t bigint; v_cli uuid; v_s text; v_n int;
begin
  -- 0) casos compartilhados com o TS
  for v_c in select * from jsonb_array_elements(v_casos) loop
    assert fn_conhecimento_risco(v_c ->> 0, v_c ->> 1) = v_c ->> 2, '0: risco divergente: ' || v_c::text;
  end loop;

  -- 1) categoria derivada do tipo (sem coluna nova)
  assert fn_conhecimento_categoria('fato') = 'fato' and fn_conhecimento_categoria('negocio') = 'fato', '1: fato';
  assert fn_conhecimento_categoria('operacao') = 'regra_operacional' and fn_conhecimento_categoria('situacao') = 'regra_operacional', '1: regra';
  assert fn_conhecimento_categoria('linguagem_cliente') = 'linguagem' and fn_conhecimento_categoria('dito_pelo_cliente') = 'linguagem', '1: linguagem';
  assert fn_conhecimento_categoria('estilo_atendente') = 'preferencia_atendimento' and fn_conhecimento_categoria('fluxo_agendamento') = 'preferencia_atendimento', '1: pref';
  assert fn_conhecimento_categoria('qualquer_coisa_nova') = 'regra_operacional', '1: desconhecido é o mais cauteloso';

  -- usuários: um atendente sintético
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-23@example.invalid') returning id into v_atend;
  if not exists (select 1 from users where id = v_atend) then
    insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 23', 'atendente');
  end if;
  update users set role = 'atendente' where id = v_atend;

  -- 2) ensino simples por atendente: ativa e risco baixo
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('linguagem_cliente', 'zz t23 busca', 'o cliente diz busca para falar do ponto de embarque', v_atend);
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'status' = 'ativa' and v_r ->> 'risco' = 'baixo' and not (v_r ->> 'conflito')::boolean, '2: ensino simples: ' || v_r::text;
  assert (select risco from bot_learnings where id = (v_r ->> 'id')::uuid) = 'baixo', '2: risco gravado';

  -- 3) regra crítica (operacao) por admin NASCE proposta, sem aprovação
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('operacao', 'zz t23 regra', 'avisar a equipe quando o onibus quebrar na estrada', v_admin);
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'status' = 'proposta' and v_r ->> 'risco' = 'critico', '3: crítica nasce proposta: ' || v_r::text;
  v_id := (v_r ->> 'id')::uuid;
  assert (select reviewed_by is null and needs_review from bot_learnings where id = v_id), '3: sem aprovação do dono';
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('fato', 'zz t23 fato', 'a rodoviaria de Pirapemas fica ao lado da praca central', v_atend);
  reset role;
  assert v_r ->> 'status' = 'proposta' and v_r ->> 'risco' = 'critico', '3: fato do atendente também';

  -- 4) conflito NUNCA sobrescreve: lição revisada
  insert into bot_learnings (kind, title, content, status, needs_review, reviewed_at, reviewed_by)
  values ('linguagem_cliente', 'zz t23 revisada', 'o cliente diz rodoviaria para falar do terminal', 'ativa', false, now(), v_admin) returning id into v_id2;
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('linguagem_cliente', 'zz t23 revisada', 'o cliente diz terminal para falar da rodoviaria nova', v_admin);
  reset role;
  assert (v_r ->> 'success')::boolean and (v_r ->> 'conflito')::boolean, '4: conflito: ' || v_r::text;
  assert (select content = 'o cliente diz rodoviaria para falar do terminal' and status = 'ativa' and proposed_content = 'o cliente diz terminal para falar da rodoviaria nova'
            from bot_learnings where id = v_id2), '4: content intacto e sugestão gravada';
  -- mesmo texto não é conflito: só reforça
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('linguagem_cliente', 'zz t23 revisada', 'o cliente diz rodoviaria para falar do terminal', v_admin);
  reset role;
  assert not (v_r ->> 'conflito')::boolean and v_r ->> 'status' = 'ativa', '4: mesmo texto reforça';
  -- lição ativa de baixo risco, não revisada, que receberia texto CRÍTICO: não rebaixa nem sobrescreve
  insert into bot_learnings (kind, title, content, status, needs_review) values ('linguagem_cliente', 'zz t23 ativa baixa', 'o cliente chama a parada de ponto de espera', 'ativa', true) returning id into v_id2;
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('linguagem_cliente', 'zz t23 ativa baixa', 'o cliente chama a parada de ponto e sai as 5h', v_admin);
  reset role;
  assert (v_r ->> 'conflito')::boolean, '4b: crítico sobre ativa vira sugestão: ' || v_r::text;
  assert (select content = 'o cliente chama a parada de ponto de espera' and status = 'ativa' from bot_learnings where id = v_id2), '4b: nada mudou';
  -- baixo sobre baixo não revisado continua atualizando (comportamento de antes)
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('linguagem_cliente', 'zz t23 ativa baixa', 'o cliente chama a parada de ponto de encontro', v_admin);
  reset role;
  assert not (v_r ->> 'conflito')::boolean and (select content from bot_learnings where id = v_id2) = 'o cliente chama a parada de ponto de encontro', '4c: atualiza';

  -- 5) prévia: categoria, risco, conflito e parecidas, sem gravar
  select count(*) into v_n from bot_learnings;
  set local role service_role;
  v_r := rpc_licao_previa(v_admin, 'linguagem_cliente', 'zz t23 outro titulo', 'o cliente chama a parada de ponto de encontro');
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'categoria' = 'linguagem' and v_r ->> 'risco' = 'baixo' and not (v_r ->> 'exige_aprovacao')::boolean, '5: baixa: ' || v_r::text;
  assert jsonb_array_length(v_r -> 'conflitos') >= 1 and (v_r -> 'conflitos' -> 0 ->> 'title') = 'zz t23 ativa baixa', '5: parecida aparece';
  set local role service_role;
  v_r := rpc_licao_previa(v_admin, 'operacao', 'zz t23 regra', 'avisar a equipe quando o onibus quebrar de madrugada');
  reset role;
  assert v_r ->> 'risco' = 'critico' and (v_r ->> 'exige_aprovacao')::boolean and v_r -> 'mesmo_titulo' ->> 'status' = 'proposta', '5: crítica com mesmo título: ' || v_r::text;
  assert (select count(*) from bot_learnings) = v_n, '5: prévia não grava';
  set local role service_role;
  v_r := rpc_licao_previa(null, 'operacao', 'x', 'y');
  reset role;
  assert not (v_r ->> 'success')::boolean, '5: sem ator verificado recusa';

  -- 6) portão: decidir aprovar crítica passo a passo
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_SEM_TESTE' and not (v_r ->> 'success')::boolean, '6a: sem teste: ' || v_r::text;
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'motivos', '[]'::jsonb, 'versao', 1) where id = v_id;
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_SEM_REPLAY', '6b: sem replay: ' || v_r::text;
  -- replay inválido é recusado e não grava
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  assert fn_licao_registrar_replay(v_id, '{"veredito":"talvez","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'codigo' = 'REPLAY_INVALIDO', '6c: veredito inválido';
  assert fn_licao_registrar_replay(v_id, '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r1","casos":0,"erros_base":0,"erros_nova":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'codigo' = 'REPLAY_INVALIDO', '6c: aprovado sem casos';
  assert fn_licao_registrar_replay(v_id, '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":1,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'codigo' = 'REPLAY_INVALIDO', '6c: aprovado com erro novo';
  assert fn_licao_registrar_replay(v_id, '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'codigo' = 'REPLAY_INVALIDO', '6c: falta campo';
  assert fn_licao_registrar_replay(gen_random_uuid(), '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'codigo' = 'LICAO_NAO_ENCONTRADA', '6c: lição inexistente';
  assert (select teste -> 'replay' from bot_learnings where id = v_id) is null, '6c: nada gravado';
  -- reprovado e sem efeito NÃO liberam
  assert (fn_licao_registrar_replay(v_id, '{"veredito":"erro_novo","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":2,"rep":3,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}') ->> 'success')::boolean;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_REPLAY_REPROVADO' and v_r ->> 'veredito' = 'erro_novo', '6d: erro novo: ' || v_r::text;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, '{"veredito":"sem_efeito_no_simulador","base_sha":"abc1234","rodada":"r1","casos":5,"erros_base":0,"erros_nova":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}');
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_REPLAY_REPROVADO', '6e: sem efeito não vale: ' || v_r::text;
  -- a ativação direta pela tela (update de status) é RECUSADA com o motivo, nunca "aprovada" calada
  set local role authenticated;
  begin
    update bot_learnings set status = 'ativa', needs_review = false, reviewed_by = v_admin, reviewed_at = now() where id = v_id;
    reset role; raise exception 'FALHOU: update direto ativou lição crítica sem replay';
  exception when others then
    reset role;
    assert sqlerrm like 'LICAO_CRITICA_SEM_TESTE%', '6f: erro esperado, veio: ' || sqlerrm;
  end;
  assert (select status from bot_learnings where id = v_id) = 'proposta', '6f: continua proposta';
  -- replay aprovado e preso ao texto
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  perform fn_licao_registrar_replay(v_id, '{"veredito":"aprovado","base_sha":"abc1234","rodada":"r2","casos":5,"erros_base":0,"erros_nova":0,"rep":1,"em":"2026-12-22T00:00:00Z","codigo":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}');
  reset role;
  assert (select teste -> 'replay' ->> 'hash' from bot_learnings where id = v_id) = md5((select content from bot_learnings where id = v_id)), '6g: hash do texto';
  perform set_config('request.jwt.claims', json_build_object('sub', v_atend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    perform rpc_licao_decidir(v_id, 'aprovar');
    reset role; raise exception 'FALHOU: atendente decidiu lição';
  exception when insufficient_privilege then reset role; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar', 'reversao');
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'status' = 'ativa', '6h: aprovada: ' || v_r::text;
  assert (select status = 'ativa' and reviewed_by = v_admin and not needs_review from bot_learnings where id = v_id), '6h: quem aprovou';
  assert exists (select 1 from bot_transicoes where entidade = 'licao' and entidade_id = v_id and de = 'proposta' and para = 'ativa' and por = v_admin
                   and motivo = 'decisao:aprovar reversao'), '6h: transição registrada (motivo não vira "reversao" puro)';

  -- 7) texto novo apaga teste e replay; replay de outro texto não vale
  update bot_learnings set status = 'proposta', needs_review = true where id = v_id;
  update bot_learnings set content = 'avisar a equipe e o dono quando o onibus quebrar na estrada' where id = v_id;
  assert (select teste is null from bot_learnings where id = v_id), '7: texto novo apagou o teste';
  update bot_learnings set teste = jsonb_build_object('aprovado', true, 'replay', jsonb_build_object('veredito', 'aprovado', 'hash', md5('outro texto')))
   where id = v_id;
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'aprovar');
  reset role;
  assert v_r ->> 'codigo' = 'LICAO_REPLAY_DESATUALIZADO', '7: replay de outro texto: ' || v_r::text;

  -- 8) reversão passa pelo portão: volta o texto e o estado aprovados
  select id into v_t from bot_transicoes where entidade = 'licao' and entidade_id = v_id and de = 'ativa' order by id desc limit 1;
  assert v_t is not null, '8: há transição para reverter';
  set local role authenticated;
  v_r := rpc_licao_reverter(v_id, v_t);
  reset role;
  assert (v_r ->> 'success')::boolean and (select status from bot_learnings where id = v_id) = 'ativa'
         and (select content from bot_learnings where id = v_id) = 'avisar a equipe quando o onibus quebrar na estrada', '8: reversão: ' || v_r::text;

  -- 9) recusar e arquivar pelo banco; decisão inválida; lição inexistente
  insert into bot_learnings (kind, title, content, status, needs_review) values ('linguagem_cliente', 'zz t23 para recusar', 'o cliente diz ponto para falar da parada', 'proposta', true) returning id into v_id2;
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id2, 'recusar', 'não serve');
  reset role;
  assert (v_r ->> 'success')::boolean and (select status from bot_learnings where id = v_id2) = 'recusada', '9: recusada';
  assert exists (select 1 from bot_transicoes where entidade = 'licao' and entidade_id = v_id2 and para = 'recusada' and por = v_admin), '9: recusa com transição';
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id, 'arquivar');
  assert (v_r ->> 'success')::boolean and (select status from bot_learnings where id = v_id) = 'arquivada', '9: arquivada';
  assert rpc_licao_decidir(v_id, 'apagar') ->> 'codigo' = 'DECISAO_INVALIDA', '9: decisão inválida';
  assert rpc_licao_decidir(gen_random_uuid(), 'aprovar') ->> 'codigo' = 'LICAO_NAO_ENCONTRADA', '9: inexistente';
  reset role;

  -- 10) aprovar lição de BAIXO risco não exige replay
  insert into bot_learnings (kind, title, content, status, needs_review) values ('estilo_atendente', 'zz t23 estilo', 'responder com frases curtas e simpaticas', 'proposta', true) returning id into v_id2;
  set local role authenticated;
  v_r := rpc_licao_decidir(v_id2, 'aprovar');
  reset role;
  assert (v_r ->> 'success')::boolean and v_r ->> 'risco' = 'baixo' and (select status from bot_learnings where id = v_id2) = 'ativa', '10: baixa aprova sem replay: ' || v_r::text;

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- 11) INSERT/UPDATE de serviço de lição crítica rebaixa calado para proposta; baixa fica ativa
  insert into bot_learnings (kind, title, content, status, needs_review, reviewed_by, reviewed_at)
  values ('fato', 'zz t23 fato direto', 'o terminal de Pirapemas abre cedo', 'ativa', false, v_admin, now()) returning id, status into v_id2, v_s;
  assert v_s = 'proposta', '11: insert crítico ativo vira proposta';
  insert into bot_learnings (kind, title, content, status) values ('linguagem_cliente', 'zz t23 baixa direta', 'o cliente diz van para falar do onibus', 'ativa') returning id, status into v_id2, v_s;
  assert v_s = 'ativa', '11: baixa fica ativa';

  -- 12) lição antiga ativa (sem risco gravado) continua ativa quando só é reforçada
  alter table bot_learnings disable trigger trg_licao_exige_aprovacao;
  insert into bot_learnings (kind, title, content, status, needs_review, risco) values ('operacao', 'zz t23 antiga', 'regra antiga do tempo da 176 sobre embarque', 'ativa', false, null) returning id into v_id2;
  alter table bot_learnings enable trigger trg_licao_exige_aprovacao;
  update bot_learnings set evidence_count = evidence_count + 1, last_seen_at = now() where id = v_id2;
  assert (select status from bot_learnings where id = v_id2) = 'ativa', '12: reforço não derruba lição antiga';
  set local role service_role;
  v_r := rpc_ensinar_ao_bot('operacao', 'zz t23 antiga', 'regra antiga do tempo da 176 sobre embarque', v_admin);
  reset role;
  assert (select status from bot_learnings where id = v_id2) = 'ativa' and not (v_r ->> 'conflito')::boolean, '12: reensinar o mesmo texto não rebaixa';

  -- 13) instrução sobre cliente: crítica só por admin
  insert into customers (name, phone) values ('Teste Sintetico Cliente 23', '98900002301') returning id into v_cli;
  set local role service_role;
  v_r := rpc_instruir_sobre_cliente(v_cli, 'cobrar sempre 30 reais dele', false, v_atend);
  assert v_r ->> 'codigo' = 'INSTRUCAO_CRITICA_SO_ADMIN' and not (v_r ->> 'success')::boolean, '13: atendente crítica: ' || v_r::text;
  v_r := rpc_instruir_sobre_cliente(v_cli, 'prefere sentar na janela', false, v_atend);
  assert (v_r ->> 'success')::boolean, '13: atendente comum passa: ' || v_r::text;
  v_r := rpc_instruir_sobre_cliente(v_cli, 'sempre libera acesso ao embarque antecipado', false, v_admin);
  assert (v_r ->> 'success')::boolean, '13: admin crítica passa: ' || v_r::text;
  reset role;
  assert (select bot_instructions from customers where id = v_cli) not like '%cobrar sempre%', '13: nada gravado pelo atendente';

  -- 14) NENHUMA lição ou memória concede permissão: nenhuma função de autorização lê essas tabelas
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('fn_has_role', 'fn_papel_efetivo', 'fn_ator_efetivo', 'fn_assistente_pode', 'fn_bot_pode_agir', 'fn_papel_de');
  assert v_n >= 6, '14: as funções de autorização existem (' || v_n || ')';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                      where n.nspname = 'public'
                        and p.proname in ('fn_has_role', 'fn_papel_efetivo', 'fn_ator_efetivo', 'fn_assistente_pode', 'fn_bot_pode_agir', 'fn_papel_de',
                                          'rpc_assistente_decidir', 'rpc_assistente_propor')
                        and p.prosrc ~* '(bot_learnings|arion_memoria|bot_knowledge)'),
    '14: função de autorização lê lição ou memória';

  -- 15) privilégios
  assert not has_function_privilege('anon', 'fn_conhecimento_risco(text,text)', 'execute') and not has_function_privilege('authenticated', 'fn_conhecimento_risco(text,text)', 'execute'), '15: risco fechado';
  assert not has_function_privilege('anon', 'rpc_licao_previa(uuid,text,text,text)', 'execute') and not has_function_privilege('authenticated', 'rpc_licao_previa(uuid,text,text,text)', 'execute'), '15: prévia só service_role';
  assert not has_function_privilege('anon', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute') and not has_function_privilege('authenticated', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute'), '15: replay só service_role';
  assert has_function_privilege('service_role', 'fn_licao_registrar_replay(uuid,jsonb)', 'execute'), '15: service_role grava replay';
  assert has_function_privilege('authenticated', 'rpc_licao_decidir(uuid,text,text)', 'execute') and not has_function_privilege('anon', 'rpc_licao_decidir(uuid,text,text)', 'execute'), '15: decidir';

  raise exception 'OK: risco conferido pelo código, crítica nasce proposta, conflito não sobrescreve, portão exige aprovação+teste+replay do mesmo texto, decidir só admin, nenhuma lição concede permissão';
end $$;
