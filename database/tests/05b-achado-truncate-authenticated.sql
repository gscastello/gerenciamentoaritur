-- Teste 05b: ACHADO (NÃO corrigido aqui: é produção). A role authenticated tem o privilégio TRUNCATE em tabelas do
-- schema public, inclusive reservations. RLS não protege TRUNCATE. O PostgREST/Supabase API não expõe TRUNCATE, então só
-- seria explorável por conexão direta ao Postgres com essa role; mesmo assim é privilégio a mais. Hoje FALHA com 'ACHADO: ...'.
-- Correção sugerida (migração, a cargo do dono): revoke truncate on all tables in schema public from anon, authenticated.
do $$
declare v_n int;
begin
  select count(*) into v_n from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'truncate');
  assert v_n = 0, format('ACHADO: authenticated tem TRUNCATE em %s tabelas de public (inclui reservations: %s)',
                         v_n, has_table_privilege('authenticated', 'public.reservations', 'truncate'));
  raise exception 'OK: nenhuma tabela de public aceita TRUNCATE de authenticated';
end $$;
