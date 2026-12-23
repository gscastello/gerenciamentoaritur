-- 180-travas-do-arion.sql — segunda leva da auditoria do banco. Idempotente.
--  1) modo geral 'sombra': o banco também recusa a gravação do Arion (só o piloto grava). Vale só para as
--     rpc_bot_*; o Agendado, o revisor, o painel e o assistente usam outras RPCs; o #testar não grava.
--  2) rpc_bot_alterar/cancelar_reserva só mexem em reserva do cliente da conversa;
--  3) lição 'dito_pelo_cliente' só vale aprovada; as ativas nunca revisadas voltam a 'proposta';
--  4) v_trip_occupancy passa a respeitar o RLS de quem consulta.

-- 1) e 2) reescrevem a definição VIVA (assinatura e grants não mudam)
create or replace function public.fn_bot_reserva_do_cliente(p_conversation_id uuid, p_reservation_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from reservations r
    join customers c on c.id = r.customer_id
    join whatsapp_conversations w on w.id = p_conversation_id
    where r.id = p_reservation_id
      and (w.telefone_variantes && fn_variantes_telefone(c.phone)
        or w.telefone_variantes && fn_variantes_telefone(c.phone_secondary)))
$$;
revoke all on function public.fn_bot_reserva_do_cliente(uuid, uuid) from public, anon, authenticated;

do $mig$
declare
  v_nome text;
  v_marca text;
  v_ancora text;
  v_novo text;
  v text;
begin
  for v_nome, v_marca, v_ancora, v_novo in values
    ('fn_bot_pode_agir', 'modo sombra',
     E'\n  if v_conv.equipe_escreveu_em is not null',
     $x$
  -- em sombra só o piloto grava (mesma regra do chatwoot-bot: noPiloto)
  if (select value->>'mode' from settings where key = 'attendance_mode') = 'sombra'
     and not coalesce(fn_piloto_vale(v_conv.phone), false) then
    return 'modo sombra: o bot só observa';
  end if;$x$),
    ('rpc_bot_alterar_reserva', 'fn_bot_reserva_do_cliente',
     E'\n  if v_res.status not in (',
     $x$
  if not fn_bot_reserva_do_cliente(p_conversation_id, p_reservation_id) then
    return jsonb_build_object('success', false, 'code', 'RESERVA_NAO_E_DO_CLIENTE', 'message', 'A reserva não é do cliente desta conversa.');
  end if;$x$),
    ('rpc_bot_cancelar_reserva', 'fn_bot_reserva_do_cliente',
     E'\n  return rpc_cancel_reservation(',
     $x$
  if exists (select 1 from reservations where id = p_reservation_id)
     and not fn_bot_reserva_do_cliente(p_conversation_id, p_reservation_id) then
    return jsonb_build_object('success', false, 'code', 'RESERVA_NAO_E_DO_CLIENTE', 'message', 'A reserva não é do cliente desta conversa.');
  end if;$x$)
  loop
    select replace(pg_get_functiondef(p.oid), E'\r', '') into strict v
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_nome;
    continue when position(v_marca in v) > 0;
    if position(v_ancora in v) = 0 then
      raise exception '180: trecho não encontrado em %', v_nome;
    end if;
    execute replace(v, v_ancora, replace(v_novo, E'\r', '') || v_ancora);
  end loop;
end
$mig$;

-- 3)
create or replace function public.fn_licao_exige_aprovacao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.kind in ('operacao', 'situacao', 'dito_pelo_cliente') and new.status = 'ativa'
     and (new.reviewed_by is null or new.needs_review)
     and coalesce(current_setting('app.licao_motivo', true), '') <> 'reversao'
  then
    -- if separado: em INSERT não existe OLD
    if tg_op = 'INSERT' then
      new.status := 'proposta';
      new.needs_review := true;
    elsif old.status <> 'ativa' or old.content is distinct from new.content or old.kind <> new.kind then
      new.status := 'proposta';
      new.needs_review := true;
    end if;
  end if;
  return new;
end;
$$;

-- o motivo fica em bot_transicoes (gatilho da 160); nada é apagado
select set_config('app.licao_motivo', 'auditoria 180: dito_pelo_cliente sem revisão volta a proposta', true);
update public.bot_learnings set status = 'proposta', needs_review = true
 where kind = 'dito_pelo_cliente' and status = 'ativa' and reviewed_by is null;
select set_config('app.licao_motivo', '', true);

-- 4) resumo_ro (BYPASSRLS) passa a precisar ler os passageiros direto
alter view public.v_trip_occupancy set (security_invoker = on);
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'resumo_ro') then
    grant select on public.reservation_passengers to resumo_ro;
  end if;
end $$;
