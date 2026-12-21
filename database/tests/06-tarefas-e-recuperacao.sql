-- Teste 06: bot_tarefas (162), vigia (163), alerta sem duplicata (165) e histórico imutável (159).
-- Só linhas sintéticas (chaves 'teste-06-*'); o raise final desfaz tudo, inclusive pendências e avisos criados.
do $$
declare
  v_j jsonb; v_t bot_tarefas; v_t2 bot_tarefas; v_id uuid; v_n0 int; v_n1 int; v_tk0 int; v_tk1 int;
  v_op_id uuid; v_tarefa uuid; v_trans int; v_min numeric;
begin
  -- 1) iniciar: primeira vez pode; segunda (em execução há menos de 10 min) não pode e não duplica
  v_j := rpc_tarefa_iniciar('lembrete_rodada', 'teste-06-a');
  assert (v_j->>'pode')::boolean and v_j->>'estado' = 'em_execucao' and (v_j->>'tentativas')::int = 1, '1: inicia: ' || v_j::text;
  v_j := rpc_tarefa_iniciar('lembrete_rodada', 'teste-06-a');
  assert not (v_j->>'pode')::boolean, '1: em andamento não pode de novo';
  assert (select count(*) from bot_tarefas where tipo = 'lembrete_rodada' and chave = 'teste-06-a') = 1, '1: uma linha por (tipo, chave)';

  -- 2) em_execucao antiga (reinício no meio): iniciar reconcilia (travada -> falhou -> nova tentativa), sem duplicar
  insert into bot_tarefas (tipo, chave, estado, tentativas, atualizado_em)
    values ('revisor_rodada', 'teste-06-b', 'em_execucao', 1, now() - interval '30 minutes');
  v_j := rpc_tarefa_iniciar('revisor_rodada', 'teste-06-b');
  assert (v_j->>'pode')::boolean and (v_j->>'tentativas')::int = 2, '2: retoma a travada na tentativa 2: ' || v_j::text;
  assert (select count(*) from bot_tarefas where tipo = 'revisor_rodada' and chave = 'teste-06-b') = 1, '2: sem duplicar';
  assert exists (select 1 from bot_transicoes where entidade = 'tarefa' and entidade_id = (v_j->>'id')::uuid and de = 'em_execucao' and para = 'falhou'
                 and motivo = 'travada em execução'), '2: histórico registra em_execucao -> falhou (travada)';

  -- 3) backoff: falhar na tentativa 1 espera 2 min, na 2 espera 4 min; antes disso não pode iniciar
  v_j := rpc_tarefa_iniciar('sentinela_rodada', 'teste-06-c');
  v_id := (v_j->>'id')::uuid;
  v_t := rpc_tarefa_terminar(v_id, 'falhou', null, 'erro sintético', 'baixa');
  v_min := extract(epoch from v_t.proxima_em - now()) / 60;
  assert v_t.estado = 'falhou' and v_min between 1.9 and 2.1, '3: espera 2 min na 1ª falha (' || v_min || ')';
  assert not (rpc_tarefa_iniciar('sentinela_rodada', 'teste-06-c')->>'pode')::boolean, '3: durante o backoff não inicia';
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  v_j := rpc_tarefa_iniciar('sentinela_rodada', 'teste-06-c');
  assert (v_j->>'pode')::boolean and (v_j->>'tentativas')::int = 2, '3: depois do backoff inicia a tentativa 2';
  v_t := rpc_tarefa_terminar(v_id, 'falhou', null, 'erro sintético', 'baixa');
  v_min := extract(epoch from v_t.proxima_em - now()) / 60;
  assert v_min between 3.9 and 4.1, '3: espera 4 min na 2ª falha (' || v_min || ')';

  -- 4) teto do backoff: 2^7 = 128 min vira 60
  insert into bot_tarefas (tipo, chave, estado, tentativas, max_tentativas)
    values ('revisor_rodada', 'teste-06-d', 'em_execucao', 7, 20) returning id into v_id;
  v_t := rpc_tarefa_terminar(v_id, 'falhou', null, 'erro sintético', 'baixa');
  v_min := extract(epoch from v_t.proxima_em - now()) / 60;
  assert v_min between 59.9 and 60.1, '4: teto de 60 min (' || v_min || ')';
  assert v_t.estado = 'falhou' and v_t.ticket_id is null, '4: gravidade baixa e tentativas sobrando: não escala';

  -- 5) escalada gera UMA pendência e UMA notificação; repetir não gera outra
  insert into bot_tarefas (tipo, chave, estado, tentativas) values ('rotina_sem_rodar', 'teste-06-e', 'em_execucao', 1) returning id into v_id;
  v_t := rpc_tarefa_terminar(v_id, 'falhou', null, 'erro sintético', 'alta');
  assert v_t.estado = 'aguardando_humano' and v_t.ticket_id is not null, '5: gravidade alta vai para a equipe';
  assert (select count(*) from support_tickets where meta->>'tarefa_id' = v_id::text) = 1, '5: uma pendência';
  assert (select count(*) from app_notifications where meta->>'ticket_id' = v_t.ticket_id::text) = 1, '5: uma notificação da pendência';
  assert (select count(*) from app_notifications where kind = 'tarefa' and meta->>'tarefa_id' = v_id::text) = 0, '5: sem a segunda notificação antiga (165)';
  v_t2 := fn_tarefa_escalar(v_id);
  assert v_t2.ticket_id = v_t.ticket_id, '5: escalar de novo reaproveita a pendência';
  assert (select count(*) from support_tickets where meta->>'tarefa_id' = v_id::text) = 1, '5: ainda uma pendência';
  assert (select count(*) from app_notifications where meta->>'ticket_id' = v_t.ticket_id::text) = 1, '5: ainda uma notificação';

  -- 6) vigia: operação em execução parada há anos vira UMA tarefa para a equipe; rodar de novo não cria nada
  insert into bot_operacoes (chave, acao, estado, atualizado_em) values ('teste-06-op', 'criar', 'em_execucao', now() - interval '10 years');
  v_j := fn_vigiar_tarefas();
  assert (v_j->>'avisos')::int >= 1, '6: vigia avisou: ' || v_j::text;
  select * into v_t from bot_tarefas where tipo = 'reconciliar_operacao' and chave = 'teste-06-op';
  assert v_t.estado = 'aguardando_humano' and v_t.ticket_id is not null and v_t.responsavel = 'equipe', '6: tarefa de reconciliação para a equipe';
  select count(*) into v_n0 from bot_tarefas;
  select count(*) into v_tk0 from support_tickets;
  select count(*) into v_trans from bot_transicoes;
  v_j := fn_vigiar_tarefas();
  select count(*) into v_n1 from bot_tarefas;
  select count(*) into v_tk1 from support_tickets;
  assert (v_j->>'avisos')::int = 0 and v_n1 = v_n0 and v_tk1 = v_tk0, '6: segunda rodada não cria tarefa nem pendência: ' || v_j::text;
  assert (select count(*) from bot_transicoes) = v_trans, '6: segunda rodada não grava transição';
  assert (select count(*) from bot_tarefas where tipo = 'reconciliar_operacao' and chave = 'teste-06-op') = 1, '6: continua uma só tarefa';

  -- 7) transições inválidas recusadas; concluída não muda; tipo/chave não mudam; sem DELETE
  insert into bot_tarefas (tipo, chave) values ('lembrete_rodada', 'teste-06-f') returning id into v_id;
  begin update bot_tarefas set estado = 'concluida' where id = v_id; raise exception 'FALHOU: pendente -> concluida passou';
  exception when check_violation then null; end;
  begin update bot_tarefas set estado = 'falhou' where id = v_id; raise exception 'FALHOU: pendente -> falhou passou';
  exception when check_violation then null; end;
  begin update bot_tarefas set chave = 'outra' where id = v_id; raise exception 'FALHOU: mudou a chave';
  exception when check_violation then null; end;
  assert fn_tarefa_transicao_valida('falhou', 'em_execucao', 3, 3, null) = false, '7: esgotou tentativas não volta a executar';
  assert fn_tarefa_transicao_valida('falhou', 'aguardando_humano', 3, 3, null) = true, '7: falhou -> aguardando_humano vale';
  perform rpc_tarefa_iniciar('lembrete_rodada', 'teste-06-g');
  v_t := rpc_tarefa_terminar((select id from bot_tarefas where chave = 'teste-06-g'), 'concluida', '{"ok":true}'::jsonb);
  assert v_t.estado = 'concluida', '7: concluiu';
  begin update bot_tarefas set erro = 'mexeu' where id = v_t.id; raise exception 'FALHOU: concluída mudou';
  exception when check_violation then null; end;
  begin delete from bot_tarefas where id = v_t.id; raise exception 'FALHOU: DELETE passou';
  exception when read_only_sql_transaction then null; end;
  begin perform rpc_tarefa_terminar(v_id, 'cancelada'); raise exception 'FALHOU: estado de término inválido passou';
  exception when invalid_parameter_value then null; end;

  -- 8) histórico só de inserção (nem o dono do banco altera ou apaga)
  begin update bot_transicoes set motivo = 'x' where entidade = 'tarefa' and entidade_id = v_t.id; raise exception 'FALHOU: UPDATE em bot_transicoes passou';
  exception when read_only_sql_transaction then null; end;
  begin delete from bot_transicoes where entidade = 'tarefa' and entidade_id = v_t.id; raise exception 'FALHOU: DELETE em bot_transicoes passou';
  exception when read_only_sql_transaction then null; end;
  assert (select count(*) from bot_transicoes where entidade = 'tarefa' and entidade_id = v_t.id) = 3,
    '8: histórico da tarefa concluída: criação (null->pendente) + pendente->em_execucao + em_execucao->concluida';

  raise exception 'OK: tarefas, backoff, escalada única, vigia idempotente e histórico imutável';
end $$;
