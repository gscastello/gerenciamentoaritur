-- 165: uma notificação por tarefa escalada (antes eram duas).
-- fn_tarefa_escalar abria a pendência (support_tickets) — que já dispara fn_notify_pendencia — e ainda inseria um
-- app_notifications kind 'tarefa'. A pendência já traz o tipo e as tentativas no título/texto, então fica só ela.
-- Mesma assinatura, search_path e grants da 162 (sem EXECUTE para anon/authenticated). Não apaga avisos antigos. Idempotente.
create or replace function public.fn_tarefa_escalar(p_id uuid)
returns public.bot_tarefas
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v public.bot_tarefas;
  v_ticket uuid;
begin
  select * into v from bot_tarefas where id = p_id for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado <> 'aguardando_humano' then
    update bot_tarefas set estado = 'aguardando_humano' where id = p_id returning * into v;
  end if;
  if v.ticket_id is null then
    -- o gatilho fn_notify_pendencia gera o único aviso da equipe
    insert into support_tickets (source, subject, detail, meta)
    values ('sistema', 'Tarefa do bot precisa de revisão — ' || v.tipo,
            format('A tarefa "%s" parou após %s tentativa(s) (gravidade %s). Veja o painel de tarefas do bot.',
                   v.tipo, v.tentativas, coalesce(v.gravidade, 'media')),
            jsonb_build_object('tarefa_id', v.id))
    returning id into v_ticket;
    update bot_tarefas set ticket_id = v_ticket where id = p_id returning * into v;
  end if;
  return v;
end;
$$;
revoke all on function public.fn_tarefa_escalar(uuid) from public, anon, authenticated;
