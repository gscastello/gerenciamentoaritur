-- issue #614: no banco, para valer em todo caminho (Agendado, revisor, assistente, app).
-- 1) "postinho"/Carone lançado como Outros vira Posto Carone (o horário da mensagem sai do ponto).
-- 2) link, coordenadas e "localização enviada" saem do texto da reserva.
-- 3) bairro da tabela escrito no endereço da busca em casa é preenchido.
-- 4) pendências que a equipe já resolveu fecham sozinhas.

create or replace function public.fn_sem_localizacao(p text)
returns text language sql immutable set search_path to 'public' as $f$
  select nullif(btrim(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(p,
      '\[localiza[^\]]*\]|https?://(www\.)?(maps\.|goo\.gl|maps\.app|google\.[a-z.]+/maps)[^\s)\]]*'
      '|-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}'
      '|localiza[cç][aã]o( enviada( pelo cliente)?| no whatsapp)?\s*:?', '', 'gi'),
      '\(\s*[:,;–—-]*\s*\)', '', 'g'),
      '\(\s*[:,;]\s*', '(', 'g'),
      '\s{2,}', ' ', 'g'),
    ' ,;:–—-'), '')
$f$;

create or replace function public.fn_eh_posto_carone(p text)
returns boolean language sql immutable set search_path to 'public' as $f$
  select n ~ '\ycarone\y'
      or (n ~ '\ypostinho\y'
          and btrim(regexp_replace(n, '\y(posto|postinho|aguardando|esperando|no|na|em|o)\y', '', 'g')) = '')
    from (select fn_normalizar_local(p) n) x
$f$;

-- bairro da tabela citado no endereço; nome de rua ("Rua São Francisco") não conta
create or replace function public.fn_bairro_no_endereco(p text)
returns text language sql stable security definer set search_path to 'public' as $f$
  select b.neighborhood
    from neighborhood_pricing b, (select ' ' || fn_normalizar_local(p) || ' ' t) x
   where b.neighborhood !~ '[,(/]'
     and position(' ' || fn_normalizar_local(b.neighborhood) || ' ' in x.t) > 0
     and x.t !~ ('\y(rua|r|avenida|av|travessa|tv|alameda|praca) (da |do |de )?' || fn_normalizar_local(b.neighborhood) || '\y')
   order by length(b.neighborhood) desc
   limit 1
$f$;
revoke all on function public.fn_bairro_no_endereco(text) from public, anon, authenticated;

create or replace function public.fn_limpa_reserva()
returns trigger language plpgsql security definer set search_path to 'public' as $f$
declare v_code text; v_dir text; v_carone uuid;
begin
  new.pickup_detail := fn_sem_localizacao(new.pickup_detail);
  new.dropoff_location := fn_sem_localizacao(new.dropoff_location);
  new.dropoff_detail := fn_sem_localizacao(new.dropoff_detail);
  new.reference_point := fn_sem_localizacao(new.reference_point);
  new.street := fn_sem_localizacao(new.street);
  if new.type::text <> 'passagem' then return new; end if;
  select code, direction::text into v_code, v_dir from route_points where id = new.route_point_id;
  if v_code = 'outro' and v_dir = 'ida' and fn_eh_posto_carone(new.pickup_detail) then
    select id into v_carone from route_points where code = 'postocarone' and direction::text = 'ida' and deleted_at is null and active;
    if v_carone is not null then
      new.route_point_id := v_carone;
      new.pickup_detail := 'Posto Carone';
    end if;
  elsif v_code = 'busca' and nullif(btrim(new.pickup_neighborhood), '') is null then
    new.pickup_neighborhood := fn_bairro_no_endereco(new.pickup_detail);
  end if;
  return new;
end $f$;
revoke all on function public.fn_limpa_reserva() from public, anon, authenticated;

