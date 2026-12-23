-- Teste 33: varredura que expira propostas 'aguardando' vencidas (213, #841). Dados sintéticos; o raise final desfaz tudo.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_p1 uuid; v_p2 uuid; v_p3 uuid; v_r jsonb; v_n int;
  v_args jsonb := jsonb_build_object('p_trip_date', '2099-09-10', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico 33',
    'p_customer_phone', '98900003301', 'p_type', 'passagem', 'p_quantity', 1, 'p_unit_price', 50, 'p_payment_method', 'dinheiro');
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  v_p1 := (rpc_assistente_propor(v_admin, 'web', 'teste-33', 'criar', v_args, 'vencida', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_p2 := (rpc_assistente_propor(v_admin, 'web', 'teste-33', 'criar', v_args || '{"p_customer_phone":"98900003302"}', 'no prazo', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_p3 := (rpc_assistente_propor(v_admin, 'web', 'teste-33', 'criar', v_args || '{"p_customer_phone":"98900003303"}', 'recusada', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_r := rpc_assistente_decidir(v_p3, 'recusar', v_admin, null);
  reset role;
  assert (v_r->>'success')::boolean, 'recusar: ' || v_r::text;
  -- só service_role/anon/authenticated não executam a varredura
  assert not has_function_privilege('service_role', 'public.fn_expirar_propostas_vencidas()', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_expirar_propostas_vencidas()', 'execute')
     and not has_function_privilege('anon', 'public.fn_expirar_propostas_vencidas()', 'execute'), 'ninguém de fora executa a varredura';
  assert exists (select 1 from cron.job where jobname = 'assistente-propostas-expirar'), 'agendada';

  -- nada vencido ainda: varredura não muda nada
  assert public.fn_expirar_propostas_vencidas() = 0, '0 expiradas quando nenhuma venceu';
  -- vence a p1 (o gatilho trava expira_em; desligado só para fabricar o caso)
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set expira_em = now() - interval '1 minute' where id in (v_p1, v_p3);
  alter table assistente_propostas enable trigger trg_proposta_confere;
  v_n := public.fn_expirar_propostas_vencidas();
  assert v_n = 1, 'só a aguardando vencida expira (a recusada vencida não): ' || v_n;
  assert (select estado from assistente_propostas where id = v_p1) = 'expirada' and (select motivo from assistente_propostas where id = v_p1) = 'EXPIRADA', 'p1 expirada';
  assert (select decidida_por from assistente_propostas where id = v_p1) is null, 'sem ator: foi o sistema';
  assert (select estado from assistente_propostas where id = v_p2) = 'aguardando', 'a no prazo segue aguardando';
  assert (select estado from assistente_propostas where id = v_p3) = 'recusada', 'a recusada não muda';
  assert (select count(*) from bot_transicoes where entidade = 'proposta' and entidade_id = v_p1 and para = 'expirada') = 1, 'histórico registrou';
  assert public.fn_expirar_propostas_vencidas() = 0, 'idempotente: 2ª varredura não muda nada';
  -- uma "sim" tardio ouve que expirou e nada executa
  set local role service_role;
  v_r := rpc_assistente_decidir(v_p1, 'confirmar', v_admin, 50);
  reset role;
  assert not (v_r->>'success')::boolean, 'confirmar a expirada não executa: ' || v_r::text;
  assert not exists (select 1 from reservations where whatsapp_source_message_id = 'assistente-' || v_p1), 'nenhuma reserva criada';
  raise exception 'OK: propostas vencidas expiram sozinhas, só as aguardando, sem ator, com histórico, idempotente e sem permissão de fora';
end $$;
