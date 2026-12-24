-- Teste 29: métricas do Arion por motor (migração 210, #841 Fase 5, passo 5.2). Dados sintéticos; o raise final desfaz tudo.
-- Cobre: papéis e janela, banco vazio (tudo null/"não medido", nunca zero), amostra pequena e normal, motores separados
-- (o custo do Assistente nunca soma no do Arion), média por operação ignora operacao_id nulo, "não medido" com motivo e privacidade.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_atend uuid; v_fin uuid; v_bot uuid;
  v_r jsonb; v_conv uuid; v_cli uuid; v_res uuid; v_op_a uuid; v_op_s uuid; v_cor uuid := gen_random_uuid(); v_msg text;
begin
  assert v_admin is not null, '0: precisa de um admin ativo';
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-29a@example.invalid') returning id into v_atend;
  insert into auth.users (id, email) values (gen_random_uuid(), 'teste-29b@example.invalid') returning id into v_fin;
  insert into users (id, name, role) values (v_atend, 'Teste Sintetico Atendente 29a', 'atendente') on conflict (id) do update set role = 'atendente';
  insert into users (id, name, role) values (v_fin, 'Teste Sintetico Financeiro 29b', 'financeiro') on conflict (id) do update set role = 'financeiro';
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-29bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;

  -- 1) privilégios e papéis
  assert has_function_privilege('service_role', 'rpc_arion_metricas(int,uuid)', 'execute'), '1a: service_role executa';
  assert not has_function_privilege('authenticated', 'rpc_arion_metricas(int,uuid)', 'execute'), '1b: authenticated não executa';
  assert not has_function_privilege('anon', 'rpc_arion_metricas(int,uuid)', 'execute'), '1c: anon não executa';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  v_r := rpc_arion_metricas(7, v_atend);
  assert not (v_r ->> 'success')::boolean and v_r ->> 'codigo' = 'SEM_PERMISSAO', '1d: atendente';
  v_r := rpc_arion_metricas(7, v_fin);
  assert v_r ->> 'codigo' = 'SEM_PERMISSAO', '1e: financeiro';
  v_r := rpc_arion_metricas(7, null);
  assert v_r ->> 'codigo' = 'SEM_IDENTIDADE', '1f: sem ator';
  v_r := rpc_arion_metricas(7, gen_random_uuid());
  assert v_r ->> 'codigo' = 'SEM_IDENTIDADE', '1g: ator desconhecido';
  assert rpc_arion_metricas(0, v_admin) ->> 'codigo' = 'JANELA_INVALIDA' and rpc_arion_metricas(91, v_admin) ->> 'codigo' = 'JANELA_INVALIDA'
         and rpc_arion_metricas(null, v_admin) ->> 'codigo' = 'JANELA_INVALIDA', '1h: janela';
  assert (rpc_arion_metricas(90, v_admin) ->> 'success')::boolean and (rpc_arion_metricas(1, v_admin) ->> 'success')::boolean, '1i: 1 e 90 valem';

  -- 2) banco vazio: nenhum número; o que não é medido diz o motivo (as duas listas); contagens de itens vazias
  v_r := rpc_arion_metricas(7, v_admin);
  assert (v_r ->> 'success')::boolean and v_r -> 'arion' ->> 'motor' = 'arion' and v_r -> 'assistente' ->> 'motor' = 'assistente', '2a: dois motores';
  assert (select count(*) from jsonb_path_query(v_r, 'strict $.**.valor')) >= 40, '2b: há medidas dos dois motores';
  assert (select count(*) from jsonb_path_query(v_r, 'strict $.**.valor') x where x <> 'null'::jsonb) = 0, '2c: vazio não tem número (nunca zero)';
  assert (select count(*) from jsonb_path_query(v_r, 'strict $.**.amostra') x where x <> '0'::jsonb) = 0, '2d: vazio, amostra 0';
  assert v_r #> '{arion,uso_de_ferramentas_itens}' = '[]'::jsonb, '2e: sem ferramentas';
  assert jsonb_array_length(v_r -> 'nao_medido') = 6 and not exists (select 1 from jsonb_array_elements(v_r -> 'nao_medido') i where coalesce(i ->> 'motivo', '') = ''), '2f: seis "não medido", todos com motivo';
  assert v_r #>> '{assistente,transferencias_para_humano,motivo}' is not null and v_r #>> '{arion,latencia_por_ferramenta,motivo}' is not null
         and v_r #>> '{assistente,uso_de_ferramentas,motivo}' is not null and v_r #>> '{assistente,recuperacao_de_falhas_pct,motivo}' is not null
         and v_r #>> '{assistente,tempo_de_processamento_s,motivo}' is not null, '2g: motivos no lugar da medida';
  assert (v_r #>> '{arion,custo_por_origem_usd,revisor_das_reservas,valor}') is null, '2h: custo de revisor vazio é sem dados';

  -- 3) dados sintéticos (superusuário)
  reset role;
  insert into whatsapp_conversations (phone) values ('5598912345678') returning id into v_conv;
  insert into whatsapp_messages (conversation_id, direction, created_at, processamento, processado_em)
  select v_conv, 'inbound', now() - interval '1 day' - make_interval(secs => g), case when g = 4 then 'falhou' else 'concluida' end,
         case when g = 4 then null else now() - interval '1 day' - make_interval(secs => g) + make_interval(secs => g) end
    from generate_series(1, 4) g;   -- tempos de processamento: 1 s, 2 s, 3 s (a 4ª falhou)
  insert into audit_logs (entity_table, entity_id, action, after_data, performed_at)
  select 'whatsapp_conversations', v_conv, 'update', '{"attendance_mode":"humano"}'::jsonb, now() - interval '1 day' from generate_series(1, 2);
  insert into bot_operacoes (chave, acao, estado, motor, criado_em, atualizado_em) values
    ('t29-a1', 'criar', 'concluida', 'arion', now() - interval '2 days', now() - interval '2 days'),
    ('t29-a2', 'alterar', 'falhou', 'arion', now() - interval '2 days', now() - interval '2 days'),
    ('t29-a3', 'alterar', 'falhou', 'arion', now() - interval '3 days', now() - interval '3 days'),
    ('t29-s1', 'criar', 'concluida', 'assistente', now() - interval '2 days', now() - interval '2 days'),
    ('t29-s2', 'cancelar', 'falhou', 'assistente', now() - interval '2 days', now() - interval '2 days');
  v_op_a := (select id from bot_operacoes where chave = 't29-a1');
  v_op_s := (select id from bot_operacoes where chave = 't29-s1');
  insert into bot_tarefas (tipo, chave, estado) values ('reconciliar_operacao', 't29-r1', 'concluida'), ('reconciliar_operacao', 't29-r2', 'falhou');
  -- custo do Arion: 3 chamadas (2 da mesma operação) + revisor; tokens só em 2 delas (a antiga não tem)
  insert into ia_custos (origem, modelo, custo_usd, tokens_entrada, tokens_saida, tokens_cache_leitura, tokens_cache_escrita, operacao_id, latencia_ms, ferramentas, criado_em) values
    ('atendente', 'm', 0.10, 1000, 200, 50, 10, v_op_a, 1000, array['reservar', 'consultar'], now() - interval '1 day'),
    ('atendente', 'm', 0.30, 3000, 400, 0, 0, v_op_a, 3000, array['reservar'], now() - interval '1 day'),
    ('agendado', 'm', 0.20, null, null, null, null, null, null, null, now() - interval '1 day');
  insert into customers (name, phone, created_by) values ('Cliente Sintetico29', '5598912345678', v_admin) returning id into v_cli;
  insert into revisoes_reservas (customer_id, assinatura, resultado, custo, revisado_em) values (v_cli, 't29', 'ok', 0.05, now() - interval '1 day');
  -- Assistente: uso (duas chamadas na mesma conversa + uma sem correlação), propostas e conversas
  insert into assistente_uso (user_id, modelo, entrada, saida, cache_leitura, cache_escrita, custo_usd, correlation_id, created_at) values
    (v_admin, 'm', 100, 20, 5, 1, 1.00, v_cor, now() - interval '1 day'),
    (v_admin, 'm', 200, 40, 0, 0, 0.50, v_cor, now() - interval '1 day'),
    (v_admin, 'm', 300, 60, 0, 0, 0.25, null, now() - interval '1 day');
  insert into assistente_propostas (user_id, origem, tipo, args, resumo, estado, correlation_id, expira_em) values
    (v_admin, 'web', 'criar', '{}', 'r1', 'recusada', gen_random_uuid(), now() + interval '1 hour'),
    (v_admin, 'web', 'criar', '{}', 'r2', 'expirada', gen_random_uuid(), now() + interval '1 hour'),
    (v_admin, 'web', 'criar', '{}', 'r3', 'aguardando', gen_random_uuid(), now() + interval '1 hour');
  insert into assistente_conversas (user_id, origem, correlation_id, papel, texto, criado_em) values
    (v_admin, 'web', v_cor, 'usuario', 'p1', now() - interval '1 day'), (v_admin, 'web', v_cor, 'arion', 'r1', now() - interval '1 day'),
    (v_admin, 'web', v_cor, 'usuario', 'p2', now() - interval '1 day'), (v_admin, 'web', v_cor, 'usuario', 'p3', now() - interval '20 days');
  -- reservas pelo motor: bot cria (sem operação) e cancela (com operação do Arion); o Assistente cancela e altera com a operação dele
  insert into reservations (customer_id, type, status, quantity, created_by) values (v_cli, 'passagem', 'confirmada', 1, v_admin) returning id into v_res;
  delete from audit_logs where entity_table = 'reservations' and entity_id = v_res;
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by, operacao_id, performed_at) values
    ('reservations', v_res, 'create', null, '{"status":"confirmada"}', v_bot, null, now() - interval '1 day'),
    ('reservations', v_res, 'create', null, '{"status":"confirmada"}', v_bot, v_op_a, now() - interval '1 day'),
    ('reservations', v_res, 'status_change', '{"status":"confirmada"}', '{"status":"cancelada"}', v_bot, v_op_a, now() - interval '1 day'),
    ('reservations', v_res, 'update', '{"quantity":1}', '{"quantity":2}', v_admin, v_op_s, now() - interval '1 day'),
    ('reservations', v_res, 'status_change', '{"status":"confirmada"}', '{"status":"cancelada"}', v_admin, v_op_s, now() - interval '1 day'),
    ('reservations', v_res, 'update', '{"quantity":1}', '{"quantity":2}', v_admin, null, now() - interval '1 day');   -- da equipe: de nenhum dos dois
  set local role service_role;

  -- 4) Arion
  v_r := rpc_arion_metricas(7, v_admin) -> 'arion';
  assert (v_r #>> '{mensagens_recebidas,valor}')::int = 4, '4a: mensagens ' || v_r::text;
  assert (v_r #>> '{operacoes,iniciadas,valor}')::int = 3 and (v_r #>> '{operacoes,concluidas,valor}')::int = 1 and (v_r #>> '{operacoes,falhas,valor}')::int = 2
         and (v_r #>> '{operacoes,falhas,amostra}')::int = 3, '4b: 3 operações do Arion (as do Assistente não entram)';
  assert (v_r #>> '{operacoes,interrompidas,valor}')::int = 0 and (v_r #>> '{operacoes,interrompidas,amostra}')::int = 3, '4c: zero real com amostra (0 de 3)';
  assert (v_r #>> '{taxa_de_sucesso_pct,valor}')::numeric = 33.3 and (v_r #>> '{taxa_de_sucesso_pct,amostra}')::int = 3, '4d: concluídas ÷ encerradas';
  assert (v_r #>> '{transferencias_para_humano,valor}')::int = 2, '4e: transferências';
  assert (v_r #>> '{tempo_de_processamento_s,p50,valor}')::numeric = 2.0 and (v_r #>> '{tempo_de_processamento_s,p90,valor}')::numeric = 2.8
         and (v_r #>> '{tempo_de_processamento_s,p50,amostra}')::int = 3, '4f: p50 e p90 do tempo (3 concluídas)';
  assert (v_r #>> '{latencia_por_ferramenta,valor}') is null and (v_r #>> '{latencia_por_ferramenta,motivo}') like '%por chamada%', '4g: latência por ferramenta não medida, com motivo';
  assert (v_r #>> '{latencia_por_chamada_ms,p50,valor}')::numeric = 2000 and (v_r #>> '{latencia_por_chamada_ms,p90,valor}')::numeric = 2800
         and (v_r #>> '{latencia_por_chamada_ms,p50,amostra}')::int = 2, '4h: latência por chamada ignora a linha sem latência';
  assert (v_r #>> '{tokens,entrada,valor}')::int = 4000 and (v_r #>> '{tokens,saida,valor}')::int = 600 and (v_r #>> '{tokens,entrada,amostra}')::int = 2, '4i: tokens só das linhas que os têm';
  assert (v_r #>> '{custo_usd,valor}')::numeric = 0.65 and (v_r #>> '{custo_usd,amostra}')::int = 4, '4j: custo do Arion = ia_custos + revisor, sem o Assistente';
  assert (v_r #>> '{custo_por_origem_usd,atendente,valor}')::numeric = 0.40 and (v_r #>> '{custo_por_origem_usd,agendado,valor}')::numeric = 0.20
         and (v_r #>> '{custo_por_origem_usd,revisor_das_reservas,valor}')::numeric = 0.05, '4k: custo por origem';
  assert (v_r #>> '{custo_por_operacao_usd,valor}')::numeric = 0.4 and (v_r #>> '{custo_por_operacao_usd,amostra}')::int = 1, '4l: média por operação ignora operacao_id nulo (0,40 numa operação)';
  assert (v_r #>> '{uso_de_ferramentas_itens,0,ferramenta}') = 'reservar' and (v_r #>> '{uso_de_ferramentas_itens,0,chamadas}')::int = 2
         and (v_r #>> '{uso_de_ferramentas_itens,1,ferramenta}') = 'consultar' and (v_r #>> '{uso_de_ferramentas,amostra}')::int = 2, '4m: uso de ferramentas';
  assert (v_r #>> '{recuperacao_de_falhas_pct,valor}')::numeric = 50.0 and (v_r #>> '{recuperacao_de_falhas_pct,amostra}')::int = 2, '4n: recuperação 1 de 2';
  assert (v_r #>> '{reservas,criadas,valor}')::int = 2 and (v_r #>> '{reservas,canceladas,valor}')::int = 1 and (v_r #>> '{reservas,alteradas,valor}') is null,
         '4o: reservas do Arion (operação do Arion ou usuário do bot, sem operação): ' || (v_r -> 'reservas')::text;

  -- 5) Assistente: separado do Arion
  v_r := rpc_arion_metricas(7, v_admin) -> 'assistente';
  assert (v_r #>> '{mensagens_recebidas,valor}')::int = 2, '5a: só as do usuário e na janela';
  assert (v_r #>> '{operacoes,iniciadas,valor}')::int = 2 and (v_r #>> '{operacoes,concluidas,valor}')::int = 1 and (v_r #>> '{operacoes,falhas,valor}')::int = 1, '5b: 2 operações do Assistente';
  assert (v_r #>> '{taxa_de_sucesso_pct,valor}')::numeric = 50.0 and (v_r #>> '{taxa_de_sucesso_pct,amostra}')::int = 2, '5c: concluídas ÷ (concluídas + falhas)';
  assert (v_r #>> '{propostas,criadas,valor}')::int = 3 and (v_r #>> '{propostas,recusadas,valor}')::int = 1 and (v_r #>> '{propostas,expiradas,valor}')::int = 1
         and (v_r #>> '{propostas,aguardando,valor}')::int = 1 and (v_r #>> '{propostas,concluidas,valor}')::int = 0, '5d: propostas por estado';
  assert (v_r #>> '{tokens,entrada,valor}')::int = 600 and (v_r #>> '{tokens,saida,valor}')::int = 120 and (v_r #>> '{tokens,cache_leitura,valor}')::int = 5, '5e: tokens do Assistente';
  assert (v_r #>> '{custo_usd,valor}')::numeric = 1.75 and (v_r #>> '{custo_usd,amostra}')::int = 3, '5f: custo do Assistente';
  assert (v_r #>> '{custo_por_operacao_usd,valor}')::numeric = 1.5 and (v_r #>> '{custo_por_operacao_usd,amostra}')::int = 1, '5g: média por conversa ignora correlation_id nulo';
  assert (v_r #>> '{reservas,criadas,valor}') is null and (v_r #>> '{reservas,canceladas,valor}')::int = 1 and (v_r #>> '{reservas,alteradas,valor}')::int = 1, '5h: reservas pela operação do Assistente';
  assert v_r #>> '{transferencias_para_humano,motivo}' like '%equipe%' and v_r #>> '{tempo_de_processamento_s,motivo}' is not null
         and v_r #>> '{uso_de_ferramentas,motivo}' is not null, '5i: não medido com motivo';
  -- separação: o custo de um motor nunca é a soma dos dois (0,65 e 1,75, nunca 2,40)
  assert not exists (select 1 from jsonb_path_query(rpc_arion_metricas(7, v_admin), 'strict $.**.valor') x where x = to_jsonb(2.4::numeric)), '5j: nenhum número soma os motores';
  -- janela maior pega a conversa antiga
  assert (rpc_arion_metricas(30, v_admin) #>> '{assistente,mensagens_recebidas,valor}')::int = 3, '5k: 30 dias incluem a conversa de 20 dias';

  -- 6) amostra pequena: uma só operação concluída = 100% com amostra 1 (não "sem dados", e a amostra aparece)
  reset role;
  delete from bot_operacoes where chave in ('t29-a2', 't29-a3');
  set local role service_role;
  v_r := rpc_arion_metricas(7, v_admin) -> 'arion';
  assert (v_r #>> '{taxa_de_sucesso_pct,valor}')::numeric = 100.0 and (v_r #>> '{taxa_de_sucesso_pct,amostra}')::int = 1, '6a: amostra 1';

  -- 7) privacidade
  v_msg := rpc_arion_metricas(30, v_admin)::text;
  assert v_msg !~ '5598912345678|Sintetico29' and v_msg !~* '"(phone|telefone|celular)"', '7a: sem telefone nem nome';

  reset role;
  raise exception 'OK: métricas por motor: papéis, janela, vazio sem zero, não medido com motivo, Arion x Assistente separados, custo e média por operação, amostra pequena, sem telefone';
end $$;
