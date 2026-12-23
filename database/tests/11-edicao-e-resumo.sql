-- Teste 11: edição não grava pela metade e o resumo na nuvem é só leitura (179). O raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic  uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_resumo_token');
  v_conv uuid; v_r jsonb; v_res uuid; v_antes text;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000092') returning id into v_conv;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-21', 'ida', v_veic, 10, 'agendada', now());
  v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-21', 'p_direction', 'ida',
    'p_customer_name', 'Teste Sintetico Edicao', 'p_customer_phone', '98900000092', 'p_quantity', 1, 'p_unit_price', 10,
    'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-11-a', 'p_extra_data', '{"origem":"agente"}'::jsonb));
  assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
  v_res := (v_r->>'reservation_id')::uuid;
  select to_jsonb(r)::text into v_antes from reservations r where id = v_res;

  -- 1) as duas assinaturas (8º parâmetro uuid = a antiga; p_extra_data = a nova)
  v_r := rpc_edit_reservation(v_res, '{"street":"Rua Teste"}', 0, null, null, null, null, v_admin);
  assert not (v_r->>'success')::boolean, '1: antiga aceitou quantidade 0';
  v_r := rpc_edit_reservation(p_reservation_id => v_res, p_details => '{"street":"Rua Teste"}', p_quantity => 0, p_extra_data => '{"x":1}');
  assert not (v_r->>'success')::boolean, '1: nova aceitou quantidade 0';
  assert (select to_jsonb(r)::text from reservations r where id = v_res) = v_antes, '1: gravou pela metade';

  -- 2) depois da consulta, nada mais grava na mesma transação (o subbloco desfeito devolve a escrita)
  -- sem o token no cofre (o banco do CI não tem rotina_resumo_token) esta parte não tem como chamar a função: só roda onde ele existe
  if v_tok is not null and to_regprocedure('public.fn_resumo_consulta(text,text)') is not null then
  begin
    assert fn_resumo_consulta(v_tok, 'select current_setting(''transaction_read_only'') as ro') = '[{"ro": "on"}]'::jsonb, '2: somente leitura';
    insert into whatsapp_conversations (phone) values ('98900000093');
    raise exception 'BUG: gravou depois do resumo';
  exception when read_only_sql_transaction then null; end;
  end if;

  raise exception 'OK: edição atômica e resumo somente leitura';
end $$;
