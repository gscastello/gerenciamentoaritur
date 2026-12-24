-- Teste 52: dados do pedido na operação do atendente (migração 236, #841). Dados sintéticos; o raise final desfaz tudo.
-- Falha antes da 236 (coluna dados não existe) e passa depois.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_conv uuid; v_op bot_operacoes; v_r jsonb; v_n int;
begin
  insert into whatsapp_conversations (phone) values ('98900005201') returning id into v_conv;

  -- a) grava só as chaves da lista; valor vem como "oficial" (informativo); chave estranha cai
  v_op := rpc_operacao_registrar('teste-52-a', v_conv, 'criar', null, 'em_execucao',
    jsonb_build_object('pedido', '{"quantity":1}'::jsonb, 'dados', jsonb_build_object('nome', 'Teste Sintetico Cinquenta', 'telefone', '98900005201',
      'data', '2099-06-10', 'sentido', 'ida', 'quantidade', 1, 'embarque', 'Rua Teste 1', 'valor_unitario_oficial', 50, 'intruso', 'x')));
  assert v_op.dados ->> 'nome' = 'Teste Sintetico Cinquenta' and (v_op.dados ->> 'valor_unitario_oficial')::numeric = 50, 'a: dados guardados';
  assert not (v_op.dados ? 'intruso'), 'a: chave fora da lista não entra';

  -- b) as chamadas seguintes (sem dados) não apagam; 'concluida' congela
  v_op := rpc_operacao_registrar('teste-52-a', v_conv, 'criar', null, 'falhou', '{"erro":"X"}'::jsonb);
  assert v_op.estado = 'falhou' and v_op.dados ->> 'telefone' = '98900005201', 'b: falhar mantém os dados';

  -- c) linha antiga/sem dados fica nula
  v_op := rpc_operacao_registrar('teste-52-b', v_conv, 'criar', null, 'falhou');
  assert v_op.dados is null, 'c: sem dados = nulo';

  -- d) leitura para retomada: papel, estado e acao
  v_r := rpc_operacao_dados_para_retomada(v_admin, (select id from bot_operacoes where chave = 'teste-52-a'));
  assert (v_r ->> 'ok')::boolean and v_r -> 'dados' ->> 'nome' = 'Teste Sintetico Cinquenta', 'd: admin lê os dados de operação que falhou: ' || v_r::text;
  v_r := rpc_operacao_dados_para_retomada(gen_random_uuid(), (select id from bot_operacoes where chave = 'teste-52-a'));
  assert not (v_r ->> 'ok')::boolean and v_r ->> 'motivo' = 'PAPEL', 'd: quem não é da equipe não lê';
  v_op := rpc_operacao_registrar('teste-52-c', v_conv, 'criar', null, 'em_execucao', '{"dados":{"nome":"Teste Sintetico"}}'::jsonb);
  v_r := rpc_operacao_dados_para_retomada(v_admin, v_op.id);
  assert not (v_r ->> 'ok')::boolean and v_r ->> 'motivo' = 'ESTADO', 'd: em execução não se retoma';
  v_op := rpc_operacao_registrar('teste-52-d', v_conv, 'cancelar', null, 'falhou');
  v_r := rpc_operacao_dados_para_retomada(v_admin, v_op.id);
  assert not (v_r ->> 'ok')::boolean and v_r ->> 'motivo' = 'NAO_RETOMAVEL', 'd: só criar se retoma';

  -- e) sem acesso de anon/authenticated às funções novas
  assert not has_function_privilege('anon', 'public.rpc_operacao_dados_para_retomada(uuid, uuid)', 'execute'), 'e: anon sem execute';
  assert not has_function_privilege('authenticated', 'public.rpc_operacao_dados_para_retomada(uuid, uuid)', 'execute'), 'e: authenticated sem execute';
  assert not has_function_privilege('service_role', 'public.fn_operacoes_apagar_dados_pessoais(int)', 'execute'), 'e: apagamento só do dono do banco';
  assert not has_table_privilege('anon', 'public.bot_operacoes', 'select'), 'e: anon sem acesso à tabela';

  -- f) retenção: só a parte pessoal some, o registro estrutural fica
  update bot_operacoes set criado_em = now() - interval '91 days' where chave = 'teste-52-a';
  v_n := fn_operacoes_apagar_dados_pessoais(90);
  assert v_n >= 1, 'f: apagou ao menos a antiga';
  select * into v_op from bot_operacoes where chave = 'teste-52-a';
  assert v_op.dados is null and v_op.dados_apagados_em is not null and v_op.estado = 'falhou' and v_op.pedido is not null, 'f: só dados some';
  assert (select dados is not null from bot_operacoes where chave = 'teste-52-c'), 'f: a recente fica';
  v_op := rpc_operacao_registrar('teste-52-a', v_conv, 'criar', null, 'falhou', '{"dados":{"nome":"Volta"}}'::jsonb);
  assert v_op.dados is null, 'f: depois de apagado, não volta';

  raise exception 'OK: dados da operação do atendente' using errcode = 'P0001';
end $$;
