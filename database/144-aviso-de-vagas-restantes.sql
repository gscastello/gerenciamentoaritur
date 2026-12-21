-- database/144-aviso-de-vagas-restantes.sql
--
-- Aviso de poucas vagas (issue #560, dono 30/11): com 5 vagas ou menos, cada nova reserva avisa no
-- sino do app quantas restam ("Restam 3 vagas — volta 02/12"), para a equipe controlar a lotação.
-- Vale para toda reserva (bot, equipe, app), por isso fica no mesmo gatilho do "Viagem lotada"
-- (database/31). Um aviso por reserva: o gatilho é por passageiro, e a reserva de 3 pessoas dá um
-- aviso só (o AFTER ROW já enxerga os 3 lugares quando roda). Passageiro extra não conta, como antes.

create or replace function public.fn_notify_trip_full()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_trip_id uuid;
  v_extra boolean;
  v_cap  int;
  v_occ  int;
  v_restam int;
  v_data date;
  v_dir  trip_direction;
begin
  if NEW.status not in ('confirmado', 'embarcado') then
    return NEW;
  end if;

  select r.trip_id, fn_is_extra(r.extra_data) into v_trip_id, v_extra
    from reservations r where r.id = NEW.reservation_id;
  if v_trip_id is null or v_extra then
    return NEW;
  end if;

  select capacity, trip_date, direction into v_cap, v_data, v_dir
    from trips where id = v_trip_id;
  if v_cap is null then
    return NEW;
  end if;

  select count(*) into v_occ
    from reservation_passengers rp
    join reservations r2 on r2.id = rp.reservation_id
    where r2.trip_id = v_trip_id
      and not fn_is_extra(r2.extra_data)
      and rp.status in ('confirmado', 'embarcado')
      and r2.deleted_at is null;

  v_restam := v_cap - v_occ;
  if v_restam > 5 then
    return NEW;
  end if;

  -- 1 a 5 vagas: um aviso por reserva com quantas restam
  if v_restam > 0 then
    if exists (
      select 1 from app_notifications
      where reservation_id = NEW.reservation_id
        and kind = 'lotacao'
        and (meta ->> 'restam') = v_restam::text
    ) then
      return NEW;
    end if;
    perform fn_app_notify(
      'lotacao',
      format('%s — %s %s',
             case when v_restam = 1 then 'Resta 1 vaga' else format('Restam %s vagas', v_restam) end,
             coalesce(v_dir::text, ''), to_char(v_data, 'DD/MM')),
      format('A %s de %s está com %s de %s lugares ocupados.',
             coalesce(v_dir::text, 'viagem'), to_char(v_data, 'DD/MM'), v_occ, v_cap),
      NEW.reservation_id, v_data, v_dir,
      jsonb_build_object('trip_id', v_trip_id, 'capacidade', v_cap, 'restam', v_restam));
    return NEW;
  end if;

  -- lotada: como antes, uma vez por viagem a cada 12h (os avisos de "restam" não contam)
  if exists (
    select 1 from app_notifications
    where kind = 'lotacao'
      and (meta ->> 'trip_id') = v_trip_id::text
      and not (meta ? 'restam')
      and created_at > now() - interval '12 hours'
  ) then
    return NEW;
  end if;

  perform fn_app_notify(
    'lotacao',
    format('Viagem lotada — %s %s', coalesce(v_dir::text, ''), to_char(v_data, 'DD/MM')),
    format('A %s de %s atingiu a capacidade (%s lugares).',
           coalesce(v_dir::text, 'viagem'), to_char(v_data, 'DD/MM'), v_cap),
    null, v_data, v_dir,
    jsonb_build_object('trip_id', v_trip_id, 'capacidade', v_cap));

  return NEW;
end;
$function$;

-- Conferir:
--   select title, body, created_at from v_app_notifications where kind = 'lotacao' order by created_at desc limit 10;
