-- 199 — Reenvio da confirmação que não chegou (Arion, D1): o BOT tenta resolver sozinho antes de acionar a equipe.
-- Reaproveita bot_tarefas (162, tipo 'comunicacao' da 198) e a rotina de cada minuto da fila (191): sem tabela nem cron novo.
--   * rpc_comunicacao_agendar: a falha do envio cria a tarefa 'pendente' (3 tentativas, 1ª em 1 min). Guarda o texto já aprovado
--     em dados (só admin lê, RLS da 162). Idempotente pela chave (tipo, chave).
--   * rpc_comunicacao_pegar: reivindica as vencidas com FOR UPDATE SKIP LOCKED (duas varreduras nunca pegam a mesma);
--     tarefa presa em execução há 10+ min volta a 'falhou'.
--   * rpc_comunicacao_resolver: entregue/dispensada -> concluida; escalar (bot sem poder agir) -> pendência da equipe; o texto sai de dados ao fechar; falhou -> espera 5 min e 15 min (espelha reenvioPuro.ts);
--     esgotou as 3 tentativas -> gravidade alta e pendência da equipe (fn_tarefa_escalar da 162).
-- NÃO envia nada: quem reenvia é a Edge Function (reenvio.ts), só com fn_bot_pode_agir nulo. Idempotente. Não aplicar sem revisão.

create or replace function public.rpc_comunicacao_agendar(p_chave text, p_dados jsonb)
returns uuid
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_id uuid;
begin
  insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, max_tentativas, proxima_em, dados)
  values ('comunicacao', p_chave, 'Confirmação ao passageiro não saiu; o bot reenvia o mesmo texto.', 'bot', 1, 'pendente', 3,
          now() + interval '1 minute', p_dados)
  on conflict (tipo, chave) do nothing
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.rpc_comunicacao_agendar(text, jsonb) from public, anon, authenticated;
grant execute on function public.rpc_comunicacao_agendar(text, jsonb) to service_role;

create or replace function public.rpc_comunicacao_pegar(p_limite integer default 10)
returns setof public.bot_tarefas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare r record;
begin
  -- presas em execução (a função caiu no meio): contam como falha e entram na fila de novo
  for r in
    select id from bot_tarefas
     where tipo = 'comunicacao' and estado = 'em_execucao' and atualizado_em < now() - interval '10 minutes'
     order by atualizado_em, id for update skip locked
  loop
    perform rpc_comunicacao_resolver(r.id, 'falhou', 'travada em execução');
  end loop;

  return query
  with c as (
    select id from bot_tarefas
     where tipo = 'comunicacao' and estado in ('pendente', 'falhou')
       and tentativas < max_tentativas and proxima_em <= now()
     order by proxima_em, id
     limit greatest(1, least(coalesce(p_limite, 10), 50))
     for update skip locked
  )
  update bot_tarefas t set estado = 'em_execucao', tentativas = t.tentativas + 1
    from c where t.id = c.id
  returning t.*;
end;
$$;
revoke all on function public.rpc_comunicacao_pegar(integer) from public, anon, authenticated;
grant execute on function public.rpc_comunicacao_pegar(integer) to service_role;

create or replace function public.rpc_comunicacao_resolver(p_id uuid, p_desfecho text, p_detalhe text default null)
returns public.bot_tarefas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_tarefas;
  v_atrasos constant int[] := array[1, 5, 15];  -- minutos antes da 1ª, 2ª e 3ª tentativa (reenvioPuro.ts)
begin
  if p_desfecho not in ('entregue', 'dispensada', 'escalar', 'falhou') then
    raise exception 'Desfecho inválido: %', p_desfecho using errcode = '22023';
  end if;
  select * into v from bot_tarefas where id = p_id and tipo = 'comunicacao' for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado <> 'em_execucao' then
    return v;  -- já resolvida por outra varredura: idempotente
  end if;
  if p_desfecho in ('entregue', 'dispensada') then
    -- o texto aprovado (pode citar endereço e telefone) não fica para sempre na tarefa
    update bot_tarefas set estado = 'concluida', erro = null, dados = coalesce(dados, '{}'::jsonb) - 'texto',
           resultado = jsonb_build_object('desfecho', p_desfecho, 'detalhe', left(p_detalhe, 100))
     where id = p_id returning * into v;
    return v;
  end if;
  -- escalar: o bot não pode mais falar nessa conversa (equipe, pausa) e o passageiro não foi avisado; a equipe é quem resolve.
  -- Esgotadas as tentativas segue o mesmo caminho. Nos dois, o texto sai da tarefa.
  if p_desfecho = 'escalar' or v.tentativas >= v.max_tentativas then
    update bot_tarefas set estado = 'falhou', erro = left(p_detalhe, 1000), gravidade = 'alta', dados = coalesce(dados, '{}'::jsonb) - 'texto'
     where id = p_id returning * into v;
    return fn_tarefa_escalar(v.id);
  end if;
  update bot_tarefas set estado = 'falhou', erro = left(p_detalhe, 1000), gravidade = 'media',
         proxima_em = now() + v_atrasos[v.tentativas + 1] * interval '1 minute'
   where id = p_id returning * into v;
  return v;
end;
$$;
revoke all on function public.rpc_comunicacao_resolver(uuid, text, text) from public, anon, authenticated;
grant execute on function public.rpc_comunicacao_resolver(uuid, text, text) to service_role;
