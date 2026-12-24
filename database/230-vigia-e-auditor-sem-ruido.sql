-- 230-vigia-e-auditor-sem-ruido.sql — auditoria #841: tarefas de ruído viravam pendência da equipe.
--  * fn_vigiar_tarefas (163): o timeout do pg_net só abre tarefa com 5 ou mais chamadas sem resposta na última hora
--    (eram 92 tarefas por 2 timeouts de DNS em 860 chamadas). Falha de rotina do pg_cron continua abrindo tarefa, como antes.
--  * fn_auditor_registrar (173): achado "sem conversa" (reserva lançada à mão) e "desembarque não informado" (não é exigido
--    para agendar) continuam registrados em auditoria_reservas, mas não viram tarefa. Só problema real vira tarefa.
-- Só troca corpo de função; sem tabela nem cron novo. Idempotente.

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

  -- 4b) chamadas HTTP (pg_net) sem resposta: uma tarefa por hora, só com 5 ou mais na última hora (1-2 timeouts de DNS são ruído)
  select count(*) into v_http from net._http_response
   where status_code is null and created > now() - interval '1 hour';
  if v_http >= 5 and v_n < v_max then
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

create or replace function public.fn_auditor_registrar(p_token text, p_reservation_id uuid, p_resultado text, p_achado text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_achado text := left(p_achado, 300);
begin
  if not public.fn_rotina_autorizada('auditor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  insert into auditoria_reservas (reservation_id, resultado, achado)
  values (p_reservation_id, p_resultado, v_achado)
  on conflict (reservation_id) do update set auditada_em = now(), resultado = excluded.resultado, achado = excluded.achado;
  -- sem tarefa para "sem conversa" e "desembarque não informado" (shortcut: texto livre do auditor, trocar por categoria própria se ele passar a mandar uma)
  if p_resultado in ('erro', 'duvida')
     and coalesce(v_achado, '') !~* '(sem conversa|desembarque[^.;]{0,25}(n[aã]o|sem|ausente|vazio|em branco))' then
    insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade, dados)
    values ('auditor', 'auditor:' || p_reservation_id, v_achado, 'equipe', 'aguardando_humano',
            case p_resultado when 'erro' then 'media' else 'baixa' end,
            jsonb_build_object('reservation_id', p_reservation_id, 'resultado', p_resultado))
    on conflict (tipo, chave) do nothing;
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.fn_auditor_registrar(text, uuid, text, text) from public;
grant execute on function public.fn_auditor_registrar(text, uuid, text, text) to anon, authenticated, service_role;
