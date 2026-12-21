-- 163-vigiar-tarefas.sql — Arion 2.0, fase 5 (P2, classe A): vigia em SQL puro
--
-- fn_vigiar_tarefas() roda a cada 5 min no pg_cron e só AVISA A EQUIPE (tarefa em 'aguardando_humano' + pendência + aviso,
-- pelo caminho de fn_tarefa_escalar da 162). Não relê, não reexecuta, não reprocessa e não escreve ao cliente: a releitura
-- com prova continua sendo da varredura em TS. Escreve só em bot_tarefas, support_tickets, app_notifications e bot_transicoes.
--   1) operação em 'em_execucao' há mais de 10 min  -> tarefa 'reconciliar_operacao' (chave = chave da operação)
--   2) mensagem em processamento há mais de 15 min  -> tarefa 'mensagem_parada' (chave = wa_message_id)
--   3) tarefa com prazo vencido e sem pendência      -> aguardando_humano (só de em_execucao/falhou/aguardando_humano:
--      'pendente' não pode ir direto, o gatilho da 162 recusa)
--   4) rotina do pg_cron que falhou nos últimos 10 min -> 'rotina_sem_rodar' (chave jobid:runid); chamadas HTTP do pg_net
--      sem status (timeout) nos últimos 10 min -> UMA tarefa por hora ('http_timeout:AAAA-MM-DD HH')
-- Idempotente por (tipo, chave): rodar duas vezes seguidas não cria linha, pendência nem aviso novos.
-- No máximo 50 tarefas novas por execução (ordem estável), para não inundar a equipe se algo grande quebrar.
-- Fuso: o pg_cron deste projeto roda em GMT; o fuso operacional (chaves de dia/hora) é America/Fortaleza.
-- Só service_role e o cron (postgres) executam. Idempotente.

create or replace function public.fn_vigiar_tarefas()
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_max constant int := 50;
  v_n int := 0;      -- tarefas novas nesta execução
  v_atrasos int := 0;
  r record;
  v_id uuid;
  v_hora text := to_char(now() at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24');
  v_http int;
begin
  -- 1) reconciliação
  for r in
    select o.chave, o.acao, floor(extract(epoch from now() - o.atualizado_em) / 60)::int as minutos
      from bot_operacoes o
     where o.estado = 'em_execucao' and o.atualizado_em < now() - interval '10 minutes'
       and not exists (select 1 from bot_tarefas t where t.tipo = 'reconciliar_operacao' and t.chave = o.chave)
     order by o.atualizado_em, o.chave
     limit greatest(v_max - v_n, 0)
  loop
    insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, gravidade, dados)
    values ('reconciliar_operacao', r.chave,
            format('Operação "%s" parada em execução há %s min. Conferir se foi lançada.', r.acao, r.minutos),
            'equipe', 1, 'aguardando_humano', 'alta', jsonb_build_object('acao', r.acao, 'minutos', r.minutos))
    on conflict (tipo, chave) do nothing returning id into v_id;
    if v_id is not null then perform fn_tarefa_escalar(v_id); v_n := v_n + 1; end if;
  end loop;

  -- 2) mensagens paradas
  for r in
    select p.wa_message_id, floor(extract(epoch from now() - p.created_at) / 60)::int as minutos
      from rpc_mensagens_paradas(15) p
     where p.wa_message_id is not null
       and not exists (select 1 from bot_tarefas t where t.tipo = 'mensagem_parada' and t.chave = p.wa_message_id)
     order by p.created_at, p.wa_message_id
     limit greatest(v_max - v_n, 0)
  loop
    insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, gravidade, dados)
    values ('mensagem_parada', r.wa_message_id,
            format('Mensagem recebida parada em processamento há %s min. Ninguém respondeu ainda.', r.minutos),
            'equipe', 1, 'aguardando_humano', 'alta', jsonb_build_object('minutos', r.minutos))
    on conflict (tipo, chave) do nothing returning id into v_id;
    if v_id is not null then perform fn_tarefa_escalar(v_id); v_n := v_n + 1; end if;
  end loop;

  -- 3) atrasos (já existentes: não contam como novas, mas respeitam o mesmo teto de avisos)
  for r in
    select t.id from bot_tarefas t
     where t.estado in ('em_execucao', 'falhou', 'aguardando_humano') and t.prazo < now() and t.ticket_id is null
     order by t.prazo, t.id
     limit greatest(v_max - v_n, 0)
  loop
    perform fn_tarefa_escalar(r.id);
    v_atrasos := v_atrasos + 1;
    v_n := v_n + 1;
  end loop;

  -- 4a) rotinas do pg_cron que falharam (as em andamento não contam)
  for r in
    select d.jobid, d.runid, coalesce(j.jobname, 'job ' || d.jobid) as nome
      from cron.job_run_details d left join cron.job j on j.jobid = d.jobid
     where d.status not in ('succeeded', 'running', 'starting', 'sending', 'connecting')
       and d.start_time > now() - interval '10 minutes'
       and coalesce(j.jobname, '') <> 'vigiar-tarefas'
       and not exists (select 1 from bot_tarefas t where t.tipo = 'rotina_sem_rodar' and t.chave = d.jobid || ':' || d.runid)
     order by d.start_time, d.runid
     limit greatest(v_max - v_n, 0)
  loop
    insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, gravidade, dados)
    values ('rotina_sem_rodar', r.jobid || ':' || r.runid,
            format('A rotina "%s" falhou ao rodar.', r.nome),
            'equipe', 2, 'aguardando_humano', 'media', jsonb_build_object('job', r.nome))
    on conflict (tipo, chave) do nothing returning id into v_id;
    if v_id is not null then perform fn_tarefa_escalar(v_id); v_n := v_n + 1; end if;
  end loop;

  -- 4b) chamadas HTTP (pg_net) sem resposta: uma tarefa por hora
  select count(*) into v_http from net._http_response
   where status_code is null and created > now() - interval '10 minutes';
  if v_http > 0 and v_n < v_max then
    insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, gravidade, dados)
    values ('rotina_sem_rodar', 'http_timeout:' || v_hora,
            'Chamadas HTTP das rotinas ficaram sem resposta (timeout).',
            'equipe', 2, 'aguardando_humano', 'media', jsonb_build_object('chamadas_sem_resposta', v_http))
    on conflict (tipo, chave) do nothing returning id into v_id;
    if v_id is not null then perform fn_tarefa_escalar(v_id); v_n := v_n + 1; end if;
  end if;

  return jsonb_build_object('avisos', v_n, 'atrasos', v_atrasos);
end;
$$;
revoke all on function public.fn_vigiar_tarefas() from public, anon, authenticated;
grant execute on function public.fn_vigiar_tarefas() to service_role;

-- a cada 5 min (cron em GMT; as chaves de hora acima usam America/Fortaleza)
do $$ begin
  perform cron.unschedule('vigiar-tarefas') where exists (select 1 from cron.job where jobname = 'vigiar-tarefas');
end $$;
select cron.schedule('vigiar-tarefas', '*/5 * * * *', $cron$select public.fn_vigiar_tarefas()$cron$);
