-- Teste 15: exceção de preço (migração 194, #841). Atendente pede, só admin aprova; valor dito no chat nunca vira preço sozinho.
-- Dados sintéticos (telefones 98900015xx, viagem em 2099); o raise final desfaz tudo. Rode DEPOIS de aplicar 193-196.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_aten  uuid;
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_args  jsonb;
  v_p jsonb; v_pid uuid; v_ex jsonb; v_exid uuid; v_r jsonb;
begin
  select id into v_aten from users where id <> v_admin and active and deleted_at is null and not somente_leitura order by created_at limit 1;
  if v_aten is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-15@example.invalid') returning id into v_aten;
    if not exists (select 1 from users where id = v_aten) then
      insert into users (id, name, role) values (v_aten, 'Teste Sintetico Atendente', 'atendente');
    end if;
  end if;
  update users set role = 'atendente' where id = v_aten;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-06-10', 'ida', v_veic, 10, 'agendada', now());
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_args := jsonb_build_object('p_trip_date', '2099-06-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico Quinze',
    'p_customer_phone', '98900001501', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 80, 'p_payment_method', 'dinheiro');

  -- proposta do atendente com valor (80) diferente do oficial (100)
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args, 'Criar com desconto', null, null, 100, 80, gen_random_uuid());
  reset role;
  assert (v_p->>'success')::boolean, '1: atendente propõe: ' || v_p::text;
  v_pid := (v_p->>'proposta_id')::uuid;

  -- 1) pedidos inválidos
  set local role service_role;
  assert (rpc_solicitar_excecao_preco(v_pid, 80, 'ok', v_aten))->>'codigo' = 'JUSTIFICATIVA_CURTA', '1: justificativa curta';
  assert (rpc_solicitar_excecao_preco(v_pid, 70, 'Desconto combinado', v_aten))->>'codigo' = 'VALOR_DIFERENTE_DA_PROPOSTA', '1: valor ≠ proposta';
  assert (rpc_solicitar_excecao_preco(v_pid, 80, 'Desconto combinado', v_admin))->>'codigo' = 'PROPOSTA_DE_OUTRO', '1: exceção de proposta alheia';
  reset role;
  assert not exists (select 1 from excecoes_de_preco where proposta_id = v_pid), '1: nada gravado pelos pedidos inválidos';

  -- 2) pedido válido e repetido (devolve o mesmo)
  set local role service_role;
  v_ex := rpc_solicitar_excecao_preco(v_pid, 80, 'Desconto combinado com a direção', v_aten);
  v_r := rpc_solicitar_excecao_preco(v_pid, 80, 'Desconto combinado com a direção', v_aten);
  reset role;
  v_exid := (v_ex->>'excecao_id')::uuid;
  assert (v_ex->>'success')::boolean and not (v_ex->>'replay')::boolean and v_ex->>'estado' = 'pendente', '2: pedido: ' || v_ex::text;
  assert (v_r->>'replay')::boolean and v_r->>'excecao_id' = v_ex->>'excecao_id', '2: repetir devolve o mesmo';
  assert exists (select 1 from excecoes_de_preco where id = v_exid and valor_oficial = 100 and valor_solicitado = 80 and created_by = v_aten),
    '2: valores e autor gravados';
  assert exists (select 1 from assistente_propostas where id = v_pid and excecao_preco_id = v_exid), '2: proposta ligada à exceção';

  -- 3) pendente não basta; atendente não aprova
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_aten, 100);
  reset role;
  assert v_r->>'codigo' = 'PRECO_SEM_AUTORIZACAO', '3: pendente não autoriza: ' || v_r::text;
  set local role service_role;
  v_r := rpc_decidir_excecao_preco(v_exid, true, v_aten);
  reset role;
  assert v_r->>'codigo' = 'SEM_PERMISSAO' and (select estado from excecoes_de_preco where id = v_exid) = 'pendente', '3: atendente não aprova: ' || v_r::text;

  -- 4) admin aprova (a decisão fica registrada e auditada); decidir de novo é replay; mudar de ideia depois não vale
  set local role service_role;
  v_r := rpc_decidir_excecao_preco(v_exid, true, v_admin);
  reset role;
  assert (v_r->>'success')::boolean and v_r->>'estado' = 'aprovada', '4: ' || v_r::text;
  assert exists (select 1 from excecoes_de_preco where id = v_exid and estado = 'aprovada' and decidida_por = v_admin and decidida_em is not null),
    '4: quem aprovou e quando';
  assert (select count(*) from audit_logs where entity_table = 'excecoes_de_preco' and entity_id = v_exid) >= 2, '4: auditoria (pedido e decisão)';
  set local role service_role;
  v_r := rpc_decidir_excecao_preco(v_exid, true, v_admin);
  assert (v_r->>'replay')::boolean and (v_r->>'success')::boolean, '4: aprovar de novo é replay';
  v_r := rpc_decidir_excecao_preco(v_exid, false, v_admin);
  reset role;
  assert not (v_r->>'success')::boolean and (select estado from excecoes_de_preco where id = v_exid) = 'aprovada', '4: decidida não muda: ' || v_r::text;
  begin
    update excecoes_de_preco set estado = 'recusada' where id = v_exid;
    raise exception 'FALHOU: exceção aprovada mudou para recusada';
  exception when check_violation then null;
  end;
  begin
    update excecoes_de_preco set valor_solicitado = 1 where id = v_exid;
    raise exception 'FALHOU: valor da exceção mudou';
  exception when check_violation then null;
  end;

  -- 5) com a exceção aprovada a proposta do atendente executa com o valor aprovado, e só ele
  set local role service_role;
  v_r := rpc_assistente_decidir(v_pid, 'confirmar', v_aten, 100);
  reset role;
  assert (v_r->>'success')::boolean, '5: ' || v_r::text;
  assert (select unit_price from reservations where id = (v_r->>'reserva_id')::uuid) = 80, '5: gravou o valor aprovado';
  assert exists (select 1 from bot_operacoes where id = (v_r->>'operacao_id')::uuid and pedido_por = v_aten and confirmado_por = v_aten),
    '5: operação registra quem pediu e confirmou';

  -- 6) a exceção vale para ESTA proposta e estes valores: outra proposta com o mesmo valor não a usa
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001502"}'::jsonb, 'Outra', null, null, 100, 80, gen_random_uuid());
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_aten, 100);
  reset role;
  assert v_r->>'codigo' = 'PRECO_SEM_AUTORIZACAO', '6: exceção não é reaproveitada: ' || v_r::text;

  -- 7) valor igual ao da tabela não precisa de exceção; aprovar exceção de proposta encerrada é recusado
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001503","p_unit_price":100}'::jsonb,
                               'Preço da tabela', null, null, 100, null, gen_random_uuid());
  v_r := rpc_solicitar_excecao_preco((v_p->>'proposta_id')::uuid, 100, 'Sem necessidade nenhuma', v_aten);
  reset role;
  assert v_r->>'codigo' = 'SEM_EXCECAO_NECESSARIA', '7: ' || v_r::text;
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001504"}'::jsonb, 'Vai recusar', null, null, 100, 80, gen_random_uuid());
  v_ex := rpc_solicitar_excecao_preco((v_p->>'proposta_id')::uuid, 80, 'Desconto de teste', v_aten);
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'recusar', v_aten, null);
  v_r := rpc_decidir_excecao_preco((v_ex->>'excecao_id')::uuid, true, v_admin);
  reset role;
  assert v_r->>'codigo' = 'PROPOSTA_ENCERRADA', '7: aprovar para proposta recusada: ' || v_r::text;

  -- 9) a exceção é ligada à proposta (proposta_id) e o vínculo só vai de nulo para um valor
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001505"}'::jsonb, 'Exceção emprestada', null, null, 100, 80, gen_random_uuid());
  reset role;
  update assistente_propostas set excecao_preco_id = v_exid where id = (v_p->>'proposta_id')::uuid;   -- nulo -> valor: o gatilho deixa; o executor confere
  set local role service_role;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_aten, 100);
  reset role;
  assert v_r->>'codigo' = 'PRECO_SEM_AUTORIZACAO', '9: exceção aprovada de outra proposta não vale: ' || v_r::text;
  set local role service_role;
  v_p := rpc_assistente_propor(v_aten, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001506"}'::jsonb, 'Trocar vínculo', null, null, 100, 80, gen_random_uuid());
  v_ex := rpc_solicitar_excecao_preco((v_p->>'proposta_id')::uuid, 80, 'Desconto de teste nove', v_aten);
  reset role;
  begin
    update assistente_propostas set excecao_preco_id = v_exid where id = (v_p->>'proposta_id')::uuid;
    raise exception 'FALHOU: o vínculo da exceção foi trocado';
  exception when check_violation then null;
  end;

  -- 10) D2 do dono: o admin aprova a PRÓPRIA exceção (vale); fica registrado quem pediu e quem aprovou
  set local role service_role;
  v_p := rpc_assistente_propor(v_admin, 'web', 'teste-15', 'criar', v_args || '{"p_customer_phone":"98900001507"}'::jsonb, 'Admin com desconto', null, null, 100, 80, gen_random_uuid());
  v_ex := rpc_solicitar_excecao_preco((v_p->>'proposta_id')::uuid, 80, 'Desconto do próprio admin', v_admin);
  v_r := rpc_decidir_excecao_preco((v_ex->>'excecao_id')::uuid, true, v_admin);
  assert (v_r->>'success')::boolean and v_r->>'estado' = 'aprovada', '10: admin aprova a própria exceção: ' || v_r::text;
  v_r := rpc_assistente_decidir((v_p->>'proposta_id')::uuid, 'confirmar', v_admin, 100);
  reset role;
  assert (v_r->>'success')::boolean and (select unit_price from reservations where id = (v_r->>'reserva_id')::uuid) = 80, '10: executa com o valor aprovado: ' || v_r::text;
  assert exists (select 1 from excecoes_de_preco where id = (v_ex->>'excecao_id')::uuid and created_by = v_admin and decidida_por = v_admin), '10: pediu e aprovou registrados';

  -- 8) acesso: ninguém de fora chama, ninguém lê tabela sem grant
  assert not has_table_privilege('anon', 'excecoes_de_preco', 'select'), '8: anon sem grant';
  assert not has_table_privilege('authenticated', 'excecoes_de_preco', 'update'), '8: authenticated só lê';
  assert not has_function_privilege('authenticated', 'rpc_decidir_excecao_preco(uuid,boolean,uuid)', 'execute'), '8: authenticated sem execute';
  assert has_function_privilege('service_role', 'rpc_solicitar_excecao_preco(uuid,numeric,text,uuid)', 'execute'), '8: service_role executa';

  raise exception 'OK: exceção de preço pedida pelo atendente, aprovada só por admin, ligada à proposta, auditada e sem reaproveitamento';
end $$;
