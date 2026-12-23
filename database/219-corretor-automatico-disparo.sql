-- 219-corretor-automatico-disparo.sql — Corretor automático de reservas (#841), parte 3: disparo da rotina
-- NÃO aplicada em produção. Projeto: docs/arion-evolucao/corretor-automatico.md (§1). Requer a 217. Padrão da 173.
--
--   * fn_corretor_disparar(): só dispara se existem os segredos 'corretor_routine_id' e 'corretor_fire_token' (o dono cria no
--     Vault), settings.corretor.ligado, fila não vazia, intervalo mínimo (30 min; 10 min com viagem de hoje ou amanhã na fila)
--     e orçamento do plano (disparos_dia / disparos_semana). Sem segredo ou sem fila: não faz nada e não registra disparo.
--   * corretor_disparos: um registro por disparo (conta o orçamento; sem acesso de anon/authenticated).
--   * cron 'disparar-corretor' a cada 15 minutos.
-- Fica para depois (§5 e §7): cron de consolidação (casos e propostas de lição) e relatório diário das 07:40. Idempotente.

create table if not exists public.corretor_disparos (
  id bigserial primary key,
  em timestamptz not null default now()
);
create index if not exists idx_corretor_disparos_em on public.corretor_disparos (em desc);
alter table public.corretor_disparos enable row level security;
revoke all on public.corretor_disparos from anon, authenticated, public;
revoke all on sequence public.corretor_disparos_id_seq from anon, authenticated, public;
grant select, insert on public.corretor_disparos to service_role;
grant usage on sequence public.corretor_disparos_id_seq to service_role;

-- devolve o motivo de não disparar, ou 'disparou'. Chamada pelo cron (postgres) e testável sem rede.
create or replace function public.fn_corretor_disparar()
returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_id text; v_fire text; v_cfg jsonb := fn_corretor_cfg(); v_urgente boolean; v_min interval;
  v_dia integer; v_semana integer;
begin
  select decrypted_secret into v_id from vault.decrypted_secrets where name = 'corretor_routine_id';
  select decrypted_secret into v_fire from vault.decrypted_secrets where name = 'corretor_fire_token';
  if v_id is null or v_fire is null then return 'sem_segredos'; end if;
  if not coalesce((v_cfg ->> 'ligado')::boolean, true) then return 'desligado'; end if;
  if not exists (select 1 from fn_corretor_pendentes()) then return 'sem_fila'; end if;

  select count(*) filter (where (em at time zone 'America/Fortaleza')::date = (now() at time zone 'America/Fortaleza')::date),
         count(*) filter (where em > now() - interval '7 days')
    into v_dia, v_semana from corretor_disparos;
  if v_dia >= coalesce((v_cfg ->> 'disparos_dia')::int, 16) or v_semana >= coalesce((v_cfg ->> 'disparos_semana')::int, 80) then
    return 'orcamento_do_plano';
  end if;

  select exists (select 1 from fn_corretor_pendentes() p
                  where p.trip_date <= (now() at time zone 'America/Fortaleza')::date + 1) into v_urgente;
  v_min := case when v_urgente then interval '10 minutes' else interval '30 minutes' end;
  update rotinas_chaves set ultimo_disparo = now()
   where nome = 'corretor' and (ultimo_disparo is null or ultimo_disparo < now() - v_min + interval '30 seconds');
  if not found then return 'intervalo_minimo'; end if;

  insert into corretor_disparos default values;
  perform net.http_post(
    url := 'https://api.anthropic.com/v1/claude_code/routines/' || v_id || '/fire',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Bearer ' || v_fire,
      'anthropic-version', '2026-10-21',
      'anthropic-beta', 'experimental-cc-routine-2026-04-01'),
    body := '{}'::jsonb);
  return 'disparou';
end $$;
revoke all on function public.fn_corretor_disparar() from public, anon, authenticated;
grant execute on function public.fn_corretor_disparar() to service_role;

do $$
begin
  perform cron.unschedule('disparar-corretor') where exists (select 1 from cron.job where jobname = 'disparar-corretor');
  perform cron.schedule('disparar-corretor', '*/15 * * * *', 'select public.fn_corretor_disparar();');
end $$;
