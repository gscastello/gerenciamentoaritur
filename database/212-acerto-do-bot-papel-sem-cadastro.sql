-- 212 — rpc_bot_acerto: login sem cadastro em users não passa a guarda (Arion, #841, achado 4 / teste 07b).
-- Mesma troca da 167/168 (#727/#733) só nesta função, para o banco não depender de a 168 ter achado as 31 funções (ela é tolerada em
-- ambientes sem as RPCs do retrofit). `not fn_has_role(...)` vira `not coalesce(fn_has_role(...), false)`: NULL (login sem cadastro)
-- passa a ser barrado; admin e atendente seguem iguais. Reescreve a definição VIVA (assinatura, grants, mensagem e corpo idênticos).
-- Idempotente: se a guarda já trata NULL, não faz nada.
do $mig$
declare
  v_d text;
  v_novo text;
begin
  select pg_get_functiondef('public.rpc_bot_acerto(integer)'::regprocedure) into v_d;
  if v_d ~* 'coalesce\s*\(\s*(\(\s*select\s+)?(public\.)?fn_has_role' then
    return;
  end if;
  v_novo := regexp_replace(v_d, 'not (fn_has_role\(array\[[^\]]*\]::user_role\[\]\))', 'not coalesce(\1, false)', 'g');
  if length(v_novo) - length(v_d) <> 17 then
    raise exception 'Barreira inesperada em rpc_bot_acerto';
  end if;
  execute v_novo;
end
$mig$;
