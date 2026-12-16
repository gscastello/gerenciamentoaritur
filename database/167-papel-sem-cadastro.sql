-- #727: quem tem login mas não está em users: fn_has_role devolve NULL e `not NULL` é NULL,
-- então o `if` não disparava e a RPC de admin passava. coalesce(..., false) fecha.
-- Mesma assinatura, search_path, security definer e exceção de cada função (corpo igual ao vivo).

create or replace function public.rpc_licao_reverter(p_licao uuid, p_transicao bigint)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  t public.bot_transicoes;
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    raise exception 'Só o dono reverte uma lição.' using errcode = '42501';
  end if;
  select * into t from bot_transicoes where id = p_transicao and entidade = 'licao' and entidade_id = p_licao;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Transição não encontrada para essa lição.');
  end if;
  if t.de is null or t.dados ->> 'content_antes' is null then
    return jsonb_build_object('success', false, 'message', 'Essa transição é a criação: não há estado anterior.');
  end if;
  perform set_config('app.licao_motivo', 'reversao', true);
  update bot_learnings set content = t.dados ->> 'content_antes', status = t.de where id = p_licao;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Lição não encontrada.');
  end if;
  return jsonb_build_object('success', true, 'status', t.de);
end;
$function$;

create or replace function public.rpc_tarefa_resolver(p_id uuid, p_estado text, p_nota text default null::text)
 returns bot_tarefas
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v public.bot_tarefas;
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    raise exception 'Só o dono resolve uma tarefa parada.' using errcode = '42501';
  end if;
  if p_estado not in ('concluida', 'cancelada') then
    raise exception 'Estado inválido: %', p_estado using errcode = '22023';
  end if;
  select * into v from bot_tarefas where id = p_id for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado <> 'aguardando_humano' then
    raise exception 'Só tarefa aguardando a equipe é resolvida aqui (está %).', v.estado using errcode = '23514';
  end if;
  perform set_config('app.tarefa_motivo', coalesce(left(nullif(btrim(p_nota), ''), 400), 'resolvida pela equipe'), true);
  update bot_tarefas set estado = p_estado where id = p_id returning * into v;
  if v.ticket_id is not null then
    update support_tickets set status = 'resolvida', resolved_at = now(), resolved_by = auth.uid()
     where id = v.ticket_id and status = 'aberta';
  end if;
  return v;
end;
$function$;

create or replace function public.rpc_tarefas_painel(p_estado text default null::text)
 returns setof bot_tarefas
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    raise exception 'Só o dono vê o painel de tarefas.' using errcode = '42501';
  end if;
  return query
    select * from bot_tarefas
     where p_estado is null or estado = p_estado
     order by prioridade, prazo nulls last, criado_em, id
     limit 200;
end;
$function$;
