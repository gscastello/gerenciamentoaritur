-- Teste 31: fila persistente de mensagens do Chatwoot (191, #831; cobertura #841): duplicata, reivindicar, tentativas, backoff,
-- dead-letter, recuperação de interrompidos e permissões. Dados sintéticos (chatwoot_message_id 990000xxx); o raise final desfaz tudo.
-- now() é fixo dentro da transação: o "passado" é simulado com update das datas da linha.
do $$
declare
  v_id uuid; v_id2 uuid; v_n int; v_ok boolean; v_tent int; v_proc jsonb;
begin
  -- 1) duplicata: o mesmo (message_id, evento) devolve a MESMA linha e não cria outra
  v_id := fn_fila_gravar(990000001, 'message_created', '{"x":1}'::jsonb);
  v_id2 := fn_fila_gravar(990000001, 'message_created', '{"x":2}'::jsonb);
  assert v_id is not null and v_id = v_id2, '1: reenvio do webhook devolve o mesmo id';
  assert (select count(*) from bot_fila_mensagens where chatwoot_message_id = 990000001) = 1, '1: uma linha só';
  assert (select payload from bot_fila_mensagens where id = v_id) = '{"x":1}'::jsonb, '1: payload original preservado';
  assert fn_fila_gravar(990000001, 'outro_evento', '{}'::jsonb) <> v_id, '1: outro evento é outra linha';

  -- 2) reivindicar: só a 1ª chamada leva (a 2ª concorrente vê "processando" recente e não leva); tentativas conta
  select count(*), max(tentativas) into v_n, v_tent from fn_fila_reivindicar(v_id);
  assert v_n = 1 and v_tent = 1, '2: 1ª reivindicação leva a linha com tentativas=1';
  select count(*) into v_n from fn_fila_reivindicar(v_id);
  assert v_n = 0, '2: 2ª reivindicação não leva';
  assert (select tentativas from bot_fila_mensagens where id = v_id) = 1, '2: tentativas não sobe sem reivindicar';

  -- 3) falha com próxima tentativa no futuro: volta a pendente mas NÃO está pronta; no passado (e com 1 min de idade) está
  perform fn_fila_falhar(v_id, 'erro de teste', 'pendente', now() + interval '10 minutes');
  update bot_fila_mensagens set criada_em = now() - interval '2 minutes' where id = v_id;
  assert (select status from bot_fila_mensagens where id = v_id) = 'pendente', '3: falha volta a pendente';
  assert not exists (select 1 from fn_fila_prontas(10) p where p = v_id), '3: backoff no futuro não está pronta';
  perform fn_fila_falhar(v_id, 'erro de teste', 'pendente', now() - interval '1 second');
  assert exists (select 1 from fn_fila_prontas(10) p where p = v_id), '3: backoff vencido está pronta';
  assert (select ultimo_erro from bot_fila_mensagens where id = v_id) = 'erro de teste', '3: último erro gravado';
  perform fn_fila_falhar(v_id, repeat('x', 900), 'pendente', null);
  assert length((select ultimo_erro from bot_fila_mensagens where id = v_id)) = 500, '3: erro cortado em 500';
  select tentativas into v_tent from fn_fila_reivindicar(v_id);
  assert v_tent = 2, '3: tentativa seguinte conta 2';

  -- 4) dead-letter: 'falhou' nunca volta em prontas nem é reivindicada, mesmo vencida e antiga
  perform fn_fila_falhar(v_id, 'desisti', 'falhou', null);
  update bot_fila_mensagens set criada_em = now() - interval '1 day', proxima_tentativa_em = now() - interval '1 day' where id = v_id;
  assert (select status from bot_fila_mensagens where id = v_id) = 'falhou', '4: dead-letter';
  assert not exists (select 1 from fn_fila_prontas(50) p where p = v_id), '4: dead-letter fora de prontas';
  select count(*) into v_n from fn_fila_reivindicar(v_id);
  assert v_n = 0, '4: dead-letter não é reivindicada';

  -- 5) interrompido: "processando" há mais de 5 min é reivindicado de novo; recente, não
  v_id2 := fn_fila_gravar(990000002, 'message_created', '{}'::jsonb);
  update bot_fila_mensagens set criada_em = now() - interval '1 hour' where id = v_id2;
  select count(*) into v_n from fn_fila_reivindicar(v_id2);
  assert v_n = 1, '5: reivindicou';
  update bot_fila_mensagens set iniciada_em = now() - interval '4 minutes' where id = v_id2;
  assert not exists (select 1 from fn_fila_prontas(50) p where p = v_id2), '5: processando recente não está pronta';
  select count(*) into v_n from fn_fila_reivindicar(v_id2);
  assert v_n = 0, '5: processando recente não é reivindicada';
  update bot_fila_mensagens set iniciada_em = now() - interval '6 minutes' where id = v_id2;
  assert exists (select 1 from fn_fila_prontas(50) p where p = v_id2), '5: processando preso está pronta';
  select tentativas into v_tent from fn_fila_reivindicar(v_id2);
  assert v_tent = 2, '5: recuperada com tentativas=2';

  -- 6) concluir: feita não volta nem é reivindicada; fila vazia de prontas não passa do limite
  perform fn_fila_concluir(v_id2);
  assert (select status from bot_fila_mensagens where id = v_id2) = 'feita' and (select ultimo_erro from bot_fila_mensagens where id = v_id2) is null, '6: feita';
  assert not exists (select 1 from fn_fila_prontas(50) p where p = v_id2), '6: feita fora de prontas';
  select count(*) into v_n from fn_fila_reivindicar(v_id2);
  assert v_n = 0, '6: feita não é reivindicada';
  insert into bot_fila_mensagens (chatwoot_message_id, payload, criada_em) select 990001000 + g, '{}', now() - interval '1 hour' from generate_series(1, 60) g;
  assert (select count(*) from fn_fila_prontas(500)) <= 50, '6: limite máximo 50';
  assert (select count(*) from fn_fila_prontas(0)) = 1, '6: limite mínimo 1';

  -- 7) permissões: só service_role executa as 5 funções; anon/authenticated nada na tabela
  v_ok := true;
  for v_proc in select to_jsonb(p.oid::regprocedure::text) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'fn\_fila\_%' loop
    v_ok := v_ok and not has_function_privilege('anon', (v_proc #>> '{}')::regprocedure, 'execute')
                 and not has_function_privilege('authenticated', (v_proc #>> '{}')::regprocedure, 'execute')
                 and has_function_privilege('service_role', (v_proc #>> '{}')::regprocedure, 'execute');
  end loop;
  assert v_ok, '7: só service_role executa fn_fila_*';
  assert (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'fn\_fila\_%') = 5, '7: as 5 funções existem';
  assert not has_table_privilege('anon', 'bot_fila_mensagens', 'select') and not has_table_privilege('authenticated', 'bot_fila_mensagens', 'select'), '7: sem leitura para anon/authenticated';
  assert not has_table_privilege('authenticated', 'bot_fila_mensagens', 'insert'), '7: sem escrita para authenticated';

  raise exception 'OK: fila de mensagens: duplicata, reivindicar, tentativas, backoff, dead-letter, recuperação de interrompidos e permissões';
end $$;
