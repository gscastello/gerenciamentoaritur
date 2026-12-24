-- Teste 19: achados da revisão adversarial da Fase 1 (#841): pagamento sem valor, duplicata por duas propostas, quantidade sem preço,
-- escalada do reenvio e texto que não fica na tarefa. Exige 196, 199 e 200. Dados sintéticos (98900001901..., 2099); o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_args jsonb; v_p jsonb; v_r jsonb; v_res uuid; v_res2 uuid; v_pid uuid; v_id uuid; v_t bot_tarefas; v_pay payments; v_n int;
  v_a uuid; v_b uuid;
begin
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values
    ('2099-06-20', 'ida', v_veic, 10, 'agendada', now()), ('2099-06-21', 'ida', v_veic, 10, 'agendada', now());
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;

  -- 1) marcar pago sem valor grava o total da reserva (50 x 2 = 100), nunca R$ 0
  v_args := jsonb_build_object('p_trip_date', '2099-06-20', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Dezenove A',
    'p_customer_phone', '98900001901', 'p_type', 'passagem', 'p_quantity', 2, 'p_unit_price', 50, 'p_payment_method', 'pix');
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'criar', v_args, 'Criar A', null, null, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  assert (v_r->>'success')::boolean, '1: criar: ' || v_r::text;
  v_res := (v_r->>'reserva_id')::uuid;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'mudar', '{"move":null,"edit":{"p_paid":{"paid":true,"method":"pix"}}}'::jsonb,
                               'Marcar pago', v_res, null, null, null, gen_random_uuid());
  assert (v_p->>'success')::boolean, '1: propor pago: ' || v_p::text;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r->>'success')::boolean, '1: pago: ' || v_r::text;
  select * into v_pay from payments where reservation_id = v_res and deleted_at is null;
  assert v_pay.status = 'pago' and v_pay.amount = 100, '1: pagamento de 100, veio ' || coalesce(v_pay.amount::text, 'nada');

  -- 2) reserva SEM preço: não há valor para o pagamento; a proposta falha (PAGAMENTO_SEM_VALOR) e nada é gravado
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'criar', (v_args - 'p_unit_price') || '{"p_customer_phone":"98900001902","p_customer_name":"Teste Sintetico Dezenove B"}'::jsonb,
                               'Criar B sem preço', null, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r->>'success')::boolean, '2: criar sem preço: ' || v_r::text;
  v_res2 := (v_r->>'reserva_id')::uuid;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'mudar', '{"move":null,"edit":{"p_paid":{"paid":true}}}'::jsonb, 'Pago sem preço', v_res2, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert not (v_r->>'success')::boolean and v_r->>'codigo' = 'PAGAMENTO_SEM_VALOR', '2: deveria recusar: ' || v_r::text;
  assert not exists (select 1 from payments where reservation_id = v_res2), '2: nenhum pagamento de R$ 0';

  -- 3) mudar a quantidade de reserva sem preço: total continua nulo (200); com preço, preço x quantidade
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'mudar', '{"move":null,"edit":{"p_quantity":3}}'::jsonb, 'Quantidade 3', v_res2, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (v_r->>'success')::boolean, '3: quantidade: ' || v_r::text;
  assert (select quantity = 3 and unit_price is null and total_price is null from reservations where id = v_res2), '3: sem preço o total fica nulo';
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'mudar', '{"move":null,"edit":{"p_quantity":3}}'::jsonb, 'Quantidade 3 com preço', v_res, null, null, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, null);
  assert (select total_price = 150 from reservations where id = v_res), '3: com preço, 50 x 3';

  -- 4) duas propostas de criação para o mesmo passageiro (a 2ª com o telefone sem o nono dígito): só a 1ª cria
  v_args := jsonb_build_object('p_trip_date', '2099-06-21', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Dezenove C',
    'p_customer_phone', '98988881903', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'criar', v_args, 'Criar C 1', null, null, 50, null, gen_random_uuid());
  v_a := (v_p->>'proposta_id')::uuid;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'criar', v_args || '{"p_customer_phone":"9888881903"}'::jsonb, 'Criar C 2', null, null, 50, null, gen_random_uuid());
  v_b := (v_p->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_a, 'confirmar', v_admin, 50);
  assert (v_r->>'success')::boolean, '4: a 1ª cria: ' || v_r::text;
  v_r := rpc_assistente_decidir(v_b, 'confirmar', v_admin, 50);
  assert not (v_r->>'success')::boolean and v_r->>'codigo' = 'RESERVA_DUPLICADA', '4: a 2ª é duplicata: ' || v_r::text;
  select count(*) into v_n from reservations r join customers c on c.id = r.customer_id
   where r.trip_id = (select id from trips where trip_date = '2099-06-21' and direction = 'ida') and c.name = 'Teste Sintetico Dezenove C';
  assert v_n = 1, '4: uma reserva só, veio ' || v_n;
  -- 4b) com permitir_duplicada explícito (compra adicional de propósito) passa
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'criar', v_args || '{"p_extra_data":{"permitir_duplicada":"true"}}'::jsonb, 'Criar C 3', null, null, 50, null, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 50);
  assert (v_r->>'success')::boolean, '4b: permitir_duplicada passa: ' || v_r::text;

  -- 5) nova proposta do mesmo tipo e do mesmo alvo com p_substituir: a antiga pendente é substituída
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'cancelar', '{}'::jsonb, 'Cancelar 1', v_res, null, null, null, gen_random_uuid());
  v_a := (v_p->>'proposta_id')::uuid;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-19', 'cancelar', '{}'::jsonb, 'Cancelar 2', v_res, null, null, null, gen_random_uuid(), 10, true);
  assert (select estado from assistente_propostas where id = v_a) = 'substituida', '5: a antiga foi substituída';
  assert (select estado from assistente_propostas where id = (v_p->>'proposta_id')::uuid) = 'aguardando', '5: a nova aguarda';
  reset role;

  -- 6) reenvio: o texto aprovado sai da tarefa ao concluir, dispensar ou escalar; escalar abre pendência da equipe
  v_id := rpc_comunicacao_agendar('teste-19-a', '{"conversation_id":"c","texto":"Confirmado 98900001901"}'::jsonb);
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  perform rpc_comunicacao_pegar(50);
  assert (select dados ? 'texto' from bot_tarefas where id = v_id), '6: com a tarefa aberta o texto fica (é o que será reenviado)';
  v_t := rpc_comunicacao_resolver(v_id, 'falhou', 'envio falhou');
  assert v_t.dados ? 'texto', '6: falha com tentativas sobrando guarda o texto';
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  perform rpc_comunicacao_pegar(50);
  v_t := rpc_comunicacao_resolver(v_id, 'entregue', 'reenviado');
  assert v_t.estado = 'concluida' and not (v_t.dados ? 'texto') and v_t.dados->>'conversation_id' = 'c', '6: entregue sem texto';

  v_id := rpc_comunicacao_agendar('teste-19-b', '{"conversation_id":"c","texto":"Confirmado"}'::jsonb);
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  perform rpc_comunicacao_pegar(50);
  v_t := rpc_comunicacao_resolver(v_id, 'dispensada', 'sem_texto');
  assert v_t.estado = 'concluida' and not (v_t.dados ? 'texto'), '6: dispensada sem texto';

  v_id := rpc_comunicacao_agendar('teste-19-c', '{"conversation_id":"c","texto":"Confirmado"}'::jsonb);
  update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
  perform rpc_comunicacao_pegar(50);
  v_t := rpc_comunicacao_resolver(v_id, 'escalar', 'bot_nao_pode_agir');
  assert v_t.estado = 'aguardando_humano' and v_t.ticket_id is not null and v_t.gravidade = 'alta' and not (v_t.dados ? 'texto'),
    '6: escalar vai para a equipe sem o texto: ' || v_t.estado;
  assert (rpc_comunicacao_resolver(v_id, 'escalar', 'de novo')).ticket_id = v_t.ticket_id, '6: escalar repetido não duplica';

  v_id := rpc_comunicacao_agendar('teste-19-d', '{"conversation_id":"c","texto":"Confirmado"}'::jsonb);
  for i in 1..3 loop
    update bot_tarefas set proxima_em = now() - interval '1 second' where id = v_id;
    perform rpc_comunicacao_pegar(50);
    v_t := rpc_comunicacao_resolver(v_id, 'falhou', 'envio falhou');
  end loop;
  assert v_t.estado = 'aguardando_humano' and not (v_t.dados ? 'texto'), '6: esgotou: equipe e sem texto';

  raise exception 'OK: pagamento com valor, duplicata por duas propostas, quantidade sem preço, escalada e texto removido';
end $$;
