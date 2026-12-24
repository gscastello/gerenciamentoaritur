-- 202-conversas-do-assistente.sql — Arion, Fase 3 (#841), 5.6 "conversas anteriores" e 11 (retenção)
--
-- Guarda o texto da conversa da equipe com o Arion/Assistente (fala do usuário e resposta), INCLUINDO nomes de passageiros:
-- decisão do dono, é sistema interno da empresa. Retenção de 30 dias; cada usuário vê só as suas.
-- Escrita só pelas Edge Functions (service_role, com o usuário já verificado); leitura própria por RLS e pela RPC abaixo.
-- Sem update nem delete para authenticated/anon/service_role: a única remoção é a purga (função de dono + cron).
-- Aditiva e idempotente.

create table if not exists public.assistente_conversas (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references public.users(id),
  origem         text not null check (origem in ('web', 'voz')),
  correlation_id uuid not null,
  papel          text not null check (papel in ('usuario', 'arion')),
  texto          text not null check (char_length(texto) between 1 and 4000),
  criado_em      timestamptz not null default now()
);
create index if not exists idx_assistente_conversas_usuario on public.assistente_conversas (user_id, criado_em desc);
create index if not exists idx_assistente_conversas_criado on public.assistente_conversas (criado_em);

alter table public.assistente_conversas enable row level security;
drop policy if exists assistente_conversas_proprias on public.assistente_conversas;
create policy assistente_conversas_proprias on public.assistente_conversas
  for select to authenticated using (user_id = auth.uid());

-- o Supabase dá privilégios padrão a service_role em tabela nova: tira tudo e devolve só o que vale (lição da 193)
revoke all on public.assistente_conversas from anon, authenticated, public, service_role;
grant select on public.assistente_conversas to authenticated;
grant select, insert on public.assistente_conversas to service_role;

-- Purga: remove o que passou de 30 dias. Só o dono do banco (cron) executa.
create or replace function public.fn_purgar_assistente_conversas(p_dias int default 30)
returns int
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_n int;
begin
  delete from assistente_conversas where criado_em < now() - make_interval(days => greatest(coalesce(p_dias, 30), 1));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_purgar_assistente_conversas(int) from public, anon, authenticated, service_role;

do $$
begin
  perform cron.unschedule('assistente-conversas-purga') where exists (select 1 from cron.job where jobname = 'assistente-conversas-purga');
  perform cron.schedule('assistente-conversas-purga', '40 3 * * *', $job$ select public.fn_purgar_assistente_conversas(30) $job$);
end $$;

-- Só service_role; ator verificado como na 196 (fn_ator_efetivo). Só o PRÓPRIO usuário (admin também). Dias: 1 a 30; mensagens:
-- 1 a 200 (as mais recentes). Agrupa por dia (America/Sao_Paulo) e por correlation_id; dentro da conversa, em ordem.
create or replace function public.rpc_assistente_conversas(p_actor uuid, p_limite int default 200, p_dias int default 30)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_lim  int  := least(greatest(coalesce(p_limite, 200), 1), 200);
  v_dias int  := least(greatest(coalesce(p_dias, 30), 1), 30);
  v_dias_lista jsonb;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem pediu não foi identificado.');
  end if;
  with ms as (
    select id, correlation_id, origem, papel, texto, criado_em
      from assistente_conversas
     where user_id = v_ator and criado_em >= now() - make_interval(days => v_dias)
     order by criado_em desc, id desc limit v_lim
  ), convs as (
    select (min(criado_em) at time zone 'America/Sao_Paulo')::date as dia, correlation_id, min(origem) as origem,
           min(criado_em) as inicio,
           jsonb_agg(jsonb_build_object('papel', papel, 'texto', texto, 'criado_em', criado_em) order by criado_em, id) as mensagens
      from ms group by correlation_id
  ), dias as (
    select dia, jsonb_agg(jsonb_build_object('correlation_id', correlation_id, 'origem', origem, 'inicio', inicio, 'mensagens', mensagens)
                          order by inicio) as conversas
      from convs group by dia
  )
  select coalesce(jsonb_agg(jsonb_build_object('dia', dia, 'conversas', conversas) order by dia desc), '[]'::jsonb)
    into v_dias_lista from dias;
  return jsonb_build_object('success', true, 'limite', v_lim, 'dias', v_dias, 'por_dia', v_dias_lista);
end;
$$;
revoke all on function public.rpc_assistente_conversas(uuid, int, int) from public, anon, authenticated;
grant execute on function public.rpc_assistente_conversas(uuid, int, int) to service_role;
