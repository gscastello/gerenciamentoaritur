-- 173-auditor-de-reservas.sql — auditor de reservas na nuvem, v1 em SOMBRA
--
-- A rotina confere a reserva contra a conversa e só ANOTA: não muda reserva e não manda mensagem.
--  * auditoria_reservas: o que já foi conferido. Achado ('erro'/'duvida') vira bot_tarefas aguardando_humano.
--  * Chave própria no Vault ('rotina_auditor_token'); o created_at dela em rotinas_chaves é o início da
--    auditoria (reserva anterior não entra na fila). Trocar a chave: atualize o hash, não apague a linha.
--  * Disparo: só quando existirem os segredos 'auditor_routine_id' e 'auditor_fire_token' (o dono cria).
-- Prompt da rotina: docs/regras/auditor.md. Idempotente.

create table if not exists public.auditoria_reservas (
  reservation_id uuid primary key references public.reservations (id) on delete cascade,
  auditada_em timestamptz not null default now(),
  resultado text not null check (resultado in ('ok', 'erro', 'duvida')),
  achado text
);
alter table public.auditoria_reservas enable row level security;
revoke all on public.auditoria_reservas from anon, authenticated, public;
grant select on public.auditoria_reservas to authenticated;
grant all on public.auditoria_reservas to service_role;
drop policy if exists auditoria_reservas_select on public.auditoria_reservas;
create policy auditoria_reservas_select on public.auditoria_reservas for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));

alter table public.bot_tarefas drop constraint if exists bot_tarefas_tipo_check;
alter table public.bot_tarefas add constraint bot_tarefas_tipo_check
  check (tipo in ('lembrete_rodada', 'sentinela_rodada', 'revisor_rodada', 'reconciliar_operacao', 'mensagem_parada', 'rotina_sem_rodar', 'auditor'));

alter table public.rotinas_chaves add column if not exists ultimo_disparo timestamptz;

do $$
declare v_token text;
begin
  if not exists (select 1 from public.rotinas_chaves where nome = 'auditor') then
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    perform vault.create_secret(v_token, 'rotina_auditor_token', 'chave do auditor de reservas na nuvem');
    insert into public.rotinas_chaves (nome, hash) values ('auditor', encode(extensions.digest(v_token, 'sha256'), 'hex'));
  end if;
end $$;

-- o que está na vez: nova sem auditoria, ou revisor mexeu/duvidou depois da auditoria; conversa parada há
-- 10 min (ou viagem hoje)
create or replace function public.fn_auditor_pendentes()
returns table(reservation_id uuid, trip_date date, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.id, t.trip_date, r.created_at
  from reservations r
  join trips t on t.id = r.trip_id
  left join customers c on c.id = r.customer_id
  left join auditoria_reservas a on a.reservation_id = r.id
  where r.deleted_at is null
    and (
      (a.reservation_id is null and r.created_at >= (select k.created_at from rotinas_chaves k where k.nome = 'auditor'))
      or (a.reservation_id is not null and t.trip_date >= (now() at time zone 'America/Fortaleza')::date
          and exists (select 1 from revisoes_reservas v where v.customer_id = r.customer_id
                      and v.resultado in ('pendencia', 'corrigida') and v.revisado_em > a.auditada_em))
    )
    and (
      t.trip_date = (now() at time zone 'America/Fortaleza')::date
      or not exists (select 1 from whatsapp_conversations w
                     join bot_observations o on o.conversation_id = w.id
                     where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(c.phone)
                       and o.author in ('cliente', 'equipe', 'bot') and o.created_at > now() - interval '10 minutes')
    )
$$;
revoke all on function public.fn_auditor_pendentes() from public, anon, authenticated;

-- sem nome nem telefone do cadastro; número longo dentro da mensagem é mascarado
create or replace function public.fn_auditor_fila(p_token text, p_limite integer default 20)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  if not public.fn_rotina_autorizada('auditor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x.item order by x.trip_date, x.created_at), '[]'::jsonb) into v
  from (
    select p.trip_date, p.created_at, jsonb_build_object(
      'reservation_id', r.id, 'data', t.trip_date, 'sentido', t.direction, 'ponto', rp.name,
      'quantidade', r.quantity, 'tipo', r.type, 'bairro', r.pickup_neighborhood, 'detalhe', r.pickup_detail,
      'rua', r.street, 'desembarque', r.dropoff_location, 'status', r.status,
      'criada_em', to_char(r.created_at at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI'),
      'mensagens', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'quando', to_char(m.created_at at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI'),
                 'autor', m.author,
                 'texto', left(regexp_replace(m.content, '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 300)
               ) order by m.created_at), '[]'::jsonb)
        from (select o.created_at, o.author, o.content
              from whatsapp_conversations w
              join bot_observations o on o.conversation_id = w.id
              where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(c.phone)
                and o.author in ('cliente', 'equipe', 'bot')
              order by o.created_at desc limit 30) m)
    ) item
    from fn_auditor_pendentes() p
    join reservations r on r.id = p.reservation_id
    join trips t on t.id = r.trip_id
    left join route_points rp on rp.id = r.route_point_id
    left join customers c on c.id = r.customer_id
    order by p.trip_date, p.created_at
    limit greatest(1, least(coalesce(p_limite, 20), 50))
  ) x;
  return v;
end $$;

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
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.fn_auditor_fila(text, integer) from public;
revoke all on function public.fn_auditor_registrar(text, uuid, text, text) from public;
grant execute on function public.fn_auditor_fila(text, integer) to anon, authenticated, service_role;
grant execute on function public.fn_auditor_registrar(text, uuid, text, text) to anon, authenticated, service_role;

create or replace function public.fn_auditor_disparar()
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text; v_fire text;
begin
  select decrypted_secret into v_id from vault.decrypted_secrets where name = 'auditor_routine_id';
  select decrypted_secret into v_fire from vault.decrypted_secrets where name = 'auditor_fire_token';
  if v_id is null or v_fire is null or not exists (select 1 from fn_auditor_pendentes()) then
    return;
  end if;
  update rotinas_chaves set ultimo_disparo = now()
   where nome = 'auditor' and (ultimo_disparo is null or ultimo_disparo < now() - interval '14 minutes 30 seconds');
  if not found then
    return;
  end if;
  perform net.http_post(
    url := 'https://api.anthropic.com/v1/claude_code/routines/' || v_id || '/fire',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || v_fire,
      'anthropic-version', '2026-10-21',
      'anthropic-beta', 'experimental-cc-routine-2026-04-01'),
    body := '{}'::jsonb);
end $$;
revoke all on function public.fn_auditor_disparar() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('disparar-auditor') where exists (select 1 from cron.job where jobname = 'disparar-auditor');
  perform cron.schedule('disparar-auditor', '*/15 * * * *', 'select public.fn_auditor_disparar();');
end $$;
