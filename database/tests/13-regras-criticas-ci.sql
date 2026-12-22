-- Teste 13: regras críticas que valem em qualquer banco (CI e produção). Sem dados reais; o raise final desfaz tudo.
do $$
declare
  v_ruim text;
begin
  -- fn_variantes_telefone: com e sem o nono dígito, nada de lixo
  assert fn_variantes_telefone('98980000011') @> array['9880000011', '98980000011'] , '1: celular com nono dígito inclui a própria forma';
  assert fn_variantes_telefone('9880000011') @> array['98980000011'], '2: sem o nono dígito inclui a forma com 9';
  assert fn_variantes_telefone('+55 (98) 98000-0011') @> array['98980000011'], '3: máscara e 55 normalizam';

  -- fn_piloto_vale: com o piloto desligado, ninguém vale (nem número de teste inexistente)
  update settings set value = jsonb_set(coalesce(value, '{}'::jsonb), '{piloto}', '{"ligado": false, "teto_usd_dia": 1}'::jsonb)
   where key = 'bot_autonomia';
  assert fn_piloto_vale('98900000011') is not true, '4: piloto desligado não vale';

  -- anon não tem nenhum privilégio de tabela em public (AGENTS §6: tabela nova sem grant para anon)
  select string_agg(distinct table_name, ', ') into v_ruim
    from information_schema.role_table_grants
   where grantee = 'anon' and table_schema = 'public' and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE');
  assert v_ruim is null, '5: anon com escrita em: ' || coalesce(v_ruim, '');

  -- RPC de painel (security definer, executável por authenticated) confere o papel com fn_has_role
  select string_agg(p.proname, ', ') into v_ruim
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and p.proname like 'rpc\_%'
     and p.proname <> 'rpc_endereco_de_costume' -- a guarda (fn_has_role) está em fn_endereco_de_costume
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.prosrc not ilike '%fn_has_role%' and p.prosrc not ilike '%auth.uid()%';
  assert v_ruim is null, '6: RPC security definer sem fn_has_role/auth.uid: ' || coalesce(v_ruim, '');

  raise exception 'OK: variantes de telefone, piloto desligado, anon sem escrita e RPCs de painel com guarda de papel';
end $$;
