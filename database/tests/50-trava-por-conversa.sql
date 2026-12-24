-- Teste 50: trava (lease) por conversa para o agrupamento de mensagens (234, #841). Falha contra a 233 (a função não existe) e passa na 234.
-- O raise final desfaz tudo.
do $$
declare v_r jsonb;
begin
  assert not has_function_privilege('anon', 'public.fn_conversa_trava_pegar(text,text,integer)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_conversa_trava_soltar(text,text)', 'execute')
     and has_function_privilege('service_role', 'public.fn_conversa_trava_pegar(text,text,integer)', 'execute')
     and not has_table_privilege('anon', 'public.bot_conversa_trava', 'select'), 'grants';

  v_r := fn_conversa_trava_pegar('teste-50', 'proc-A', 60);
  assert (v_r ->> 'pegou')::boolean and v_r ->> 'dono' = 'proc-A', '1: A pega: ' || v_r::text;
  v_r := fn_conversa_trava_pegar('teste-50', 'proc-B', 60);
  assert not (v_r ->> 'pegou')::boolean and v_r ->> 'dono' = 'proc-A', '2: B não pega enquanto A segura: ' || v_r::text;
  v_r := fn_conversa_trava_pegar('teste-50-outra', 'proc-B', 60);
  assert (v_r ->> 'pegou')::boolean, '2: outra conversa é independente';

  -- idempotente e renova: o mesmo dono pegando de novo continua dono, com prazo novo
  update bot_conversa_trava set expira_em = now() + interval '6 seconds' where conversa = 'teste-50';
  v_r := fn_conversa_trava_pegar('teste-50', 'proc-A', 120);
  assert (v_r ->> 'pegou')::boolean and (select expira_em from bot_conversa_trava where conversa = 'teste-50') >= now() + interval '100 seconds', '3: renova: ' || v_r::text;
  assert (select count(*) from bot_conversa_trava where conversa = 'teste-50') = 1, '3: uma linha só';

  -- soltar: só o dono
  assert not fn_conversa_trava_soltar('teste-50', 'proc-B'), '4: B não solta a de A';
  assert (fn_conversa_trava_pegar('teste-50', 'proc-B', 60) ->> 'pegou')::boolean is false, '4: A segue dono';
  assert fn_conversa_trava_soltar('teste-50', 'proc-A'), '4: A solta';
  assert (fn_conversa_trava_pegar('teste-50', 'proc-B', 60) ->> 'pegou')::boolean, '4: B pega depois';

  -- expiração: processador que morreu não prende a conversa
  update bot_conversa_trava set expira_em = now() - interval '1 second' where conversa = 'teste-50';
  v_r := fn_conversa_trava_pegar('teste-50', 'proc-C', 60);
  assert (v_r ->> 'pegou')::boolean and v_r ->> 'dono' = 'proc-C', '5: expirada, C pega: ' || v_r::text;
  update bot_conversa_trava set expira_em = now() - interval '1 second' where conversa = 'teste-50';
  assert fn_conversa_trava_soltar('teste-50', 'qualquer'), '5: expirada qualquer um solta';

  -- ttl limitado (5..600) e entrada inválida
  perform fn_conversa_trava_pegar('teste-50-ttl', 'p', 0);
  assert (select expira_em - adquirida_em from bot_conversa_trava where conversa = 'teste-50-ttl') between interval '4 seconds' and interval '6 seconds', '6: ttl mínimo 5 s';
  perform fn_conversa_trava_pegar('teste-50-ttl2', 'p', 99999);
  assert (select expira_em - adquirida_em from bot_conversa_trava where conversa = 'teste-50-ttl2') between interval '599 seconds' and interval '601 seconds', '6: ttl máximo 600 s';
  assert fn_conversa_trava_pegar('', 'p') ->> 'erro' = 'DADOS_INVALIDOS' and fn_conversa_trava_pegar('x', null) ->> 'erro' = 'DADOS_INVALIDOS', '6: entrada inválida';

  raise exception 'OK: trava por conversa atômica, idempotente para o mesmo dono, com expiração e só para service_role';
end $$;
