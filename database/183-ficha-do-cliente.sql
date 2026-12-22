-- 183-ficha-do-cliente.sql — a ficha (150) passa a ser preenchida pelas reservas confirmadas: costume (ponto,
-- sentido, dia) e endereços. rpc_ficha_do_cliente é lida pelo atendente. Itens têm origem 'reservas'; o que a
-- equipe/cliente escreveu fica, e o que foi arquivado não volta. 'marca_para' não é mexido. Idempotente.

-- linha só com a ficha tem anotação vazia
alter table public.bot_customer_notes drop constraint if exists bot_customer_notes_notes_check;
alter table public.bot_customer_notes add constraint bot_customer_notes_notes_check
  check (notes = '' or length(btrim(notes)) between 10 and 800);

create or replace function public.fn_ficha_atualizar(p_customer uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_costume jsonb;
  v_enderecos jsonb;
  v_ficha jsonb;
  v_k text;
  v_novos jsonb;
begin
  if p_customer is null then return; end if;

  with hist as (
    select t.direction::text as sentido, rp.code as ponto, t.trip_date as data,
           (array['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'])[extract(dow from t.trip_date)::int + 1] as dia,
           nullif(btrim(r.pickup_neighborhood), '') as bairro, nullif(btrim(r.pickup_detail), '') as detalhe,
           nullif(btrim(r.street), '') as rua, nullif(btrim(r.reference_point), '') as referencia,
           nullif(btrim(r.dropoff_location), '') as desembarque
      from reservations r
      join trips t on t.id = r.trip_id
      left join route_points rp on rp.id = r.route_point_id
     where r.customer_id = p_customer and r.type = 'passagem' and r.deleted_at is null
       and r.status in ('confirmada', 'embarcado')
  )
  select
    coalesce((select jsonb_agg(jsonb_strip_nulls(to_jsonb(c)) order by c.sentido) from (
       select 'reservas' as origem, sentido, mode() within group (order by ponto) as ponto,
              mode() within group (order by dia) as dia, count(*) as viagens, max(data) as em
         from hist group by sentido having count(*) >= 2) c), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_strip_nulls(to_jsonb(e) - 'n') order by e.n desc, e.em desc, e.sentido, e.ponto, e.bairro, e.rua, e.detalhe) from (
       select 'reservas' as origem, sentido, ponto, bairro, detalhe, rua, referencia, desembarque,
              count(*) as n, max(data) as em
         from hist where coalesce(bairro, detalhe, rua, desembarque) is not null
        group by sentido, ponto, bairro, detalhe, rua, referencia, desembarque
        order by count(*) desc, max(data) desc, sentido, ponto, bairro, rua, detalhe limit 4) e), '[]'::jsonb)
  into v_costume, v_enderecos;

  select ficha into v_ficha from bot_customer_notes where customer_id = p_customer;
  if v_ficha is null and v_costume = '[]' and v_enderecos = '[]' then return; end if;
  v_ficha := coalesce(v_ficha, '{}'::jsonb);

  foreach v_k in array array['costume', 'enderecos'] loop
    v_novos := case v_k when 'costume' then v_costume else v_enderecos end;
    with antigos as (
      select i from jsonb_array_elements(case when jsonb_typeof(v_ficha->v_k) = 'array' then v_ficha->v_k else '[]'::jsonb end) i
    ), ficam as (
      select i from antigos where coalesce(i->>'origem', '') <> 'reservas' or i ? 'arquivado_em'
    )
    select coalesce((select jsonb_agg(i) from ficam), '[]'::jsonb)
        || coalesce((select jsonb_agg(n.i order by n.ord) from jsonb_array_elements(v_novos) with ordinality n(i, ord)
                      where not exists (select 1 from ficam f where f.i->>'origem' = 'reservas'
                              and f.i - '{em,viagens,arquivado_em}'::text[] = n.i - '{em,viagens}'::text[])), '[]'::jsonb)
      into v_novos;
    v_ficha := jsonb_set(v_ficha, array[v_k], v_novos);
  end loop;

  insert into bot_customer_notes (customer_id, notes, ficha) values (p_customer, '', v_ficha)
  on conflict (customer_id) do update set ficha = excluded.ficha
   where bot_customer_notes.ficha is distinct from excluded.ficha;
end $$;
revoke all on function public.fn_ficha_atualizar(uuid) from public, anon, authenticated;

create or replace function public.fn_trg_ficha_do_cliente() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fn_ficha_atualizar(NEW.customer_id);
  if tg_op = 'UPDATE' and OLD.customer_id is distinct from NEW.customer_id then
    perform fn_ficha_atualizar(OLD.customer_id);
  end if;
  return null;
exception when others then
  raise warning 'fn_trg_ficha_do_cliente: %', sqlerrm; -- a ficha nunca impede a reserva
  return null;
end $$;
revoke all on function public.fn_trg_ficha_do_cliente() from public, anon, authenticated;
drop trigger if exists trg_reservations_ficha on public.reservations;
create trigger trg_reservations_ficha
  after insert or update of status, trip_id, route_point_id, pickup_neighborhood, pickup_detail, street,
                            reference_point, dropoff_location, customer_id, deleted_at
  on public.reservations for each row execute function public.fn_trg_ficha_do_cliente();

-- linha criada só pela ficha não é anotação: não conta no painel
do $mig$
declare
  v text := replace(pg_get_functiondef('public.rpc_bot_learning_stats()'::regprocedure), E'\r', '');
  v_velho constant text := 'from bot_customer_notes where status = ''ativa''';
begin
  if position(v_velho || ' and notes <> ''''' in v) = 0 then
    if position(v_velho in v) = 0 then
      raise exception '183: trecho não encontrado em rpc_bot_learning_stats';
    end if;
    execute replace(v, v_velho, v_velho || ' and notes <> ''''');
  end if;
end
$mig$;

-- preenchimento do que já existe
select public.fn_ficha_atualizar(customer_id)
  from (select distinct customer_id from public.reservations
         where deleted_at is null and status in ('confirmada', 'embarcado') and customer_id is not null) c;