-- o rascunho é o que a mensagem de confirmação lê
create or replace function public.fn_limpa_rascunho()
returns trigger language plpgsql security definer set search_path to 'public' as $f$
begin
  new.pickup_detail := fn_sem_localizacao(new.pickup_detail);
  new.dropoff_location := fn_sem_localizacao(new.dropoff_location);
  if new.type::text <> 'passagem' then return new; end if;
  if new.route_point_code = 'outro' and new.direction::text = 'ida' and fn_eh_posto_carone(new.pickup_detail) then
    new.route_point_code := 'postocarone';
    new.pickup_detail := null;
  elsif new.route_point_code = 'busca' and nullif(btrim(new.pickup_neighborhood), '') is null then
    new.pickup_neighborhood := fn_bairro_no_endereco(new.pickup_detail);
  end if;
  return new;
end $f$;
revoke all on function public.fn_limpa_rascunho() from public, anon, authenticated;

drop trigger if exists trg_0_limpa_reserva on public.reservations;
create trigger trg_0_limpa_reserva
  before insert or update of pickup_detail, pickup_neighborhood, dropoff_location, dropoff_detail, reference_point, street, route_point_id
  on public.reservations for each row execute function public.fn_limpa_reserva();
drop trigger if exists trg_0_limpa_rascunho on public.reservation_drafts;
create trigger trg_0_limpa_rascunho before insert or update on public.reservation_drafts
  for each row execute function public.fn_limpa_rascunho();

create or replace function public.fn_fechar_pendencias_da_equipe()
returns integer language plpgsql security definer set search_path to 'public' as $f$
declare v_n int; v_hoje date := (now() at time zone 'America/Fortaleza')::date;
begin
  with p as (
    select t.id, t.subject, t.detail, t.created_at, t.meta, t.meta->>'revisao_cliente' as cliente,
           coalesce(w.id, (select w2.id from customers c join whatsapp_conversations w2
                             on fn_normalizar_telefone(w2.phone) = any(fn_variantes_telefone(c.phone))
                            where c.id::text = t.meta->>'revisao_cliente' limit 1)) as conversa
      from support_tickets t
      left join lateral (select id from whatsapp_conversations
                          where id::text = t.meta->>'conversation_id'
                             or chatwoot_conversation_id::text = t.meta->>'chatwoot_conversation_id' limit 1) w on true
     where t.status = 'aberta'
  ), r as (
    select p.id, case
      when p.cliente is not null and exists (
             select 1 from reservations x join auth.users u on u.id = x.updated_by
              where x.customer_id::text = p.cliente and x.updated_at > p.created_at
                and u.email <> 'bot@rota-pirapemas.local') then 'equipe_mexeu'
      when (p.subject like 'Revisão: %' or p.subject like 'Agendado ☑️%') and exists (
             select 1 from bot_observations o where o.conversation_id = p.conversa and o.author = 'equipe'
                and o.created_at > p.created_at and o.content !~ '\?'
                and o.content ~* '(☑|✅|\magendad|\mcancelad)') then 'equipe_confirmou'
      when (p.subject = 'Passagem marcada por outra pessoa' or p.detail like 'Observação do revisor:%') and exists (
             select 1 from bot_observations o where o.conversation_id = p.conversa and o.author = 'equipe'
                and o.created_at > p.created_at) then 'equipe_respondeu'
      when p.subject = 'Passagem marcada por outra pessoa' and p.created_at < now() - interval '1 day' then 'vencida'
      when p.subject = 'Bot errou em casos reais' and p.created_at < now() - interval '2 days' then 'vencida'
      when p.meta->>'template_key' = 'alerta_diagnostico_reserva' and exists (
             select 1 from trips v where v.id::text = p.meta->>'trip_id' and v.trip_date < v_hoje) then 'viagem_passou'
    end as motivo
    from p
  )
  update support_tickets s set status = 'resolvida', resolved_at = now(),
         meta = coalesce(s.meta, '{}'::jsonb) || jsonb_build_object('resolvida_por', r.motivo)
    from r where s.id = r.id and r.motivo is not null;
  get diagnostics v_n = row_count;
  return v_n;
end $f$;
revoke all on function public.fn_fechar_pendencias_da_equipe() from public, anon, authenticated;

select cron.schedule('fechar-pendencias-da-equipe', '*/10 * * * *', 'select public.fn_fechar_pendencias_da_equipe();');
