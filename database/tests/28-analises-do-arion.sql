-- Teste 28: análises do Arion por tema (migração 209, #841 Fase 5, passo 5.1). Dados sintéticos; o raise final desfaz tudo.
-- Cobre: papéis e identidade, janela e tema inválidos, banco vazio (nunca zero), amostra pequena e normal, motores separados,
-- limite de 20 itens, privacidade (sem telefone) e que só service_role executa.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_atend uuid; v_fin uuid; v_bot uuid;
  v_temas text[] := array['desempenho', 'transferencias', 'sem_resposta', 'erros_repetidos', 'reservas_pendentes', 'alteracoes',
                          'cancelamentos', 'operacoes_falhas', 'sem_confirmacao', 'inconsistencias', 'operacoes_pendentes'];
  v_t text; v_r jsonb; v_n int; v_conv uuid; v_cli uuid; v_res uuid; v_op_a uuid; v_op_s uuid; v_msg text;
begin
  assert v_admin is not null, '0: precisa de um admin ativo';
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-28a@example.invalid') returning id into v_atend;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-28b@example.invalid') returning id into v_fin;
  insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 28a', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_fin, 'Teste Sintetico Financeiro 28b', 'financeiro') on conflict (id) do update set role = 'financeiro';
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then   -- o banco local não traz o usuário do bot (a 06 o cria só se existir o e-mail dele)
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-28bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;

  -- 1) só service_role executa; authenticated e anon não
  assert has_function_privilege('service_role', 'rpc_arion_analise(text,int,uuid)', 'execute'), '1a: service_role executa';
  assert not has_function_privilege('authenticated', 'rpc_arion_analise(text,int,uuid)', 'execute'), '1b: authenticated não executa';
  assert not has_function_privilege('anon', 'rpc_arion_analise(text,int,uuid)', 'execute'), '1c: anon não executa';
  assert not has_function_privilege('authenticated', 'fn_arion_barrar(uuid)', 'execute'), '1d: o ajudante de papel não é público';
  assert not has_function_privilege('authenticated', 'fn_arion_limpar(text,int)', 'execute'), '1e: o limpador não é público';

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;

  -- 2) identidade e papel: só o admin verificado; atendente, financeiro, ator nulo e desconhecido são barrados em todos os temas
  foreach v_t in array v_temas loop
    v_r := rpc_arion_analise(v_t, 7, v_admin);
    assert (v_r ->> 'success')::boolean and v_r ->> 'tema' = v_t, '2a: admin em ' || v_t || ': ' || v_r::text;
    v_r := rpc_arion_analise(v_t, 7, v_atend);
    assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'SEM_PERMISSAO' and v_r ->> 'message' is not null, '2b: atendente em ' || v_t;
    v_r := rpc_arion_analise(v_t, 7, v_fin);
    assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'SEM_PERMISSAO', '2c: financeiro em ' || v_t;
    v_r := rpc_arion_analise(v_t, 7, null);
    assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'SEM_IDENTIDADE', '2d: sem ator em ' || v_t;
    v_r := rpc_arion_analise(v_t, 7, gen_random_uuid());
    assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'SEM_IDENTIDADE', '2e: ator desconhecido em ' || v_t;
  end loop;

  -- 3) tema e janela inválidos recusam (nada de ajustar calado)
  v_r := rpc_arion_analise('qualquer_coisa', 7, v_admin);
  assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'TEMA_INVALIDO', '3a: tema';
  v_r := rpc_arion_analise(null, 7, v_admin);
  assert v_r ->> 'codigo' = 'TEMA_INVALIDO', '3b: tema nulo';
  v_r := rpc_arion_analise('desempenho', 0, v_admin);
  assert v_r ->> 'codigo' = 'JANELA_INVALIDA', '3c: 0 dias';
  v_r := rpc_arion_analise('desempenho', 91, v_admin);
  assert v_r ->> 'codigo' = 'JANELA_INVALIDA', '3d: 91 dias';
  v_r := rpc_arion_analise('desempenho', null, v_admin);
  assert v_r ->> 'codigo' = 'JANELA_INVALIDA', '3e: dias nulo';
  v_r := rpc_arion_analise('desempenho', 90, v_admin);
  assert (v_r ->> 'success')::boolean and (v_r ->> 'dias')::int = 90, '3f: 90 dias vale';
  v_r := rpc_arion_analise('desempenho', 1, v_admin);
  assert (v_r ->> 'success')::boolean and (v_r ->> 'ate')::timestamptz - (v_r ->> 'desde')::timestamptz = interval '1 day', '3g: 1 dia vale e a janela é de 1 dia';

  -- 4) banco vazio: nenhuma medida vira zero; toda medida é null com amostra 0; nenhum item
  foreach v_t in array v_temas loop
    v_r := rpc_arion_analise(v_t, 7, v_admin);
    v_n := (select count(*) from jsonb_path_query(v_r -> 'contagens', 'strict $.**.valor'));
    assert v_n > 0, '4a: ' || v_t || ' tem medidas';
    assert (select count(*) from jsonb_path_query(v_r -> 'contagens', 'strict $.**.valor') x where x <> 'null'::jsonb) = 0, '4b: ' || v_t || ' vazio não tem número: ' || (v_r -> 'contagens')::text;
    assert (select count(*) from jsonb_path_query(v_r -> 'contagens', 'strict $.**.amostra') x where x <> '0'::jsonb) = 0, '4c: ' || v_t || ' vazio tem amostra 0';
    assert v_r -> 'itens' = '[]'::jsonb, '4d: ' || v_t || ' sem itens: ' || (v_r -> 'itens')::text;
    assert (v_r ->> 'limite_itens')::int = 20, '4e: limite explícito';
  end loop;

  -- 5) dados sintéticos (como superusuário); depois volta a service_role
  reset role;
  insert into whatsapp_conversations (phone) values ('5598912345678') returning id into v_conv;
  -- janela atual (7 dias): 4 recebidas, 3 concluídas em 2 s e 1 falha; janela anterior: 2 concluídas
  insert into whatsapp_messages (conversation_id, direction, created_at, processamento, processado_em)
  select v_conv, 'inbound', now() - interval '1 day' - make_interval(secs => g), case when g = 4 then 'falhou' else 'concluida' end,
         case when g = 4 then null else now() - interval '1 day' - make_interval(secs => g) + interval '2 seconds' end
    from generate_series(1, 4) g;
  insert into whatsapp_messages (conversation_id, direction, created_at, processamento, processado_em)
  select v_conv, 'inbound', now() - interval '10 days' - make_interval(secs => g), 'concluida',
         now() - interval '10 days' - make_interval(secs => g) + interval '4 seconds'
    from generate_series(1, 2) g;
  insert into whatsapp_messages (conversation_id, direction, created_at) values (v_conv, 'outbound', now() - interval '1 day');
  -- operações: Arion 3 (1 concluída, 2 falhas com o mesmo erro), Assistente 2 (1 concluída, 1 falha)
  insert into bot_operacoes (chave, acao, estado, erro, motor, criado_em, atualizado_em) values
    ('t28-a1', 'criar', 'concluida', null, 'arion', now() - interval '2 days', now() - interval '2 days'),
    ('t28-a2', 'alterar', 'falhou', 'VAGAS_ESGOTADAS', 'arion', now() - interval '2 days', now() - interval '2 days'),
    ('t28-a3', 'alterar', 'falhou', 'VAGAS_ESGOTADAS', 'arion', now() - interval '3 days', now() - interval '3 days'),
    ('t28-s1', 'criar', 'concluida', null, 'assistente', now() - interval '2 days', now() - interval '2 days'),
    ('t28-s2', 'cancelar', 'falhou', 'RESERVA_MUDOU', 'assistente', now() - interval '2 days', now() - interval '2 days');
  v_op_a := (select id from bot_operacoes where chave = 't28-a1');
  v_op_s := (select id from bot_operacoes where chave = 't28-s1');
  -- transferências para humano (auditoria da conversa)
  insert into audit_logs (entity_table, entity_id, action, after_data, performed_at)
  select 'whatsapp_conversations', v_conv, 'update', '{"attendance_mode":"humano"}'::jsonb, now() - interval '1 day' from generate_series(1, 2);
  -- perguntas sem resposta: a mesma 3 vezes (maiúsculas e número de telefone diferentes), outra 1 vez
  insert into bot_unanswered (conversation_id, question, reason, created_at) values
    (v_conv, 'Voces aceitam cartao? meu zap 98 91234-5678', 'fora do escopo', now() - interval '1 day'),
    (v_conv, 'VOCES ACEITAM CARTAO? meu zap 98 98888-0000', 'fora do escopo', now() - interval '2 days'),
    (v_conv, 'voces aceitam cartao? meu zap 98 90000-1111', null, now() - interval '3 days'),
    (v_conv, 'Tem ônibus no feriado? fulano@example.invalid', 'sem dado', now() - interval '1 day');
  update bot_unanswered set resolved_at = now() where question like 'Tem ônibus%';
  -- correções repetidas e tarefas
  insert into bot_correcoes (o_que_errou, o_certo, area, created_by, created_at) values
    ('errou o bairro um', 'bairro certo', 'leitura_agendado', v_admin, now() - interval '1 day'),
    ('errou o bairro dois', 'bairro certo', 'leitura_agendado', v_admin, now() - interval '2 days'),
    ('errou a resposta', 'resposta certa', 'resposta_ao_cliente', v_admin, now() - interval '2 days');
  insert into bot_tarefas (tipo, chave, estado, tentativas, gravidade) values
    ('comunicacao', 't28-c1', 'pendente', 1, 'alta'),
    ('comunicacao', 't28-c2', 'concluida', 1, null),
    ('comunicacao', 't28-c3', 'falhou', 3, 'alta'),
    ('mensagem_parada', 't28-h1', 'aguardando_humano', 3, 'media');
  -- reservas: uma pendente de passageira com telefone, auditoria de alteração/cancelamento por ator
  insert into customers (name, phone, created_by) values ('Maria Sobrenome28', '5598912345678', v_admin) returning id into v_cli;
  insert into reservations (customer_id, type, status, quantity, created_by, pending_reason)
    values (v_cli, 'passagem', 'pendente', 1, v_admin, 'sem ponto, ligar 98 97777-1111') returning id into v_res;
  update reservations set created_at = now() - interval '2 days' where id = v_res;
  delete from audit_logs where entity_table = 'reservations' and entity_id = v_res;   -- só o que o teste insere abaixo conta
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by, operacao_id, performed_at) values
    ('reservations', v_res, 'update', '{"quantity":1}', '{"quantity":2}', v_bot, null, now() - interval '1 day'),
    ('reservations', v_res, 'update', '{"quantity":2,"street":"a"}', '{"quantity":3,"street":"b"}', v_admin, null, now() - interval '1 day'),
    ('reservations', v_res, 'update', '{"quantity":3}', '{"quantity":4}', v_admin, v_op_s, now() - interval '1 day'),
    ('reservations', v_res, 'status_change', '{"status":"confirmada"}', '{"status":"cancelada"}', v_admin, null, now() - interval '1 day'),
    ('reservations', v_res, 'status_change', '{"status":"confirmada"}', '{"status":"cancelada"}', v_bot, v_op_a, now() - interval '1 day'),
    ('reservations', v_res, 'status_change', '{"status":"pendente"}', '{"status":"confirmada"}', v_admin, null, now() - interval '20 days');
  set local role service_role;

  -- 6) desempenho: Arion apenas (as 2 operações do Assistente não entram), com a janela anterior e a variação
  v_r := rpc_arion_analise('desempenho', 7, v_admin) -> 'contagens';
  assert v_r ->> 'motor' = 'arion', '6a: motor';
  assert (v_r #>> '{mensagens_recebidas,atual,valor}')::int = 4 and (v_r #>> '{mensagens_recebidas,anterior,valor}')::int = 2, '6b: mensagens ' || v_r::text;
  assert (v_r #>> '{mensagens_recebidas,variacao_pct,valor}')::numeric = 100.0, '6c: variação +100%';
  assert (v_r #>> '{taxa_mensagens_concluidas_pct,atual,valor}')::numeric = 75.0 and (v_r #>> '{taxa_mensagens_concluidas_pct,atual,amostra}')::int = 4, '6d: 3 de 4';
  assert (v_r #>> '{taxa_mensagens_concluidas_pct,anterior,valor}')::numeric = 100.0, '6e: anterior 2 de 2';
  assert (v_r #>> '{tempo_de_processamento_p50_s,atual,valor}')::numeric = 2.0 and (v_r #>> '{tempo_de_processamento_p50_s,anterior,valor}')::numeric = 4.0, '6f: p50';
  assert (v_r #>> '{operacoes,atual,valor}')::int = 3, '6g: só as 3 operações do Arion (o Assistente fica de fora)';
  assert (v_r #>> '{taxa_sucesso_operacoes_pct,atual,valor}')::numeric = 33.3, '6h: 1 de 3 concluída';
  assert (v_r #>> '{operacoes,anterior,valor}') is null, '6i: sem operação na janela anterior = sem dados, não zero';
  assert (v_r #>> '{transferencias_para_humano,atual,valor}')::int = 2 and (v_r #>> '{transferencias_para_humano,anterior,valor}') is null, '6j: transferências';

  -- 7) transferências, sem resposta (agrupa a mesma pergunta, repetida, limpa o telefone e o e-mail)
  v_r := rpc_arion_analise('transferencias', 7, v_admin);
  assert (v_r #>> '{contagens,transferencias_para_humano,valor}')::int = 2, '7a: duas transferências';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'fonte' = 'transferencia' and i ->> 'motivo' = 'sem motivo registrado' and (i ->> 'n')::int = 2), '7b: sem motivo registrado';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'fonte' = 'tarefa_aguardando_humano' and i ->> 'motivo' = 'mensagem_parada'), '7c: tarefa aguardando humano';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'fonte' = 'pergunta_sem_resposta' and i ->> 'motivo' = 'fora do escopo' and (i ->> 'n')::int = 2), '7d: motivo da pergunta';
  v_r := rpc_arion_analise('sem_resposta', 7, v_admin);
  assert (v_r #>> '{contagens,perguntas_sem_resposta,valor}')::int = 4 and (v_r #>> '{contagens,abertas,valor}')::int = 3 and (v_r #>> '{contagens,resolvidas,valor}')::int = 1, '7e: contagens';
  assert (v_r #>> '{contagens,perguntas_repetidas_3_ou_mais,valor}')::int = 1, '7f: uma pergunta repetida 3 vezes';
  assert (v_r #>> '{itens,0,n}')::int = 3 and (v_r #>> '{itens,0,pergunta}') like 'voces aceitam cartao?%', '7g: agrupa maiúsculas e minúsculas';
  assert v_r::text !~ '91234|98888|fulano', '7h: telefone e e-mail fora do texto: ' || v_r::text;

  -- 8) erros repetidos e operações com falha: motor separado
  v_r := rpc_arion_analise('erros_repetidos', 7, v_admin);
  assert (v_r #>> '{contagens,arion,operacoes_com_erro,valor}')::int = 2 and (v_r #>> '{contagens,arion,operacoes_com_erro,amostra}')::int = 3, '8a: Arion 2 de 3';
  assert (v_r #>> '{contagens,assistente,operacoes_com_erro,valor}')::int = 1 and (v_r #>> '{contagens,assistente,operacoes_com_erro,amostra}')::int = 2, '8b: Assistente 1 de 2';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'origem' = 'operacao' and i ->> 'motor' = 'arion' and (i ->> 'n')::int = 2 and i ->> 'detalhe' like '%VAGAS_ESGOTADAS%'), '8c: erro repetido do Arion';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'origem' = 'correcao' and i ->> 'detalhe' like 'leitura_agendado%' and (i ->> 'n')::int = 2), '8d: correção repetida';
  assert not exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where (i ->> 'n')::int < 2), '8e: só repetidos';
  assert not exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'motor' = 'assistente'), '8f: erro único do Assistente não é repetido';
  v_r := rpc_arion_analise('operacoes_falhas', 7, v_admin);
  assert (v_r #>> '{contagens,arion,falhou,valor}')::int = 2 and (v_r #>> '{contagens,assistente,falhou,valor}')::int = 1, '8g: falhas por motor';
  assert (v_r #>> '{contagens,arion,interrompida,valor}')::int = 0 and (v_r #>> '{contagens,arion,interrompida,amostra}')::int = 3, '8h: zero real com amostra (0 de 3), não "sem dados"';
  assert jsonb_array_length(v_r -> 'itens') = 3, '8i: três falhas';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'motor' = 'assistente' and i ->> 'codigo' = 'RESERVA_MUDOU'), '8j: código do erro do Assistente';

  -- 9) alterações e cancelamentos por quem fez
  v_r := rpc_arion_analise('alteracoes', 7, v_admin) -> 'contagens';
  assert (v_r #>> '{total,valor}')::int = 3 and (v_r #>> '{por_quem,arion,valor}')::int = 1 and (v_r #>> '{por_quem,equipe,valor}')::int = 1
         and (v_r #>> '{por_quem,assistente,valor}')::int = 1 and (v_r #>> '{por_quem,nao_identificado,valor}')::int = 0, '9a: ' || v_r::text;
  v_r := rpc_arion_analise('alteracoes', 7, v_admin);
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'quem' = 'equipe' and i -> 'detalhe' = '["quantity", "street"]'::jsonb), '9b: campos que mudaram, sem valores';
  assert v_r::text !~ '"b"', '9c: valores não saem';
  v_r := rpc_arion_analise('cancelamentos', 7, v_admin);
  assert (v_r #>> '{contagens,total,valor}')::int = 2 and (v_r #>> '{contagens,por_quem,arion,valor}')::int = 1 and (v_r #>> '{contagens,por_quem,equipe,valor}')::int = 1, '9d: cancelamentos por quem';
  assert not exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where (i ->> 'detalhe')::numeric <> 24.0), '9e: 24 horas entre criar (há 2 dias) e cancelar (há 1 dia)';
  v_r := rpc_arion_analise('alteracoes', 30, v_admin);
  assert (v_r #>> '{contagens,total,valor}')::int = 4, '9f: a janela de 30 dias pega a alteração de 20 dias';

  -- 10) sem confirmação (comunicação), pendentes, inconsistências
  v_r := rpc_arion_analise('sem_confirmacao', 7, v_admin);
  assert (v_r #>> '{contagens,confirmacoes_nao_entregues,valor}')::int = 2 and (v_r #>> '{contagens,confirmacoes_nao_entregues,amostra}')::int = 3, '10a: 2 de 3';
  assert jsonb_array_length(v_r -> 'itens') = 2, '10b: itens';
  v_r := rpc_arion_analise('reservas_pendentes', 7, v_admin);
  assert (v_r #>> '{contagens,reservas_pendentes_agora,valor}')::int = 1, '10c: uma pendente';
  assert (v_r #>> '{itens,0,passageiro}') = 'Maria', '10d: só o primeiro nome';
  assert v_r::text !~ 'Sobrenome28|5598912345678|97777', '10e: sem sobrenome nem telefone: ' || v_r::text;
  assert v_r ->> 'nota' is not null and v_r::text !~* '"(phone|telefone)"', '10f: nenhuma chave de telefone';
  v_r := rpc_arion_analise('inconsistencias', 7, v_admin);
  assert (v_r #>> '{contagens,arion,operacoes_divergentes,valor}')::int = 0 and (v_r #>> '{contagens,arion,operacoes_divergentes,amostra}')::int = 3, '10g: 0 divergentes de 3';
  assert (v_r #>> '{contagens,auditoria_de_reservas,erro,valor}') is null, '10h: sem auditoria = sem dados';
  v_r := rpc_arion_analise('operacoes_pendentes', 7, v_admin);
  assert (v_r #>> '{contagens,tarefas_aguardando_humano,valor}')::int = 1 and (v_r #>> '{contagens,tarefas_que_falharam,valor}')::int = 1, '10i: tarefas';
  assert exists (select 1 from jsonb_array_elements(v_r -> 'itens') i where i ->> 'tipo' = 'tarefa' and i ->> 'proximo_passo' = 'equipe_decide'), '10j: próximo passo em código fechado';

  -- 11) limite de 20 itens (25 perguntas diferentes) e privacidade em todos os temas
  reset role;
  insert into bot_unanswered (conversation_id, question, created_at)
  select v_conv, 'pergunta distinta numero ' || g, now() - interval '1 hour' from generate_series(1, 25) g;
  set local role service_role;
  v_r := rpc_arion_analise('sem_resposta', 7, v_admin);
  assert jsonb_array_length(v_r -> 'itens') = 20, '11a: no máximo 20 itens';
  foreach v_t in array v_temas loop
    v_msg := rpc_arion_analise(v_t, 30, v_admin)::text;
    assert v_msg !~ '5598912345678|91234|98888|97777|Sobrenome28|fulano', '11b: ' || v_t || ' vazou dado pessoal';
    assert v_msg !~* '"(phone|telefone|celular)"', '11c: ' || v_t || ' tem chave de telefone';
  end loop;

  reset role;
  raise exception 'OK: análises do Arion: papéis, janela e tema inválidos, vazio sem zero, amostra pequena e normal, motores separados, 20 itens, sem telefone';
end $$;
