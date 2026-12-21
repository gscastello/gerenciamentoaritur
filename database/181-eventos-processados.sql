-- 181-eventos-processados.sql — marca da equipe já tratada não roda de novo no reenvio do webhook (#803).
-- Idempotente. A retenção entra na rotina diária de 180 dias (176); só a chave técnica é apagada.
create table if not exists public.bot_eventos_processados (
  chave text primary key,
  processado_em timestamptz not null default now()
);
alter table public.bot_eventos_processados enable row level security;
revoke all on public.bot_eventos_processados from public, anon, authenticated;
grant select, insert, update on public.bot_eventos_processados to service_role;

do $mig$
declare
  v text := replace(pg_get_functiondef('public.fn_bot_anonimizar_antigos(integer)'::regprocedure), E'\r', '');
begin
  if position('bot_eventos_processados' in v) = 0 then
    if position(E'\n  return jsonb_build_object(' in v) = 0 then
      raise exception '181: trecho não encontrado em fn_bot_anonimizar_antigos';
    end if;
    execute replace(v, E'\n  return jsonb_build_object(',
      E'\n  delete from bot_eventos_processados where processado_em < v_limite;\n\n  return jsonb_build_object(');
  end if;
end
$mig$;
