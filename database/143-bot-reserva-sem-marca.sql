-- =====================================================================
-- ROTA PIRAPEMAS — 143: o bot lança a reserva quando a equipe não lançou (#554)
-- =====================================================================
-- Rodar depois de 01–142. Idempotente.
--   * settings.bot_autonomia.reservar_sem_marca = { ligado, gravar, espera_min }. Nasce DESLIGADO.
--     ligado + gravar=false: a sentinela só simula ("o que o bot faria") e guarda em support_tickets.meta.faria.
--     ligado + gravar=true: pedido claro parado há espera_min minutos vira reserva (extra_data.origem = 'bot_autonomo').
--   * fn_parada_reserva_sem_marca(): 2 reservas do bot canceladas ou com dia/sentido/ponto/quantidade mudados por
--     uma PESSOA em 24 h → gravar=false + pendência urgente. Religar é de uma pessoa (gravar=true de novo).
--   * A sentinela confere se a conversa espera o cliente (fn_conversa_aguarda_cliente) antes de lançar.
-- =====================================================================

update public.settings
   set value = value || jsonb_build_object('reservar_sem_marca', '{"ligado": false, "gravar": false, "espera_min": 30}'::jsonb)
 where key = 'bot_autonomia' and not value ? 'reservar_sem_marca';

grant execute on function public.fn_conversa_aguarda_cliente(uuid) to service_role;

/** Confere as reservas do bot que pessoas desfizeram e para a gravação. Devolve o motivo (null = segue). */
create or replace function public.fn_parada_reserva_sem_marca()
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_cfg jsonb;
  v_desde timestamptz;
  v_bot uuid;
  v_n int;
  v_motivo text;
begin
  select value -> 'reservar_sem_marca' into v_cfg from settings where key = 'bot_autonomia';
  if not coalesce((v_cfg ->> 'gravar')::boolean, false) then
    return null;
  end if;
  -- o que já causou a parada anterior não conta de novo depois que uma pessoa religar
  v_desde := coalesce((v_cfg #>> '{parada,em}')::timestamptz, '-infinity'::timestamptz);
  select id into v_bot from users where name = 'Bot WhatsApp' and deleted_at is null limit 1;

  select count(distinct r.id) into v_n
    from audit_logs l join reservations r on r.id = l.entity_id
   where l.entity_table = 'reservations' and l.action in ('update', 'status_change')
     and l.performed_by is distinct from v_bot and l.performed_by is not null
     and l.performed_at > greatest(now() - interval '24 hours', v_desde)
     and r.extra_data ->> 'origem' = 'bot_autonomo'
     and ((l.after_data ->> 'status' = 'cancelada' and l.before_data ->> 'status' is distinct from 'cancelada')
          or l.before_data -> 'trip_id' is distinct from l.after_data -> 'trip_id'
          or l.before_data -> 'route_point_id' is distinct from l.after_data -> 'route_point_id'
          or l.before_data -> 'quantity' is distinct from l.after_data -> 'quantity');
  if v_n < 2 then
    return null;
  end if;
  v_motivo := 'a equipe cancelou ou corrigiu ' || v_n || ' reservas lançadas pelo bot em 24 horas';

  update settings
     set value = jsonb_set(jsonb_set(value, '{reservar_sem_marca,gravar}', 'false'::jsonb),
                           '{reservar_sem_marca,parada}', jsonb_build_object('motivo', v_motivo, 'em', now()))
   where key = 'bot_autonomia' and coalesce((value #>> '{reservar_sem_marca,gravar}')::boolean, false);
  if not found then
    return null;
  end if;
  insert into support_tickets (source, subject, detail, status, meta)
  values ('sistema', 'Bot parou de lançar reservas sozinho',
          'O bot parou de lançar reservas sem o "Agendado ☑️". Motivo: ' || v_motivo
          || '. Os pedidos voltam a virar a pendência "Pedido sem reserva". Para religar, um admin volta reservar_sem_marca.gravar para true depois de conferir.',
          'aberta', jsonb_build_object('urgente', true, 'reservar_sem_marca', true));
  return v_motivo;
end;
$$;
revoke all on function public.fn_parada_reserva_sem_marca() from public, anon, authenticated;
grant execute on function public.fn_parada_reserva_sem_marca() to service_role;

select cron.schedule('parada-reserva-sem-marca', '*/5 * * * *', 'select public.fn_parada_reserva_sem_marca();');
