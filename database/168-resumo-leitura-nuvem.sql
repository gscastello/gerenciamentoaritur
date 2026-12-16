-- 168-resumo-leitura-nuvem.sql (issue #737)
--
-- As tarefas agendadas na nuvem (resumo da Volta e da Ida) só falam HTTPS: o Postgres direto é
-- recusado lá. Esta função deixa a rotina rodar `select` pelo PostgREST, com chave própria.
--
--  * Quem executa é o usuário `resumo_ro` (só leitura nas tabelas do resumo, sem escrita): a função
--    pertence a ele, então nem uma consulta maliciosa consegue gravar ou ler o resto.
--  * A chave fica no Vault (nome `rotina_resumo_token`); na tabela só o hash (igual à do revisor).
--  * Uma consulta só (sem ponto e vírgula), até 6000 caracteres, resposta limitada a 500 linhas e 15 s.
--
-- Pré-requisito: o usuário `resumo_ro` (login) com select nas tabelas do resumo — criado à mão no
-- painel; aqui só garantimos que existe e as concessões.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'resumo_ro') then
    create role resumo_ro nologin;
  end if;
end $$;

grant resumo_ro to postgres; -- precisa para passar a função ao dono resumo_ro
-- as políticas de segurança por linha chamam funções que ele não executa; sem escrita, então ignorar RLS é só leitura
alter role resumo_ro bypassrls;
grant usage on schema public to resumo_ro;
grant select on
  public.v_trip_occupancy, public.reservations, public.trips, public.customers, public.route_points,
  public.audit_logs, public.whatsapp_conversations, public.bot_observations, public.payments,
  public.reservation_drafts, public.bot_correcoes, public.bot_learnings, public.neighborhood_pricing,
  public.settings
to resumo_ro;

-- chave da rotina "resumo": gerada aqui, guardada no Vault; só o hash na tabela
do $$
declare v_token text;
begin
  if not exists (select 1 from public.rotinas_chaves where nome = 'resumo') then
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    perform vault.create_secret(v_token, 'rotina_resumo_token', 'chave do resumo diário na nuvem (#737)');
    insert into public.rotinas_chaves (nome, hash) values ('resumo', encode(extensions.digest(v_token, 'sha256'), 'hex'));
  end if;
end $$;

-- o dono da função precisa poder conferir a chave
grant execute on function public.fn_rotina_autorizada(text, text) to resumo_ro;

create or replace function public.fn_resumo_consulta(p_token text, p_sql text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
set statement_timeout = '15s'
as $$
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
  execute format(
    'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (select * from (%s) q limit 500) t', p_sql
  ) into v;
  return v;
end $$;

-- a função pertence ao usuário de leitura (um security definer nunca escreve além do que ele pode)
grant create on schema public to resumo_ro;
alter function public.fn_resumo_consulta(text, text) owner to resumo_ro;
revoke create on schema public from resumo_ro;

revoke all on function public.fn_resumo_consulta(text, text) from public;
grant execute on function public.fn_resumo_consulta(text, text) to anon, authenticated, service_role;

-- autoteste: chave errada e escrita falham; leitura funciona (desfaz tudo ao final)
do $$
declare v_tok text; r jsonb;
begin
  begin
    perform public.fn_resumo_consulta('chave errada', 'select 1');
    raise exception 'chave errada passou';
  exception when insufficient_privilege then null; end;

  select decrypted_secret into v_tok from vault.decrypted_secrets where name = 'rotina_resumo_token';
  r := public.fn_resumo_consulta(v_tok, 'select 1 as um');
  if r <> '[{"um": 1}]'::jsonb then raise exception 'leitura falhou: %', r; end if;

  begin
    perform public.fn_resumo_consulta(v_tok, 'select 1; select 2');
    raise exception 'ponto e vírgula passou';
  exception when others then
    if sqlerrm like 'ponto e vírgula passou' then raise; end if;
  end;
  begin
    perform public.fn_resumo_consulta(v_tok, 'with x as (delete from settings returning 1) select * from x');
    raise exception 'escrita passou';
  exception when others then
    if sqlerrm = 'escrita passou' then raise; end if;
  end;
  begin
    perform public.fn_resumo_consulta(v_tok, 'select * from rotinas_chaves');
    raise exception 'leu tabela fora da lista';
  exception when insufficient_privilege then null; end;
end $$;
