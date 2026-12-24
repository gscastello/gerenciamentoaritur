-- Teste 48: o auditor manda categoria/gravidade e só 'real' abre tarefa; sem categoria a regex da 230 segue como rede (232, #841).
-- Falha contra a 230 (a função não aceita p_categoria) e passa na 232. Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_tok text := (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_auditor_token');
  v_conv uuid; v_r jsonb; v_res uuid; v_res2 uuid; v_res3 uuid; i int;
begin
  update settings set value = '{"mode":"ia"}' where key = 'attendance_mode';
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ('2099-07-22', 'ida', v_veic, 10, 'agendada', now());
  for i in 1..3 loop
    insert into whatsapp_conversations (phone) values ('9890000480' || i) returning id into v_conv;
    v_r := rpc_bot_criar_reserva(v_conv, jsonb_build_object('p_trip_date', '2099-07-22', 'p_direction', 'ida',
      'p_customer_name', 'Teste Sintetico 48' || i, 'p_customer_phone', '9890000480' || i, 'p_quantity', 1, 'p_unit_price', 10,
      'p_created_by', v_admin, 'p_whatsapp_source_message_id', 'teste-48-' || i, 'p_extra_data', '{"origem":"agente"}'::jsonb));
    assert (v_r->>'success')::boolean, 'criar: ' || v_r::text;
    if i = 1 then v_res := (v_r->>'reservation_id')::uuid; elsif i = 2 then v_res2 := (v_r->>'reservation_id')::uuid; else v_res3 := (v_r->>'reservation_id')::uuid; end if;
  end loop;

  -- 1) compatível: 4 argumentos seguem funcionando (regex como rede)
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'Reserva sem conversa registrada');
  assert not exists (select 1 from bot_tarefas where chave = 'auditor:' || v_res), '1: sem categoria, "sem conversa" segue sem tarefa (rede)';

  -- 2) categoria diferente de 'real' nunca abre tarefa, mesmo com texto que a regex deixaria passar
  perform fn_auditor_registrar(v_tok, v_res, 'erro', 'Cliente pediu Volta 27/12 e só a Ida existe', 'ruido');
  assert not exists (select 1 from bot_tarefas where chave = 'auditor:' || v_res), '2: ruido não abre tarefa';
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'qualquer texto', 'sem_conversa');
  assert not exists (select 1 from bot_tarefas where chave = 'auditor:' || v_res), '2: sem_conversa não abre tarefa';
  assert (select categoria from auditoria_reservas where reservation_id = v_res) = 'sem_conversa', '2: categoria guardada';

  -- 3) 'real' abre tarefa mesmo com texto que a regex barraria, e a gravidade enviada vale
  perform fn_auditor_registrar(v_tok, v_res, 'duvida', 'Reserva sem conversa, mas o horário está errado', 'real', 'alta');
  assert exists (select 1 from bot_tarefas where tipo = 'auditor' and chave = 'auditor:' || v_res and estado = 'aguardando_humano'
                   and gravidade = 'alta' and dados ->> 'categoria' = 'real'), '3: real abre tarefa com a gravidade enviada';

  -- 4) categoria desconhecida cai na regex; gravidade desconhecida cai no padrão
  perform fn_auditor_registrar(v_tok, v_res2, 'duvida', 'Reserva sem conversa', 'inventada', 'gigante');
  assert not exists (select 1 from bot_tarefas where chave = 'auditor:' || v_res2), '4: desconhecida + texto de ruído = sem tarefa';
  perform fn_auditor_registrar(v_tok, v_res2, 'erro', 'Cliente pediu Volta e só a Ida existe', 'inventada', 'gigante');
  assert (select gravidade from bot_tarefas where chave = 'auditor:' || v_res2) = 'media', '4: erro sem gravidade válida = media';

  -- 5) resultado ok nunca abre tarefa
  perform fn_auditor_registrar(v_tok, v_res3, 'ok', 'tudo certo', 'real');
  assert not exists (select 1 from bot_tarefas where chave = 'auditor:' || v_res3), '5: ok não abre tarefa';

  -- 6) só uma assinatura (sem ambiguidade) e mesmos grants
  assert (select count(*) from pg_proc where proname = 'fn_auditor_registrar') = 1, '6: uma assinatura só';
  begin perform fn_auditor_registrar('errada', v_res, 'ok'); raise exception 'BUG: aceitou token errado';
  exception when insufficient_privilege then null; end;

  raise exception 'OK: auditor com categoria e gravidade estruturadas; só real abre tarefa; regex só como rede';
end $$;
