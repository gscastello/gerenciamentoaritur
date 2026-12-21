-- Auditoria M3: consulta em produção das funções security definer em public executáveis por anon/public achou 3:
-- fn_somente_leitura e fn_antes_do_pedido (concedidas de propósito ao anon pela 134: o PostgREST as chama antes de
-- cada pedido) e fn_aviso_para_o_celular, função de gatilho que ninguém precisa chamar pela API.
-- Gatilho não precisa de EXECUTE para disparar (mesmo padrão da 117).
revoke execute on function public.fn_aviso_para_o_celular() from public, anon, authenticated;

-- Trava: nenhuma função security definer em public fica executável por anon/public, salvo as duas da 134.
do $$
declare v_sobra text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_sobra
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and p.prokind = 'f'
     and p.proname not in ('fn_somente_leitura', 'fn_antes_do_pedido')
     and (has_function_privilege('anon', p.oid, 'execute')
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where a.grantee = 0 and a.privilege_type = 'EXECUTE'));
  if v_sobra is not null then
    raise exception 'função security definer executável por anon/public: %', v_sobra;
  end if;
  if not has_function_privilege('anon', 'public.fn_antes_do_pedido()', 'execute')
     or not has_function_privilege('anon', 'public.fn_somente_leitura()', 'execute') then
    raise exception 'login de demonstração (134) perdeu o EXECUTE do anon';
  end if;
end $$;
