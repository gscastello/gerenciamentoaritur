-- 179-auditoria-do-banco.sql — achados da auditoria do banco. Idempotente.
--  1) erro do auditor em viagem de hoje ou futura abre pendência que a equipe vê no app;
--  2) rpc_edit_reservation recusa quantidade inválida ANTES de gravar (antes gravava pela metade);
--  3) fn_resumo_consulta roda em transação somente leitura.

-- 1) ------------------------------------------------------------------
create or replace function public.fn_auditor_abrir_pendencia(p_reservation_id uuid, p_achado text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record;
begin
  select t.trip_date, t.direction, res.customer_id into r
    from reservations res join trips t on t.id = res.trip_id
   where res.id = p_reservation_id and res.deleted_at is null
     and t.trip_date >= (now() at time zone 'America/Fortaleza')::date;
  if not found or exists (select 1 from support_tickets s where s.status = 'aberta'
       and s.meta->>'origem' = 'auditor' and s.meta->>'reservation_id' = p_reservation_id::text) then
    return;
  end if;
  -- sem telefone de propósito: fn_fechar_pendencias_resolvidas casa pendências por telefone
  perform rpc_open_support_ticket(
    format('Auditor: conferir reserva de %s (%s)', to_char(r.trip_date, 'DD/MM'), initcap(r.direction::text)),
    coalesce(p_achado, ''), null, r.customer_id, 'sistema',
    jsonb_build_object('origem', 'auditor', 'reservation_id', p_reservation_id));
end $$;
revoke all on function public.fn_auditor_abrir_pendencia(uuid, text) from public, anon, authenticated;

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
  if p_resultado in ('erro', 'duvida') then
    insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade, dados)
    values ('auditor', 'auditor:' || p_reservation_id, v_achado, 'equipe', 'aguardando_humano',
            case p_resultado when 'erro' then 'media' else 'baixa' end,
            jsonb_build_object('reservation_id', p_reservation_id, 'resultado', p_resultado))
    on conflict (tipo, chave) do nothing;
  end if;
  if p_resultado = 'erro' then
    perform fn_auditor_abrir_pendencia(p_reservation_id, v_achado);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- achados antigos ainda não resolvidos (a função já ignora viagem passada e pendência aberta)
select public.fn_auditor_abrir_pendencia(a.reservation_id, a.achado)
  from public.auditoria_reservas a
  join public.bot_tarefas b on b.chave = 'auditor:' || a.reservation_id and b.estado = 'aguardando_humano'
 where a.resultado = 'erro';

-- 2) e 3) reescrevem a definição VIVA (assinatura, dono e grants não mudam) --
do $mig$
declare
  r record;
  v text;
  v_guarda constant text := E'\n  if p_quantity < 1 then\n    return jsonb_build_object(''success'', false, ''message'', ''Quantidade inválida.'');\n  end if;\n';
  v_velha constant text := E'\\n    if p_quantity < 1 then\\s+return jsonb_build_object\\(''success'', false, ''message'', ''Quantidade inválida\\.''\\);\\s+end if;';
  v_ancora constant text := E'\n  v_actor := coalesce(auth.uid(), p_actor);\n';
  v_n int := 0;
begin
  for r in select p.oid, pg_get_functiondef(p.oid) as d from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname = 'rpc_edit_reservation'
  loop
    v_n := v_n + 1;
    v := replace(r.d, E'\r', '');
    continue when position(v_guarda || v_ancora in v) > 0;
    if v !~ v_velha or position(v_ancora in v) = 0 then
      raise exception '179: trecho não encontrado em %', r.oid::regprocedure;
    end if;
    v := regexp_replace(v, v_velha, '');
    execute replace(v, v_ancora, v_guarda || v_ancora);
  end loop;
  if v_n <> 2 then
    raise exception '179: esperava 2 assinaturas de rpc_edit_reservation, achei %', v_n;
  end if;

  -- fn_resumo_consulta vem da 168-resumo (PR #738); em banco sem ela não há o que endurecer
  if to_regprocedure('public.fn_resumo_consulta(text,text)') is not null then
    v := replace(pg_get_functiondef('public.fn_resumo_consulta(text,text)'::regprocedure), E'\r', '');
    if position('transaction_read_only' in v) = 0 then
      if position(E'\n  execute format(' in v) = 0 then
        raise exception '179: trecho não encontrado em fn_resumo_consulta';
      end if;
      execute replace(v, E'\n  execute format(',
        E'\n  -- funções chamadas pelo select (security definer, pg_net) também não gravam\n  set local transaction_read_only = on;\n  execute format(');
    end if;
  end if;
end
$mig$;
