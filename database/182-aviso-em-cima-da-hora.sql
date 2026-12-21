-- 182-aviso-em-cima-da-hora.sql — decisão do dono de 08/12 (atendente perfeito, §5): pedido criado, alterado ou
-- cancelado a menos de 2 h da saída, ou com o carro em rota, avisa o celular da equipe na hora (sem IA).
-- Usa o sino e o push que já existem (31/145). Nada vai a passageiro. Idempotente.

alter table public.app_notifications drop constraint if exists app_notifications_kind_check;
alter table public.app_notifications add constraint app_notifications_kind_check
  check (kind in ('lotacao', 'cancelamento', 'mudanca_embarque', 'mudanca_desembarque', 'pendencia', 'vencimento',
                  'consumo', 'manutencao', 'fechamento', 'tarefa', 'em_cima_da_hora'));

-- saída = o primeiro horário do sentido (na segunda a Ida sai mais cedo).
-- shortcut: a janela fecha 2 h depois da saída ou quando o carro está 'em_andamento'; horário por viagem, se um dia existir, entra aqui.
create or replace function public.fn_em_cima_da_hora(p_data date, p_sentido trip_direction, p_agora timestamptz default now())
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  with saida as (
    select (p_data + min(rp.base_time)) at time zone 'America/Fortaleza'
           - case when p_sentido = 'ida' and extract(dow from p_data) = 1 then
               coalesce((select make_interval(hours => (value->>'hours')::int) from settings
                          where key = 'monday_adjustment' and (value->>'active')::boolean), interval '0')
             else interval '0' end as em
      from route_points rp where rp.direction = p_sentido and rp.active and rp.deleted_at is null
  ), viagem as (
    select status::text as status, finished_at from trips
     where trip_date = p_data and direction = p_sentido and deleted_at is null limit 1
  )
  select coalesce((select status from viagem), '') <> 'concluida'
     and (select finished_at from viagem) is null
     and (coalesce((select p_agora >= em - interval '2 hours' and p_agora < em + interval '2 hours' from saida), false)
       or (p_data = (p_agora at time zone 'America/Fortaleza')::date
           and coalesce((select status from viagem), '') = 'em_andamento'))
$$;
revoke all on function public.fn_em_cima_da_hora(date, trip_direction, timestamptz) from public, anon, authenticated;

create or replace function public.fn_reserva_em_cima_da_hora() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_acao text;
  t record;
  v_nome text;
  v_body text;
begin
  if tg_op = 'INSERT' then
    if NEW.deleted_at is null and NEW.status <> 'cancelada' then v_acao := 'criada'; end if;
  elsif (NEW.status = 'cancelada' and OLD.status <> 'cancelada') or (NEW.deleted_at is not null and OLD.deleted_at is null) then
    v_acao := 'cancelada';
  elsif NEW.status = 'cancelada' or NEW.deleted_at is not null then
    return NEW;
  elsif OLD.status = 'cancelada' then
    v_acao := 'criada';
  elsif (NEW.trip_id, NEW.route_point_id, NEW.quantity, NEW.pickup_neighborhood, NEW.street, NEW.pickup_detail,
         NEW.reference_point, NEW.dropoff_location, NEW.dropoff_area, NEW.dropoff_detail)
        is distinct from
        (OLD.trip_id, OLD.route_point_id, OLD.quantity, OLD.pickup_neighborhood, OLD.street, OLD.pickup_detail,
         OLD.reference_point, OLD.dropoff_location, OLD.dropoff_area, OLD.dropoff_detail) then
    v_acao := 'alterada';
  end if;
  if v_acao is null then return NEW; end if;

  -- a viagem nova; se saiu de uma que está em cima da hora, vale a antiga
  select tr.trip_date, tr.direction into t from trips tr
   where tr.id in (NEW.trip_id, case when tg_op = 'UPDATE' then OLD.trip_id end)
     and fn_em_cima_da_hora(tr.trip_date, tr.direction)
   order by (tr.id = NEW.trip_id) desc limit 1;
  if not found then return NEW; end if;

  select coalesce(nullif(btrim(name), ''), 'Passageiro') into v_nome from customers where id = NEW.customer_id;
  v_body := format('Reserva %s · %s de %s', v_acao, initcap(t.direction::text), to_char(t.trip_date, 'DD/MM'));
  -- sem duplicar: passageiros gravados na mesma transação, ou a mesma coisa repetida em 2 min
  if exists (select 1 from app_notifications n where n.kind = 'em_cima_da_hora' and n.reservation_id = NEW.id
              and (n.created_at = now() or (n.body = v_body and v_acao <> 'alterada' and n.created_at > now() - interval '2 minutes'))) then
    return NEW;
  end if;
  perform fn_app_notify('em_cima_da_hora', format('Em cima da hora — %s', coalesce(v_nome, 'Passageiro')),
                        v_body, NEW.id, t.trip_date, t.direction, jsonb_build_object('acao', v_acao));
  return NEW;
