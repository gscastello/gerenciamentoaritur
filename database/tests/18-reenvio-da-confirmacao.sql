-- Teste 18: reenvio da confirmação (199): o bot tenta 3 vezes (1, 5, 15 min) antes de acionar a equipe; sem duplicar.
-- Exige as migrações 198 e 199. Dados sintéticos (chaves teste-18-*); o raise final desfaz tudo.
do $$
declare
  v_id uuid; v_id2 uuid; v_t bot_tarefas; v_n int; v_min numeric;
begin
  -- 1) agendar cria 'pendente' com a 1ª tentativa em ~1 min; repetir não duplica
  v_id := rpc_comunicacao_agendar('teste-18-a', '{"conversation_id":"c","texto":"Confirmado"}'::jsonb);
  assert v_id is not null, '1: criou';
  assert rpc_comunicacao_agendar('teste-18-a', '{}'::jsonb) is null, '1: repetir não cria outra';
  select * into v_t from bot_tarefas where id = v_id;
  assert v_t.estado = 'pendente' and v_t.max_tentativas = 3 and v_t.responsavel = 'bot', '1: estado: ' || v_t.estado;
  assert v_t.dados->>'texto' = 'Confirmado', '1: guarda o texto aprovado';

  -- 2) ainda não venceu: ninguém pega
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 0, '2: antes de 1 min não pega';

  -- 3) venceu: pega uma vez só (a 2ª varredura não vê, já está em execução)
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 1, '3: pegou';
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 0, '3: segunda varredura não pega de novo';

  -- 4) falhou na 1ª: espera ~5 min; sem pendência da equipe ainda
  v_t := rpc_comunicacao_resolver(v_id, 'falhou', 'envio falhou');
  v_min := extract(epoch from v_t.proxima_em - now()) / 60;
  assert v_t.estado = 'falhou' and v_t.tentativas = 1 and v_min between 4.5 and 5.1 and v_t.ticket_id is null, '4: 5 min: ' || v_min;
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 1, '4: pegou a 2ª';

  -- 5) falhou na 2ª: espera ~15 min
  v_t := rpc_comunicacao_resolver(v_id, 'falhou', 'envio falhou');
  v_min := extract(epoch from v_t.proxima_em - now()) / 60;
  assert v_t.tentativas = 2 and v_min between 14.5 and 15.1 and v_t.ticket_id is null, '5: 15 min: ' || v_min;
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 1, '5: pegou a 3ª';

  -- 6) falhou na 3ª: esgotou, vira pendência da equipe (gravidade alta), uma só; nunca mais pega
  v_t := rpc_comunicacao_resolver(v_id, 'falhou', 'envio falhou');
  assert v_t.estado = 'aguardando_humano' and v_t.gravidade = 'alta' and v_t.ticket_id is not null, '6: escalou: ' || v_t.estado;
  assert (rpc_comunicacao_resolver(v_id, 'falhou', 'de novo')).ticket_id = v_t.ticket_id, '6: idempotente';
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id;
  assert v_n = 0, '6: esgotada não volta';

  -- 7) entregue na 1ª tentativa: concluída, sem pendência; resolver de novo não muda nada
  v_id2 := rpc_comunicacao_agendar('teste-18-b', '{"texto":"Oi"}'::jsonb);
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id2;
  select count(*) into v_n from rpc_comunicacao_pegar(50) where id = v_id2;
  assert v_n = 1, '7: pegou';
  v_t := rpc_comunicacao_resolver(v_id2, 'entregue', 'reenviado');
  assert v_t.estado = 'concluida' and v_t.ticket_id is null and v_t.resultado->>'desfecho' = 'entregue', '7: concluída';
  assert (rpc_comunicacao_resolver(v_id2, 'falhou', 'x')).estado = 'concluida', '7: concluída não muda';

  raise exception 'OK: reenvio da confirmação em 3 tentativas e só então a equipe';
end $$;
