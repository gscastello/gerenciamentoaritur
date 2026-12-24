-- Teste 37: base do Corretor (217, #841): tabela sem grant para anon, chave, settings em sombra, fila sem dado pessoal e trava da conversa.
-- Dados sintéticos (telefone 98900003701, viagens em 2099); o raise final desfaz tudo. Falha contra a 216 (nada existe) e passa na 217.
do $$
declare
  v_bot uuid; v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_corretor_token');
  v_conv uuid; v_res uuid; v_cust uuid; v_f jsonb; v_x jsonb; v_txt text;
begin
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-37bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;

  -- 1) tabela, chave, settings e motor
  assert not has_table_privilege('anon', 'public.corretor_decisoes', 'select') and not has_table_privilege('anon', 'public.corretor_decisoes', 'insert')
     and not has_table_privilege('authenticated', 'public.corretor_decisoes', 'insert') and has_table_privilege('authenticated', 'public.corretor_decisoes', 'select'), '1: grants da tabela';
  assert (select relrowsecurity from pg_class where oid = 'public.corretor_decisoes'::regclass), '1: RLS ligada';
  assert v_tok is not null and exists (select 1 from rotinas_chaves where nome = 'corretor') and fn_rotina_autorizada('corretor', v_tok)
     and not fn_rotina_autorizada('corretor', 'errada') and not fn_rotina_autorizada('auditor', v_tok), '1: chave própria do corretor';
  assert (select value ->> 'modo' from settings where key = 'corretor') = 'sombra'
     and (select value ->> 'ligado' from settings where key = 'corretor') = 'true'
     and (select value #>> '{categorias,data}' from settings where key = 'corretor') = 'sombra', '1: nasce ligado e em sombra';
  insert into bot_operacoes (chave, acao, estado, motor) values ('teste-37-motor', 'alterar', 'autorizada', 'corretor');

  -- 2) a fila: reserva futura com sinal; sem sinal fora; sem telefone, nome nem endereço do cadastro
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-09-10', 'ida', v_veic, 10, 'agendada', now());
  insert into whatsapp_conversations (phone) values ('98900003701') returning id into v_conv;
  v_res := (rpc_create_reservation(p_trip_date => '2099-09-10', p_direction => 'ida', p_customer_name => 'Teste Sintetico 37', p_customer_phone => '98900003701',
    p_type => 'passagem', p_route_point_code => 'busca', p_quantity => 1, p_unit_price => 50, p_payment_method => 'dinheiro',
    p_pickup_neighborhood => 'Cohab', p_street => 'Rua Sintetica 37', p_status => 'confirmada', p_whatsapp_source_message_id => 'teste-37-a',
    p_created_by => v_bot) ->> 'reservation_id')::uuid;
  v_cust := (select customer_id from reservations where id = v_res);
  insert into bot_observations (conversation_id, chatwoot_conversation_id, author, content, created_at)
    values (v_conv, 9903701, 'cliente', 'meu numero 98900003701 e quero o dia 11', now() - interval '30 minutes');
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '2: sem sinal não entra';
  insert into bot_correcoes (o_que_errou, o_certo, area, reserva_id, created_by)
    values ('O bot leu o dia errado', 'Era o dia 11', 'leitura_agendado', v_res, v_bot);
  assert exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res and peso = 3), '2: correção aberta da reserva entra (forte)';
  begin perform fn_corretor_fila('errada'); raise exception 'BUG: fila sem chave';
  exception when insufficient_privilege then null; end;
  v_f := fn_corretor_fila(v_tok, 10);
  assert jsonb_array_length(v_f) >= 1 and exists (select 1 from jsonb_array_elements(v_f) i where i ->> 'reservation_id' = v_res::text), '2: a fila devolve o item';
  v_txt := regexp_replace(v_f::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'g');  -- ids não contam como número
  assert v_txt !~ '\d{8,}', '2: nenhum número longo (telefone) na fila';
  assert position('Teste Sintetico 37' in v_txt) = 0, '2: sem o nome do cadastro';
  assert position('[numero]' in v_txt) > 0, '2: o telefone dito na mensagem foi mascarado';
  assert (select i -> 'mensagens' -> 0 ->> 'id' from jsonb_array_elements(v_f) i where i ->> 'reservation_id' = v_res::text) is not null, '2: mensagem com id';
  assert (select jsonb_array_length(i -> 'pontos_validos' -> 'ida') > 0 from jsonb_array_elements(v_f) i where i ->> 'reservation_id' = v_res::text), '2: pontos válidos';

  -- 3) fora da fila: conversa ativa (menos de 10 min), decisão final da mesma versão, encomenda, viagem passada
  update bot_observations set created_at = now() - interval '2 minutes' where conversation_id = v_conv;
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: conversa ativa espera';
  update bot_observations set created_at = now() - interval '30 minutes' where conversation_id = v_conv;
  assert exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: conversa parada entra';
  insert into corretor_decisoes (chave, reservation_id, acao, estado, versao)
    values ('teste-37-d1', v_res, 'registrar', 'registrada', (select updated_at from reservations where id = v_res));
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: decisão final da mesma versão tira da fila';
  update corretor_decisoes set versao = versao - interval '1 minute' where chave = 'teste-37-d1';  -- a reserva mudou depois da decisão
  assert exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: versão nova volta à fila';
  update reservations set type = 'encomenda' where id = v_res;
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: encomenda nunca';
  update reservations set type = 'passagem' where id = v_res;
  insert into corretor_decisoes (chave, reservation_id, acao, estado, versao, criada_em)
    values ('teste-37-d2', v_res, 'corrigir', 'aplicada', now() - interval '1 day', now() - interval '1 day');
  assert not exists (select 1 from fn_corretor_pendentes() where reservation_id = v_res), '3: corrigida há menos de 30 dias não volta';
  delete from bot_correcoes where reserva_id = v_res;

  -- 4) trava da conversa
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert (v_x ->> 'pode')::boolean and v_x ->> 'acao' = 'corrigir', '4: sem motivo, corrige: ' || v_x::text;
  update whatsapp_conversations set attendance_mode = 'humano' where id = v_conv;   -- humano por padrão, equipe quieta: corrige (igual ao revisor)
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'corrigir', '4: modo humano sem transferência recente corrige: ' || v_x::text;
  insert into audit_logs (entity_table, entity_id, action, after_data, performed_by)
    values ('whatsapp_conversations', v_conv, 'status_change', '{"attendance_mode":"humano","reason":"teste"}', v_bot);
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'registrar' and v_x ->> 'codigo' = 'TRANSFERIDA' and not (v_x ->> 'pode')::boolean, '4: transferida nas últimas 24 h só registra: ' || v_x::text;
  update whatsapp_conversations set attendance_mode = 'ia' where id = v_conv;
  update whatsapp_conversations set equipe_escreveu_em = now() - interval '10 minutes' where id = v_conv;
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'esperar' and v_x ->> 'codigo' = 'EQUIPE_ATENDENDO', '4: equipe há 10 min espera: ' || v_x::text;
  update whatsapp_conversations set equipe_escreveu_em = now() - interval '31 minutes' where id = v_conv;
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'corrigir', '4: equipe há 31 min já não bloqueia: ' || v_x::text;
  update settings set value = jsonb_set(value, '{piloto}', '{"ligado":true,"teto_usd_dia":1}') where key = 'bot_autonomia';
  v_x := fn_corretor_pode_agir(v_conv, v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'sombra' and v_x ->> 'codigo' = 'PILOTO' and (v_x ->> 'pode')::boolean, '4: fora do piloto só sombra: ' || v_x::text;
  v_x := fn_corretor_pode_agir(gen_random_uuid(), v_res, array['quantidade'], null);
  assert v_x ->> 'acao' = 'registrar' and v_x ->> 'codigo' = 'SEM_CONVERSA', '4: sem conversa não age';
  assert not has_function_privilege('anon', 'public.fn_corretor_pode_agir(uuid,uuid,text[],timestamptz)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_corretor_pode_agir(uuid,uuid,text[],timestamptz)', 'execute')
     and not has_function_privilege('anon', 'public.fn_corretor_pendentes()', 'execute'), '4: só service_role';

  raise exception 'OK: corretor: tabela sem anon, chave própria, nasce em sombra, fila sem dado pessoal e trava da conversa por situação';
end $$;
