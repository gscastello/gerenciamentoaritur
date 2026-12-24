-- Teste 36: retenção de 30 dias do texto das propostas decididas (216, #841). Dados sintéticos; o raise final desfaz tudo.
-- Falha contra a 215 (a função não existe) e passa na 216.
do $$
declare
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1);
  v_agu uuid; v_v31 uuid; v_v29 uuid; v_exp uuid; v_fal uuid; v_mem uuid; v_new uuid;
  v_n int; v_a jsonb;
  v_args jsonb := jsonb_build_object('p_trip_date', '2099-09-13', 'p_direction', 'ida', 'p_customer_name', 'Teste Sintetico 36',
    'p_customer_phone', '98900003601', 'p_street', 'Rua Sintetica 36', 'p_type', 'passagem', 'p_quantity', 2, 'p_unit_price', 50,
    'p_payment_method', 'dinheiro');
begin
  assert exists (select 1 from cron.job where jobname = 'assistente-propostas-retencao' and schedule = '50 3 * * *'), 'agendada diariamente';
  assert not has_function_privilege('service_role', 'public.fn_propostas_apagar_texto_antigo(int)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_propostas_apagar_texto_antigo(int)', 'execute')
     and not has_function_privilege('anon', 'public.fn_propostas_apagar_texto_antigo(int)', 'execute'), 'ninguém de fora executa';

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  v_agu := (rpc_assistente_propor(v_admin, 'web', 'teste-36', 'criar', v_args, 'aguardando Teste Sintetico 36', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_v31 := (rpc_assistente_propor(v_admin, 'web', 'teste-36', 'criar', v_args || '{"p_customer_phone":"98900003602"}', 'v31 Teste Sintetico 36', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_v29 := (rpc_assistente_propor(v_admin, 'web', 'teste-36', 'criar', v_args || '{"p_customer_phone":"98900003603"}', 'v29 Teste Sintetico 36', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_exp := (rpc_assistente_propor(v_admin, 'web', 'teste-36', 'criar', v_args || '{"p_customer_phone":"98900003604"}', 'exp Teste Sintetico 36', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  v_fal := (rpc_assistente_propor(v_admin, 'web', 'teste-36', 'criar', v_args || '{"p_customer_phone":"98900003605"}', 'fal Teste Sintetico 36', null, null, 50, null, gen_random_uuid())->>'proposta_id')::uuid;
  perform rpc_assistente_decidir(v_v31, 'recusar', v_admin, null);
  perform rpc_assistente_decidir(v_v29, 'recusar', v_admin, null);
  reset role;

  -- fabrica as idades e estados (o gatilho trava isso; desligado só para montar o caso)
  alter table assistente_propostas disable trigger trg_proposta_confere;
  update assistente_propostas set criada_em = now() - interval '60 days', expira_em = now() - interval '59 days' where id = v_agu;
  update assistente_propostas set decidida_em = now() - interval '31 days' where id = v_v31;
  update assistente_propostas set decidida_em = now() - interval '29 days' where id = v_v29;
  update assistente_propostas set estado = 'expirada', motivo = 'EXPIRADA', decidida_em = now() - interval '45 days' where id = v_exp;
  update assistente_propostas set estado = 'falhou', decidida_em = now() - interval '40 days' where id = v_fal;
  alter table assistente_propostas enable trigger trg_proposta_confere;
  -- memória decidida há 35 dias (cai na função da 208)
  insert into assistente_propostas (user_id, origem, tipo, args, resumo, estado, correlation_id, expira_em, criada_em, decidida_em)
  values (v_admin, 'web', 'memoria_salvar', '{"p_conteudo":"texto sintetico de memoria 36"}', 'Guardar: texto sintetico de memoria 36', 'concluida',
          gen_random_uuid(), now() - interval '36 days', now() - interval '36 days', now() - interval '35 days')
  returning id into v_mem;

  v_n := public.fn_propostas_apagar_texto_antigo(30);
  assert v_n = 4, 'limpa recusada 31d, expirada 45d, falhou 40d e a memória 35d (4), não a de 29d nem a aguardando: ' || v_n;

  -- aguardando antiga: intacta
  assert (select estado from assistente_propostas where id = v_agu) = 'aguardando'
     and (select args from assistente_propostas where id = v_agu) = v_args
     and (select resumo from assistente_propostas where id = v_agu) = 'aguardando Teste Sintetico 36', 'aguardando antiga NÃO é tocada';
  -- 29 dias: intacta
  assert (select args ->> 'p_customer_name' from assistente_propostas where id = v_v29) = 'Teste Sintetico 36'
     and (select resumo from assistente_propostas where id = v_v29) = 'v29 Teste Sintetico 36', '29 dias não é limpa';
  -- 31 dias: limpa, estrutura e estado preservados
  select args into v_a from assistente_propostas where id = v_v31;
  assert not (v_a ? 'p_customer_name') and not (v_a ? 'p_customer_phone') and not (v_a ? 'p_street'), '31 dias: nome, telefone e endereço saíram';
  assert v_a ->> 'p_trip_date' = '2099-09-13' and v_a ->> 'p_direction' = 'ida' and (v_a ->> 'p_quantity')::int = 2
     and (v_a ->> 'p_unit_price')::numeric = 50 and v_a ->> 'p_type' = 'passagem', '31 dias: o estrutural fica';
  assert (select resumo from assistente_propostas where id = v_v31) = 'Texto apagado pela retenção.', 'resumo trocado';
  assert (select estado from assistente_propostas where id = v_v31) = 'recusada' and (select tipo from assistente_propostas where id = v_v31) = 'criar'
     and (select user_id from assistente_propostas where id = v_v31) = v_admin and (select decidida_em from assistente_propostas where id = v_v31) is not null, 'estado, tipo, usuário e data ficam';
  assert (v_a -> 'texto_apagado' ->> 'sha256') = encode(sha256(convert_to('v31 Teste Sintetico 36' ||
           (jsonb_build_object('p_customer_name', 'Teste Sintetico 36', 'p_customer_phone', '98900003602', 'p_street', 'Rua Sintetica 36'))::text, 'UTF8')), 'hex'),
     'hash do que foi apagado';
  assert (select estado from assistente_propostas where id = v_exp) = 'expirada' and not (select args ? 'p_customer_name' from assistente_propostas where id = v_exp), 'expirada limpa';
  assert (select estado from assistente_propostas where id = v_fal) = 'falhou' and not (select args ? 'p_customer_name' from assistente_propostas where id = v_fal), 'falhou limpa';
  -- memória: pelo mecanismo da 208
  assert (select resumo from assistente_propostas where id = v_mem) = 'Texto da memória apagado.'
     and not (select args ? 'p_conteudo' from assistente_propostas where id = v_mem), 'memória limpa pela 208';

  -- idempotente
  assert public.fn_propostas_apagar_texto_antigo(30) = 0, '2ª varredura não muda nada';
  assert (select args -> 'texto_apagado' ->> 'sha256' from assistente_propostas where id = v_v31) = (v_a -> 'texto_apagado' ->> 'sha256'), 'hash estável';

  -- imutabilidade segue valendo fora do mecanismo
  begin
    update assistente_propostas set resumo = 'outro' where id = v_v31;
    assert false, 'update direto de proposta encerrada deveria falhar';
  exception when check_violation then null; end;
  begin
    update assistente_propostas set args = args || '{"p_customer_name":"volta"}' where id = v_v31;
    assert false, 'reescrever args deveria falhar';
  exception when check_violation then null; end;
  -- o sinal ligado não libera uma troca fora do recorte (campo a mais, resumo errado)
  perform set_config('app.apagar_texto_da_proposta', 'on', true);
  begin
    update assistente_propostas set args = (args - 'p_quantity') || '{"texto_apagado":{"em":"x"}}', resumo = 'Texto apagado pela retenção.' where id = v_v29 and not (args ? 'texto_apagado');
    assert false, 'apagar chave estrutural deveria falhar';
  exception when check_violation then null; end;
  begin
    update assistente_propostas set estado = 'aguardando' where id = v_v31;
    assert false, 'reabrir deveria falhar';
  exception when check_violation then null; end;
  perform set_config('app.apagar_texto_da_proposta', '', true);

  -- a proposta de 29 dias passa a ser limpa quando fizer 31 (mesma função, janela explícita)
  assert public.fn_propostas_apagar_texto_antigo(28) = 1, 'janela de 28 dias pega a de 29 e só ela';

  raise exception 'OK: retenção de 30 dias limpa só o texto sensível das propostas decididas, preserva estrutura e hash, ignora aguardando e 29 dias, idempotente, imutabilidade mantida';
end $$;
