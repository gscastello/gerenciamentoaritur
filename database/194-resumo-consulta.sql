-- Arquivo que faltava no repositório: fn_resumo_consulta já existe em produção (resumos na nuvem, 16/12; ver
-- docs/regras/bot.md e a memória "resumos-na-nuvem"). Só um select, sem ponto e vírgula, em transação só de leitura,
-- e só com o token da rotina 'resumo'. Idempotente: create or replace; os grants são os de produção.
create or replace function public.fn_resumo_consulta(p_token text, p_sql text) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' set statement_timeout to '15s' as $$
declare
  v jsonb;
begin
  if not public.fn_rotina_autorizada('resumo', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  if p_sql is null or length(p_sql) > 6000 or position(';' in p_sql) > 0
     or p_sql !~* '^\s*(select|with)\s' then
    raise exception 'consulta inválida: só um select, sem ponto e vírgula';
  end if;
  -- funções chamadas pelo select (security definer, pg_net) também não gravam
  set local transaction_read_only = on;
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (select * from (%s) q limit 500) t', p_sql
  ) into v;
  return v;
end $$;
grant execute on function public.fn_resumo_consulta(text, text) to anon, authenticated, service_role;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'resumo_ro') then
    grant execute on function public.fn_resumo_consulta(text, text) to resumo_ro;
  end if;
end $$;
