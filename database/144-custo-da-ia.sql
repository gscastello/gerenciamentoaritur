-- =====================================================================
-- ROTA PIRAPEMAS — 144: CUSTO DA IA NA ABA SISTEMA (#566)
-- =====================================================================
-- Rodar depois de 01–143. Idempotente.
-- Pedido do dono (30/11): ver quanto a IA gasta por dia e ser avisado quando passar
-- do limite. O revisor (revisoes_reservas.custo) e o assistente (assistente_uso)
-- já gravavam o custo; ia_custos guarda o resto (Agendado, atendente, bairro pela
-- internet, comprovante, aprendizado), gravado pelas Edge Functions.
-- Limite do dia: settings.limite_custo_ia_dia (US$, padrão 3).
-- =====================================================================

create table if not exists public.ia_custos (
  id         uuid primary key default gen_random_uuid(),
  criado_em  timestamptz not null default now(),
  origem     text not null check (origem in ('agendado', 'atendente', 'bairro', 'comprovante', 'aprendizado')),
  modelo     text not null,
  custo_usd  numeric(10, 5) not null check (custo_usd >= 0)
);
create index if not exists idx_ia_custos_criado on public.ia_custos (criado_em);
alter table public.ia_custos enable row level security;
revoke all on public.ia_custos from anon, public, authenticated;

create or replace function public.fn_custo_da_ia(p_dias integer default 30)
returns jsonb language sql stable security definer set search_path = public as $$
  with dias as (select greatest(1, least(coalesce(p_dias, 30), 90)) n),
  hoje as (select (now() at time zone 'America/Fortaleza')::date d),
  tudo as (
    select (criado_em at time zone 'America/Fortaleza')::date dia, origem, custo_usd custo from ia_custos
    union all
    select (revisado_em at time zone 'America/Fortaleza')::date, 'revisor', coalesce(custo, 0) from revisoes_reservas
    union all
    select (created_at at time zone 'America/Fortaleza')::date, 'assistente', custo_usd from assistente_uso
  ),
  periodo as (
    select * from tudo where dia > (select d from hoje) - (select n from dias)
  ),
  por_origem as (
    select origem,
           round(sum(custo) filter (where dia = (select d from hoje)), 2) hoje,
           round(sum(custo), 2) periodo
    from periodo group by origem
  ),
  por_dia as (
    select dia, round(sum(custo), 2) custo from periodo group by dia
  )
  select jsonb_build_object(
    'success', true,
    'dias', (select n from dias),
    'hoje', coalesce((select sum(custo) from periodo where dia = (select d from hoje)), 0),
    'periodo', coalesce((select sum(custo) from periodo), 0),
    'limite_dia', coalesce((select (value #>> '{}')::numeric from settings where key = 'limite_custo_ia_dia'), 3),
    'por_origem', coalesce((select jsonb_agg(jsonb_build_object('origem', origem, 'hoje', coalesce(hoje, 0), 'periodo', periodo) order by periodo desc) from por_origem), '[]'::jsonb),
    'por_dia', coalesce((select jsonb_agg(jsonb_build_object('dia', dia, 'custo', custo) order by dia) from por_dia), '[]'::jsonb)
  )
$$;
revoke all on function public.fn_custo_da_ia(integer) from public, anon, authenticated;

create or replace function public.rpc_custo_da_ia(p_dias integer default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not fn_has_role(array['admin']::user_role[]) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  return fn_custo_da_ia(p_dias);
end
$$;
revoke all on function public.rpc_custo_da_ia(integer) from public, anon;
grant execute on function public.rpc_custo_da_ia(integer) to authenticated;

-- ---------------------------------------------------------------------
-- Travas
-- ---------------------------------------------------------------------
do $$
declare v jsonb;
begin
  v := fn_custo_da_ia(30);
  if not (v ? 'hoje' and v ? 'periodo' and v ? 'limite_dia' and v ? 'por_origem' and v ? 'por_dia') then
    raise exception 'fn_custo_da_ia sem os totais';
  end if;
  if (v->>'hoje')::numeric > (v->>'periodo')::numeric then
    raise exception 'custo de hoje maior que o do período';
  end if;
end $$;