exception when others then
  raise warning 'fn_reserva_em_cima_da_hora: %', sqlerrm; -- o aviso nunca impede a reserva
  return NEW;
end $$;
revoke all on function public.fn_reserva_em_cima_da_hora() from public, anon, authenticated;
drop trigger if exists trg_reservations_em_cima on public.reservations;
create trigger trg_reservations_em_cima after insert or update on public.reservations
  for each row execute function public.fn_reserva_em_cima_da_hora();

-- pedido do cliente que ainda não virou reserva
create or replace function public.fn_pedido_em_cima_da_hora() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  i record;
  v_nome text;
begin
  if NEW.status not in ('aberto', 'esperando_cliente', 'esperando_sim', 'com_equipe') then return NEW; end if;
  for i in
    select (x->'campos'->>'trip_date')::date as data, (x->'campos'->>'direction')::trip_direction as dir,
           coalesce(x->>'acao', 'criar') as acao
      from jsonb_array_elements(case when jsonb_typeof(NEW.itens) = 'array' then NEW.itens else '[]'::jsonb end) x
     where x->'campos'->>'trip_date' ~ '^\d{4}-\d{2}-\d{2}$' and x->'campos'->>'direction' in ('ida', 'volta')
  loop
    continue when not fn_em_cima_da_hora(i.data, i.dir);
    continue when exists (select 1 from app_notifications n where n.kind = 'em_cima_da_hora'
      and n.meta->>'pedido_id' = NEW.id::text and n.meta->>'acao' = i.acao and n.trip_date = i.data and n.direction = i.dir);
    select nullif(btrim(name), '') into v_nome from customers where id = NEW.customer_id;
    perform fn_app_notify('em_cima_da_hora', format('Em cima da hora — %s', coalesce(v_nome, 'Passageiro')),
      format('Pedido para %s · %s de %s', i.acao, initcap(i.dir::text), to_char(i.data, 'DD/MM')),
      null, i.data, i.dir, jsonb_build_object('acao', i.acao, 'pedido_id', NEW.id));
  end loop;
  return NEW;
exception when others then
  raise warning 'fn_pedido_em_cima_da_hora: %', sqlerrm;
  return NEW;
end $$;
revoke all on function public.fn_pedido_em_cima_da_hora() from public, anon, authenticated;
drop trigger if exists trg_pedido_em_cima on public.bot_pedidos;
create trigger trg_pedido_em_cima after insert or update of itens, status on public.bot_pedidos
  for each row execute function public.fn_pedido_em_cima_da_hora();

-- em cima da hora, o aviso de cancelamento/mudança comum não repete (um push só)
do $mig$
declare
  v text := replace(pg_get_functiondef('public.fn_notify_reservation_change()'::regprocedure), E'\r', '');
  v_ancora constant text := E'\n  select c.name into v_nome';
begin
  if position('fn_em_cima_da_hora' in v) = 0 then
    if position(v_ancora in v) = 0 then
      raise exception '182: trecho não encontrado em fn_notify_reservation_change';
    end if;
    execute replace(v, v_ancora, E'\n  if exists (select 1 from trips t where t.id in (OLD.trip_id, NEW.trip_id)\n              and fn_em_cima_da_hora(t.trip_date, t.direction)) then\n    return NEW; -- quem avisa é trg_reservations_em_cima (182)\n  end if;\n' || v_ancora);
  end if;
end
$mig$;
