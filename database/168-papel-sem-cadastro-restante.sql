-- #733: continuação da 167 (#727). fn_has_role devolve NULL para quem tem login mas não está em users;
-- `not NULL` é NULL e o `if` de barreira não disparava. Troca SOMENTE a condição por
-- `not coalesce(fn_has_role(...), false)` (e `not coalesce((select fn_has_role(...)), false)`).
-- Reescreve a definição VIVA (pg_get_functiondef), então assinatura, retorno, security definer,
-- search_path, mensagem de erro e corpo ficam idênticos; grants não mudam (create or replace).
-- Idempotente: função que já trata NULL é pulada. Quem é admin/financeiro: comportamento igual.
-- Funções (31): rpc_bot_acerto, rpc_custo_da_ia, rpc_definir_aviso_no_celular,
-- rpc_equivalencia_de_lugar_salvar, rpc_equivalencias_de_lugar, rpc_fechamento_do_mes,
-- rpc_generate_backup, rpc_lancar_movimento, rpc_ligar_aparelho, rpc_numeros_do_financeiro,
-- rpc_quitar_vencimento, rpc_register_financial_adjustment, rpc_run_recurring_expenses,
-- rpc_run_reservation_diagnostics, rpc_salvar_lista_desembarque, rpc_set_reservation_quantity,
-- rpc_set_user_active, rpc_soft_delete_{customer,driver,dropoff_area,expense_category,
-- financial_entry,fuel_record,maintenance,recurring_template,route_point,user,vehicle},
-- rpc_upsert_dropoff_area, rpc_upsert_expense_category, rpc_upsert_neighborhood_price.
-- rpc_reorder_dropoff e rpc_set_dropoff já fazem coalesce(v_ok, false): não mexem.

do $mig$
declare
  r record;
  v_novo text;
  v_n int := 0;
begin
  for r in
    select p.oid::regprocedure::text as sig, pg_get_functiondef(p.oid) as d
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = any(array[
         'rpc_bot_acerto','rpc_custo_da_ia','rpc_definir_aviso_no_celular','rpc_equivalencia_de_lugar_salvar',
         'rpc_equivalencias_de_lugar','rpc_fechamento_do_mes','rpc_generate_backup','rpc_lancar_movimento',
         'rpc_ligar_aparelho','rpc_numeros_do_financeiro','rpc_quitar_vencimento','rpc_register_financial_adjustment',
         'rpc_run_recurring_expenses','rpc_run_reservation_diagnostics','rpc_salvar_lista_desembarque',
         'rpc_set_reservation_quantity','rpc_set_user_active','rpc_soft_delete_customer','rpc_soft_delete_driver',
         'rpc_soft_delete_dropoff_area','rpc_soft_delete_expense_category','rpc_soft_delete_financial_entry',
         'rpc_soft_delete_fuel_record','rpc_soft_delete_maintenance','rpc_soft_delete_recurring_template',
         'rpc_soft_delete_route_point','rpc_soft_delete_user','rpc_soft_delete_vehicle','rpc_upsert_dropoff_area',
         'rpc_upsert_expense_category','rpc_upsert_neighborhood_price'])
       and p.prosrc !~* 'coalesce\s*\(\s*(\(\s*select\s+)?(public\.)?fn_has_role'
  loop
    v_novo := regexp_replace(
                regexp_replace(r.d,
                  'not \(select (fn_has_role\(array\[[^\]]*\]::user_role\[\]\))\)',
                  'not coalesce((select \1), false)', 'g'),
                'not (fn_has_role\(array\[[^\]]*\]::user_role\[\]\))',
                'not coalesce(\1, false)', 'g');
    -- uma única barreira trocada (+17 caracteres) e nada mais
    if length(v_novo) - length(r.d) <> 17 then
      raise exception 'Barreira inesperada em %', r.sig;
    end if;
    execute v_novo;
    v_n := v_n + 1;
  end loop;
  if v_n <> 31 then
    raise exception 'Esperava 31 funções, reescreveu %', v_n;
  end if;
end
$mig$;
