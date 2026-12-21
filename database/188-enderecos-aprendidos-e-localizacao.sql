-- =====================================================================
-- ROTA PIRAPEMAS — 188: APRENDER MAIS LUGARES E A LOCALIZAÇÃO VIRAR BAIRRO (#807)
-- =====================================================================
-- Rodar depois de 01–187. Idempotente.
-- 1) A base de lugares de São Luís só aprendia quando o bairro da reserva era
--    IGUAL ao da tabela. "Cohatrac Condomínio X" não ensinava nada. Agora o
--    bairro contido no texto (ou o apelido confirmado) vale, e a sobra
--    ("condominio x") é aprendida como lugar daquele bairro.
-- 2) fn_bairro_pela_localizacao: bairro de uma localização enviada, pelas
--    localizações que clientes mandaram junto de buscas em casa confirmadas.
--    Só responde com 2+ clientes a até 400 m, todos no mesmo bairro. Devolve
--    apenas o nome do bairro; nada é consultado fora do banco.
-- =====================================================================

create or replace function public.fn_aprender_sao_luis_da_reserva(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_bairro text;
  v_sobra text;
  v_nb text;
  v_lugar uuid;
  c record;
begin
  select res.*, t.direction, rp.code ponto into r
  from reservations res
  join trips t on t.id = res.trip_id
  left join route_points rp on rp.id = res.route_point_id
  where res.id = p_id;
  if not found then return; end if;

  v_nb := fn_normalizar_local(r.pickup_neighborhood);
  select np.neighborhood::text into v_bairro
  from neighborhood_pricing np
  where fn_normalizar_local(np.neighborhood::text) = v_nb
  limit 1;
  if v_bairro is null then
    select np.neighborhood::text into v_bairro
    from bairro_aliases a
    join neighborhood_pricing np on fn_normalizar_local(np.neighborhood::text) = fn_normalizar_local(a.bairro)
    where a.confirmado and fn_normalizar_local(a.apelido) = v_nb
    limit 1;
  end if;
  if v_bairro is null then
    select np.neighborhood::text,
           replace(' ' || v_nb || ' ', ' ' || fn_normalizar_local(np.neighborhood::text) || ' ', ' , ')
      into v_bairro, v_sobra
    from neighborhood_pricing np
    where (' ' || v_nb || ' ') like ('% ' || fn_normalizar_local(np.neighborhood::text) || ' %')
    order by length(np.neighborhood::text) desc
    limit 1;
  end if;

  with apagadas as (
    delete from sao_luis_lugares_vistas v using sao_luis_lugares l
    where v.lugar_id = l.id and v.reservation_id = p_id
      and (l.bairro is distinct from v_bairro or r.deleted_at is not null
           or r.status::text not in ('confirmada', 'embarcado') or r.ponto is distinct from 'busca')
    returning l.id
  )
  update sao_luis_lugares set ocorrencias = greatest(ocorrencias - 1, 0) where id in (select id from apagadas);

  if r.deleted_at is not null or r.type::text <> 'passagem' or r.ponto is distinct from 'busca'
     or r.direction::text <> 'ida' or v_bairro is null or r.status::text not in ('confirmada', 'embarcado') then
    return;
  end if;

  for c in
    select distinct on (p.nucleo) p.tipo, p.nucleo
    from fn_pedacos_do_endereco(concat_ws(', ', r.pickup_detail, r.street, r.reference_point, v_sobra)) p
    where fn_pedaco_util_sao_luis(p.nucleo)
  loop
    insert into sao_luis_lugares (nucleo, nome, tipo, bairro, fonte)
    values (c.nucleo, fn_nome_do_lugar(c.nucleo, c.tipo), c.tipo, v_bairro, 'reservas')
    on conflict (nucleo, bairro) do nothing;
    select id into v_lugar from sao_luis_lugares where nucleo = c.nucleo and bairro = v_bairro;
    insert into sao_luis_lugares_vistas (reservation_id, lugar_id) values (p_id, v_lugar) on conflict do nothing;
    if found then
      update sao_luis_lugares set ocorrencias = ocorrencias + 1, ultima_vez = now(), updated_at = now() where id = v_lugar;
    end if;
  end loop;
end $$;

create or replace function public.fn_bairro_pela_localizacao(p_lat double precision, p_lng double precision)
returns text language sql stable security definer set search_path = public as $$
  with loc as materialized (
    select o.id, o.created_at, fn_normalizar_telefone(c.phone) fone,
           m[1]::double precision lat, m[2]::double precision lng
    from bot_observations o
    join whatsapp_conversations c on c.id = o.conversation_id,
    lateral regexp_match(o.content, 'maps\.google\.com/\?q=(-?[0-9.]+),(-?[0-9.]+)') m
    where o.author = 'cliente' and o.content like '%maps.google.com/?q=%' and m is not null
  ),
  perto as materialized (
    select * from loc
    where 111320 * sqrt((lat - p_lat) ^ 2 + ((lng - p_lng) * cos(radians(p_lat))) ^ 2) <= 400
  ),
  pares as (
    select distinct on (l.id) l.fone, np.neighborhood::text bairro
    from perto l
    join (select id, fn_normalizar_telefone(phone) fone from customers) cu on cu.fone = l.fone
    join reservations r on r.customer_id = cu.id and r.deleted_at is null
      and r.status::text in ('confirmada', 'embarcado')
      and r.created_at between l.created_at - interval '1 day' and l.created_at + interval '1 day'
    join route_points rp on rp.id = r.route_point_id and rp.code = 'busca'
    join neighborhood_pricing np on fn_normalizar_local(np.neighborhood::text) = fn_normalizar_local(r.pickup_neighborhood)
    order by l.id, abs(extract(epoch from r.created_at - l.created_at))
  )
  select min(bairro) from pares
  having count(distinct fone) >= 2 and count(distinct bairro) = 1
$$;

revoke all on function public.fn_bairro_pela_localizacao(double precision, double precision) from public, anon, authenticated;
grant execute on function public.fn_bairro_pela_localizacao(double precision, double precision) to service_role;

-- ensina com as reservas que antes ficaram de fora
do $$
declare r record;
begin
  for r in
    select res.id from reservations res join route_points rp on rp.id = res.route_point_id
    where rp.code = 'busca' and res.deleted_at is null and res.status::text in ('confirmada', 'embarcado')
      and coalesce(res.pickup_neighborhood, '') <> ''
      and not exists (select 1 from neighborhood_pricing np
                      where fn_normalizar_local(np.neighborhood::text) = fn_normalizar_local(res.pickup_neighborhood))
  loop
    perform fn_aprender_sao_luis_da_reserva(r.id);
  end loop;
end $$;
