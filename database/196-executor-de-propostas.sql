-- 196-executor-de-propostas.sql — Arion, Fase 1 (#841), passo 1.4: o banco executa a proposta, não o navegador
--
-- Fluxo (as Edge Functions do Assistente, com service_role, são as únicas que chamam; EXECUTE só para service_role):
--   1. rpc_assistente_propor  grava a proposta (args já no formato das RPCs, preço oficial, versão da reserva, validade).
--   2. rpc_assistente_decidir confirma ou recusa POR ID. Numa transação só: trava a proposta (for update), confere dono,
--      papel (matriz única fn_assistente_pode), validade, versão da reserva e preço; registra a operação (quem pediu, quem
--      confirmou, motor, correlation_id) e chama as RPCs de sempre dentro de um sub-bloco. Qualquer success:false vira raise:
--      tudo desfaz (inclusive mover+editar pela metade e o "Quantidade inválida" que gravava os detalhes antes de recusar);
--      a falha é gravada fora do sub-bloco. A mesma proposta confirmada de novo (duplo clique, duas abas) devolve o
--      resultado anterior com replay = true e não executa nada.
--   3. As linhas de audit_logs gravadas pelas RPCs levam operacao_id (195, set_config local desta transação).
-- Requer 193, 194 e 195. Aditiva e idempotente. Nenhuma RPC de negócio existente é alterada.
--
-- Formato de args por tipo (montado pela Edge Function; nomes iguais aos parâmetros das RPCs):
--   criar / lancar_rascunho : p_trip_date, p_direction, p_customer_name, p_customer_phone, p_type, p_route_point_code, p_quantity,
--                             p_unit_price (nulo = sem preço na tabela), p_payment_method, p_pickup_neighborhood, p_pickup_detail,
--                             p_street, p_reference_point, p_dropoff_location, p_dropoff_area, p_dropoff_detail, p_extra_data,
--                             p_customer_phone_secondary. alvo_id = id do rascunho (só lancar_rascunho).
--   mudar                   : { move: {p_new_trip_date, p_new_direction, p_new_route_point_code} | null,
--                               edit: {p_details, p_quantity, p_contact, p_paid, p_proof, p_extra_data} | null }; reserva_id obrigatório.
--   cancelar                : {} ; reserva_id obrigatório.
--   descartar_rascunho      : {} ; alvo_id = rascunho.     resolver_pendencia: {} ; alvo_id = support_tickets.id.
--   costume                 : p_customer_id, p_direction, p_route_point_code, p_neighborhood, p_detail, p_dropoff_location, p_dropoff_area;
--                             alvo_id = cliente.            instruir_cliente: p_texto, p_substituir; alvo_id = cliente.
--   ensinar                 : p_tipo, p_titulo, p_conteudo.      ensinar_lugar: p_cidade, p_nome, p_bairro.
--
-- Preço: a Edge Function sempre deriva preco_oficial da tabela e manda p_preco_conferido na confirmação; proposta com preço
-- (fn_proposta_preco) sem a conferência não executa (PRECO_NAO_CONFERIDO). Só quando a tabela não tem preço (preco_oficial nulo)
-- a conferência é nula: o valor da proposta então só passa com exceção aprovada. mudar nunca apaga preço (unit_price nulo recusado).
--
-- Limite conhecido: a versão da reserva é reservations.updated_at; mudar só pagamento (payments) ou passageiros não a move.
-- A conferência de preço usa o preço oficial gravado na proposta (calcular_valor é TypeScript; o banco não recalcula).

-- ---------------------------------------------------------------------
-- Auxiliares internos
-- ---------------------------------------------------------------------
-- Campos de negócio da reserva (sem telefone), para o "antes" e o "depois" do resultado.
create or replace function public.fn_reserva_para_proposta(p_reserva_id uuid)
returns jsonb
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object(
    'data', t.trip_date, 'sentido', t.direction, 'viagem_status', t.status, 'ponto', rp.code,
    'status', r.status, 'quantidade', r.quantity, 'valor_unitario', r.unit_price, 'valor_total', r.total_price,
    'pagamento', r.payment_method, 'bairro', r.pickup_neighborhood, 'embarque', r.pickup_detail, 'rua', r.street,
    'referencia', r.reference_point, 'desembarque', r.dropoff_location, 'area_desembarque', r.dropoff_area,
    'detalhe_desembarque', r.dropoff_detail, 'atualizada_em', r.updated_at)
  from reservations r
  left join trips t on t.id = r.trip_id
  left join route_points rp on rp.id = r.route_point_id
  where r.id = p_reserva_id
$$;

-- success:false (ou ausente) de uma RPC chamada pelo executor vira exceção, e a exceção desfaz o sub-bloco inteiro.
create or replace function public.fn_assistente_exige_sucesso(p_r jsonb)
returns void
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if coalesce((p_r ->> 'success')::boolean, false) is not true then
    raise exception '%', coalesce(p_r ->> 'message', p_r ->> 'mensagem', p_r ->> 'code', 'A operação foi recusada.') using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.fn_reserva_para_proposta(uuid) from public, anon, authenticated;
revoke all on function public.fn_assistente_exige_sucesso(jsonb) from public, anon, authenticated;
grant execute on function public.fn_reserva_para_proposta(uuid) to service_role;
grant execute on function public.fn_assistente_exige_sucesso(jsonb) to service_role;

-- ---------------------------------------------------------------------
-- rpc_assistente_propor
-- ---------------------------------------------------------------------
create or replace function public.rpc_assistente_propor(
  p_actor uuid, p_origem text, p_sessao text, p_tipo text, p_args jsonb, p_resumo text,
  p_reserva_id uuid, p_alvo_id uuid, p_preco_oficial numeric, p_valor_solicitado numeric,
  p_correlation_id uuid, p_validade_min int default 10, p_substituir boolean default false,
  p_motor text default 'assistente')
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator   uuid := public.fn_ator_efetivo(p_actor);
  v_papel  user_role := public.fn_papel_efetivo(p_actor);
  v_res    reservations;
  v_versao timestamptz;
  v_antes  jsonb;
  v_min    int := least(greatest(coalesce(p_validade_min, 10), 1), 60);
  v_id     uuid;
  v_expira timestamptz;
  v_corr   uuid := coalesce(p_correlation_id, gen_random_uuid());
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem pediu não foi identificado.');
  end if;
  if p_tipo is null or not public.fn_assistente_pode(v_papel, p_tipo) then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Esse papel não pode pedir essa ação.');
  end if;
  if p_origem is null or p_origem not in ('web', 'voz')
     or coalesce(p_motor, 'assistente') not in ('assistente', 'arion')
     or p_args is null or jsonb_typeof(p_args) <> 'object'
     or length(btrim(coalesce(p_resumo, ''))) = 0
     or coalesce(p_preco_oficial, 0) < 0 or coalesce(p_valor_solicitado, 0) < 0
     or p_tipo not in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente',
                       'ensinar', 'ensinar_lugar', 'resolver_pendencia') then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'A proposta veio incompleta.');
  end if;
  if p_tipo in ('mudar', 'cancelar') and p_reserva_id is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Falta a reserva.');
  end if;
  if p_tipo in ('lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente', 'resolver_pendencia') and p_alvo_id is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Falta o alvo da ação.');
  end if;
  if p_tipo = 'mudar' and jsonb_typeof(p_args -> 'move') is distinct from 'object' and jsonb_typeof(p_args -> 'edit') is distinct from 'object' then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Não há nada a mudar.');
  end if;
  -- mudar não apaga preço: unit_price presente em p_details e nulo é recusado
  if p_tipo = 'mudar' and (p_args #> '{edit,p_details}') ? 'unit_price' and nullif(p_args #>> '{edit,p_details,unit_price}', '') is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Mudar a reserva não apaga o valor.');
  end if;

  if p_reserva_id is not null then
    select * into v_res from reservations where id = p_reserva_id and deleted_at is null;
    if not found then
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_NAO_ENCONTRADA', 'mensagem', 'Reserva não encontrada.');
    end if;
    if p_tipo in ('mudar', 'cancelar') and v_res.status = 'cancelada' then
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_CANCELADA', 'mensagem', 'A reserva já está cancelada.');
    end if;
    v_versao := v_res.updated_at;
    v_antes := public.fn_reserva_para_proposta(p_reserva_id);
  end if;

  if p_substituir then
    update assistente_propostas
       set estado = 'substituida', motivo = 'SUBSTITUIDA', decidida_por = v_ator, decidida_em = now()
     where user_id = v_ator and origem = p_origem and estado = 'aguardando';
  end if;

  v_expira := now() + make_interval(mins => v_min);
  insert into assistente_propostas (user_id, origem, sessao, motor, tipo, args, resumo, reserva_id, alvo_id, reserva_versao,
                                    estado_original, preco_oficial, valor_solicitado, correlation_id, expira_em)
  values (v_ator, p_origem, left(p_sessao, 200), coalesce(p_motor, 'assistente'), p_tipo, p_args, btrim(p_resumo), p_reserva_id,
          p_alvo_id, v_versao, v_antes, p_preco_oficial, p_valor_solicitado, v_corr, v_expira)
  returning id into v_id;
  return jsonb_build_object('success', true, 'proposta_id', v_id, 'expira_em', v_expira, 'correlation_id', v_corr);
end;
$$;
revoke all on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text)
  from public, anon, authenticated;
grant execute on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text)
  to service_role;

-- ---------------------------------------------------------------------
-- rpc_assistente_decidir
-- ---------------------------------------------------------------------
create or replace function public.rpc_assistente_decidir(
  p_proposta_id uuid, p_decisao text, p_actor uuid, p_preco_conferido numeric default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator   uuid;
  v_papel  user_role;
  p        assistente_propostas;
  v_res    reservations;
  v_op     bot_operacoes;
  v_exc    excecoes_de_preco;
  v_draft  reservation_drafts;
  v_preco  numeric;
  v_a      jsonb;
  v_mv     jsonb;
  v_ed     jsonb;
  v_extra  jsonb;
  v_r      jsonb;
  v_ret    jsonb;
  v_res_id uuid;
  v_cli    uuid;
  v_msg    text;
  v_texto  text;
  v_ok     boolean := true;
  v_state  text;
  v_dup    uuid;
  v_cust   uuid;
  v_pago   jsonb;
  v_unit   numeric;
  v_valor  numeric;
  v_codigo text;
begin
  if p_decisao is null or p_decisao not in ('confirmar', 'recusar') then
    return jsonb_build_object('success', false, 'codigo', 'DECISAO_INVALIDA', 'mensagem', 'Decisão inválida.');
  end if;

  -- 1) quem é, de quem é a proposta (trava a linha: duas confirmações simultâneas se enfileiram aqui)
  v_ator := public.fn_ator_efetivo(p_actor);
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem decidiu não foi identificado.');
  end if;
  select * into p from assistente_propostas where id = p_proposta_id for update;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'NAO_ENCONTRADA', 'mensagem', 'Proposta não encontrada.');
  end if;
  if p.user_id <> v_ator then
    return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_DE_OUTRO', 'mensagem', 'Essa proposta é de outra pessoa.');
  end if;

  -- 2) já executada: devolve o resultado de antes, sem executar de novo
  if p.estado in ('concluida', 'falhou') then
    return coalesce(p.resultado, jsonb_build_object('success', p.estado = 'concluida', 'codigo', upper(p.estado)))
           || jsonb_build_object('replay', true);
  end if;

  -- 3) outro estado final, ou vencida
  if p.estado <> 'aguardando' then
    if p.estado = 'recusada' and p_decisao = 'recusar' then
      return jsonb_build_object('success', true, 'codigo', 'RECUSADA', 'replay', true);
    end if;
    return jsonb_build_object('success', false, 'codigo', upper(p.estado), 'mensagem', 'A proposta não está mais valendo.');
  end if;
  if now() > p.expira_em then
    update assistente_propostas set estado = 'expirada', motivo = 'EXPIRADA', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', false, 'codigo', 'EXPIRADA', 'mensagem', 'A proposta expirou.');
  end if;

  -- 4) recusa; depois a matriz de papéis (sem permissão a proposta continua aguardando)
  if p_decisao = 'recusar' then
    update assistente_propostas set estado = 'recusada', motivo = 'RECUSADA', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', true, 'codigo', 'RECUSADA', 'replay', false);
  end if;
  v_papel := public.fn_papel_efetivo(p_actor);
  if not public.fn_assistente_pode(v_papel, p.tipo) then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Esse papel não pode confirmar essa ação.');
  end if;

  -- 5) a reserva continua como estava quando a proposta foi feita?
  if p.reserva_id is not null then
    select * into v_res from reservations where id = p.reserva_id and deleted_at is null for update;
    if not found or v_res.updated_at is distinct from p.reserva_versao
       or (p.tipo in ('mudar', 'cancelar') and v_res.status = 'cancelada') then
      update assistente_propostas set estado = 'expirada', motivo = 'RESERVA_MUDOU', decidida_por = v_ator, decidida_em = now() where id = p.id;
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_MUDOU', 'mensagem', 'A reserva mudou depois da proposta.');
    end if;
  end if;

  -- 6) preço: só o oficial, ou um valor diferente com exceção APROVADA para esta proposta com os mesmos valores
  v_preco := public.fn_proposta_preco(p.tipo, p.args);
  -- proposta com preço só executa conferida contra a tabela (a Edge Function sempre manda o oficial; nulo = sem preço na tabela)
  if v_preco is not null and p.preco_oficial is not null and p_preco_conferido is null then
    return jsonb_build_object('success', false, 'codigo', 'PRECO_NAO_CONFERIDO', 'mensagem', 'O preço da tabela não foi conferido.');
  end if;
  if v_preco is not null and v_preco is distinct from p.preco_oficial then
    select * into v_exc from excecoes_de_preco where id = p.excecao_preco_id;
    if not found or v_exc.proposta_id is distinct from p.id or v_exc.estado <> 'aprovada' or v_exc.valor_solicitado <> v_preco
       or v_exc.valor_oficial is distinct from p.preco_oficial then
      return jsonb_build_object('success', false, 'codigo', 'PRECO_SEM_AUTORIZACAO',
                                'mensagem', 'O valor é diferente da tabela e não tem exceção aprovada.');
    end if;
  end if;
  if p_preco_conferido is not null and p_preco_conferido is distinct from p.preco_oficial then
    update assistente_propostas set estado = 'expirada', motivo = 'PRECO_MUDOU', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', false, 'codigo', 'PRECO_MUDOU', 'mensagem', 'O preço da tabela mudou.');
  end if;

  -- 7) a operação (quem pediu, quem confirmou, motor, correlation_id) e o marcador que a auditoria lê
  insert into bot_operacoes (chave, acao, reservation_id, estado, pedido, motor, proposta_id, pedido_por, confirmado_por, correlation_id)
  values ('proposta:' || p.id, case p.tipo when 'mudar' then 'alterar' else p.tipo end, p.reserva_id, 'autorizada',
          jsonb_build_object('tipo', p.tipo, 'proposta_id', p.id), 'assistente', p.id, p.user_id, v_ator, p.correlation_id)
  returning * into v_op;
  update bot_operacoes set estado = 'em_execucao' where id = v_op.id;
  perform set_config('app.operacao_id', v_op.id::text, true);

  -- 8) execução: qualquer falha desfaz o sub-bloco inteiro e cai no handler
  v_a := p.args;
  begin
    case p.tipo
      when 'criar', 'lancar_rascunho' then
        if p.tipo = 'lancar_rascunho' then
          select * into v_draft from reservation_drafts where id = p.alvo_id for update;
          if not found or v_draft.status <> 'pronta' then
            raise exception 'Essa reserva pronta já foi lançada ou descartada.' using errcode = 'P0001';
          end if;
          -- os args têm de ser os do rascunho (mesma data, sentido e telefone, quando o rascunho tem telefone)
          if v_draft.trip_date is distinct from (v_a ->> 'p_trip_date')::date
             or v_draft.direction is distinct from (v_a ->> 'p_direction')::trip_direction
             or (v_draft.phone is not null
                 and v_draft.phone <> all (public.fn_variantes_telefone(public.fn_normalizar_telefone(v_a ->> 'p_customer_phone')))) then
            raise exception 'Os dados da proposta não são os do rascunho.' using errcode = 'P0001';
          end if;
        end if;
        v_extra := coalesce(v_a -> 'p_extra_data', '{}'::jsonb) || jsonb_build_object('origem', 'assistente');
        -- sem preço na tabela: nunca R$ 0; marca "valor" para a equipe confirmar (só passagem)
        if (v_a ->> 'p_unit_price') is null and coalesce(v_a ->> 'p_type', 'passagem') = 'passagem' then
          if jsonb_typeof(v_extra -> 'a_confirmar') is distinct from 'array' then
            v_extra := v_extra || jsonb_build_object('a_confirmar', '[]'::jsonb);
          end if;
          if not (v_extra -> 'a_confirmar') ? 'valor' then
            v_extra := jsonb_set(v_extra, '{a_confirmar}', (v_extra -> 'a_confirmar') || '["valor"]'::jsonb);
          end if;
        end if;
        -- passagem repetida: a RPC só barra a duplicata de origem 'agente'/sem chave, e aqui a chave é 'assistente-<id>'; então a conferência é
        -- deste executor (mesmo contato, na mesma viagem e sentido, com e sem o nono dígito) e vale salvo extra_data.permitir_duplicada = 'true' (153)
        if coalesce(v_a ->> 'p_type', 'passagem') = 'passagem' and coalesce(v_extra ->> 'permitir_duplicada', '') <> 'true' then
          perform 1 from trips where trip_date = (v_a ->> 'p_trip_date')::date and direction = (v_a ->> 'p_direction')::trip_direction
                                 and deleted_at is null for update;  -- duas confirmações do mesmo passageiro se enfileiram aqui
          v_cust := case when btrim(coalesce(v_a ->> 'p_customer_phone', '')) <> '' then public.fn_cliente_por_telefone(v_a ->> 'p_customer_phone') end;
          select r.id into v_dup
            from reservations r
            join trips t on t.id = r.trip_id
            join customers c on c.id = r.customer_id
           where t.trip_date = (v_a ->> 'p_trip_date')::date and t.direction = (v_a ->> 'p_direction')::trip_direction and t.deleted_at is null
             and r.type = 'passagem' and r.deleted_at is null and r.status in ('confirmada', 'embarcado', 'pendente', 'espera')
             and ((v_cust is not null and r.customer_id = v_cust)
                  or (btrim(coalesce(v_a ->> 'p_customer_phone', '')) = '' and btrim(coalesce(v_a ->> 'p_customer_name', '')) <> ''
                      and lower(btrim(c.name)) = lower(btrim(v_a ->> 'p_customer_name'))))
           order by r.created_at desc limit 1;
          if v_dup is not null then
            raise exception 'RESERVA_DUPLICADA: esse passageiro já tem passagem nessa viagem.' using errcode = 'P0001';
          end if;
        end if;
        v_r := rpc_create_reservation(
          p_trip_date => (v_a ->> 'p_trip_date')::date,
          p_direction => (v_a ->> 'p_direction')::trip_direction,
          p_customer_name => v_a ->> 'p_customer_name',
          p_customer_phone => v_a ->> 'p_customer_phone',
          p_type => coalesce(v_a ->> 'p_type', 'passagem')::reservation_type,
          p_route_point_code => v_a ->> 'p_route_point_code',
          p_quantity => coalesce((v_a ->> 'p_quantity')::int, 1),
          p_unit_price => (v_a ->> 'p_unit_price')::numeric,
          p_payment_method => coalesce(v_a ->> 'p_payment_method', 'dinheiro')::payment_method,
          p_pickup_neighborhood => v_a ->> 'p_pickup_neighborhood',
          p_pickup_detail => v_a ->> 'p_pickup_detail',
          p_street => v_a ->> 'p_street',
          p_reference_point => v_a ->> 'p_reference_point',
          p_dropoff_location => v_a ->> 'p_dropoff_location',
          p_status => 'confirmada',
          p_extra_data => v_extra,
          p_whatsapp_source_message_id => 'assistente-' || p.id,
          p_created_by => p.user_id,
          p_dropoff_area => v_a ->> 'p_dropoff_area',
          p_dropoff_detail => v_a ->> 'p_dropoff_detail',
          p_customer_phone_secondary => v_a ->> 'p_customer_phone_secondary');
        perform public.fn_assistente_exige_sucesso(v_r);
        v_res_id := (v_r ->> 'reservation_id')::uuid;
        if p.tipo = 'lancar_rascunho' then
          -- o gatilho da 122 só fecha o rascunho quando telefone/cliente batem; aqui fecha sempre (repetir não cria 2ª reserva)
          update reservation_drafts set status = 'lancada', reservation_id = v_res_id, resolved_by = p.user_id, resolved_at = now()
           where id = p.alvo_id and status = 'pronta';
        end if;
        v_texto := 'Reserva lançada na Agenda.';

      when 'mudar' then
        v_mv := nullif(v_a -> 'move', 'null'::jsonb);
        v_ed := nullif(v_a -> 'edit', 'null'::jsonb);
        if v_mv is not null then
          if exists (select 1 from trips t
                      where t.trip_date = (v_mv ->> 'p_new_trip_date')::date
                        and t.direction = (v_mv ->> 'p_new_direction')::trip_direction
                        and t.deleted_at is null and t.status = 'cancelada') then
            raise exception 'VIAGEM_CANCELADA: essa viagem foi cancelada e não recebe reservas.' using errcode = 'P0001';
          end if;
          if v_mv ->> 'p_new_route_point_code' is not null
             and not exists (select 1 from route_points rp
                              where rp.direction = (v_mv ->> 'p_new_direction')::trip_direction
                                and rp.code = v_mv ->> 'p_new_route_point_code' and rp.deleted_at is null) then
            raise exception 'Ponto de embarque inexistente nesse sentido.' using errcode = 'P0001';
          end if;
          v_r := rpc_move_reservation(p.reserva_id, (v_mv ->> 'p_new_trip_date')::date,
                                      (v_mv ->> 'p_new_direction')::trip_direction, v_mv ->> 'p_new_route_point_code', p.user_id);
          perform public.fn_assistente_exige_sucesso(v_r);
        end if;
        if v_ed is not null then
          if (v_ed -> 'p_details') ? 'unit_price' and nullif(v_ed #>> '{p_details,unit_price}', '') is null then
            raise exception 'Mudar a reserva não apaga o valor.' using errcode = 'P0001';
          end if;
          -- marcar pago sem valor: a RPC gravaria amount = 0. O valor é o total da reserva (com o preço e a quantidade desta mesma
          -- edição); sem preço não há o que gravar e a proposta falha. Se já existe pagamento, a RPC não usa o valor.
          v_pago := nullif(v_ed -> 'p_paid', 'null'::jsonb);
          if v_pago is not null and coalesce((v_pago ->> 'paid')::boolean, false) and nullif(v_pago ->> 'amount', '') is null
             and not exists (select 1 from payments where reservation_id = p.reserva_id and deleted_at is null) then
            v_unit := coalesce(nullif(v_ed #>> '{p_details,unit_price}', '')::numeric, v_res.unit_price);
            v_valor := case when v_unit is not null then v_unit * coalesce((v_ed ->> 'p_quantity')::int, v_res.quantity) else v_res.total_price end;
            if v_valor is null then
              raise exception 'PAGAMENTO_SEM_VALOR: a reserva não tem valor; não dá para marcar como paga sem um valor.' using errcode = 'P0001';
            end if;
            v_pago := v_pago || jsonb_build_object('amount', v_valor);
          end if;
          -- a versão de 10 parâmetros, com casts explícitos (há duas versões de rpc_edit_reservation, como na 154)
          v_r := rpc_edit_reservation(
            p.reserva_id, nullif(v_ed -> 'p_details', 'null'::jsonb), (v_ed ->> 'p_quantity')::int,
            nullif(v_ed -> 'p_contact', 'null'::jsonb), null::jsonb, v_pago,
            nullif(v_ed -> 'p_proof', 'null'::jsonb), nullif(v_ed -> 'p_extra_data', 'null'::jsonb),
            null::reservation_status, p.user_id);
          perform public.fn_assistente_exige_sucesso(v_r);
        end if;
        if v_mv is null and v_ed is null then
          raise exception 'Não há nada a mudar.' using errcode = 'P0001';
        end if;
        v_res_id := p.reserva_id;
        v_texto := 'Reserva atualizada.';

      when 'cancelar' then
        v_r := rpc_cancel_reservation(p.reserva_id, p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_res_id := p.reserva_id;
        v_texto := 'Reserva cancelada (fica no histórico).';

      when 'descartar_rascunho' then
        select * into v_draft from reservation_drafts where id = p.alvo_id for update;
        if not found or v_draft.status <> 'pronta' then
          raise exception 'Essa reserva pronta já foi lançada ou descartada.' using errcode = 'P0001';
        end if;
        update reservation_drafts set status = 'descartada', resolved_by = p.user_id, resolved_at = now() where id = p.alvo_id;
        v_texto := 'Reserva pronta descartada.';

      when 'costume' then
        v_cli := coalesce((v_a ->> 'p_customer_id')::uuid, p.alvo_id);
        v_r := rpc_definir_endereco_de_costume(
          v_cli, (v_a ->> 'p_direction')::trip_direction, v_a ->> 'p_route_point_code', v_a ->> 'p_neighborhood',
          v_a ->> 'p_detail', v_a ->> 'p_dropoff_location', v_a ->> 'p_dropoff_area');
        perform public.fn_assistente_exige_sucesso(v_r);
        -- a RPC grava updated_by = auth.uid() (nulo com service_role): fica o ator real
        update customer_habitual_addresses set updated_by = p.user_id
         where customer_id = v_cli and direction = (v_a ->> 'p_direction')::trip_direction and deleted_at is null;
        v_texto := 'Endereço de costume guardado: vale nos próximos agendamentos.';

      when 'instruir_cliente' then
        v_r := rpc_instruir_sobre_cliente(coalesce((v_a ->> 'p_customer_id')::uuid, p.alvo_id), v_a ->> 'p_texto',
                                          coalesce((v_a ->> 'p_substituir')::boolean, false), p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'Instrução guardada.');

      when 'ensinar' then
        v_r := rpc_ensinar_ao_bot(v_a ->> 'p_tipo', v_a ->> 'p_titulo', v_a ->> 'p_conteudo', p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'O bot aprendeu.');

      when 'ensinar_lugar' then
        v_r := rpc_ensinar_lugar(v_a ->> 'p_cidade', v_a ->> 'p_nome', v_a ->> 'p_bairro', p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'O bot aprendeu.');

      when 'resolver_pendencia' then
        update support_tickets set status = 'resolvida', resolved_at = now(), resolved_by = p.user_id
         where id = p.alvo_id and status = 'aberta';
        if not found then
          raise exception 'Pendência não encontrada ou já resolvida.' using errcode = 'P0001';
        end if;
        v_texto := 'Pendência resolvida.';

      else
        raise exception 'Tipo de proposta desconhecido.' using errcode = 'P0001';
    end case;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    -- deadlock e falha de serialização não são falha da proposta: sobem, a transação inteira desfaz e a chamada pode repetir
    if v_state in ('40P01', '40001') then
      raise;
    end if;
    v_ok := false;
    v_res_id := null;
  end;

  -- 9) o resultado, gravado fora do sub-bloco (a falha não desfaz o registro dela)
  perform set_config('app.operacao_id', '', true);
  if v_ok then
    v_res_id := coalesce(v_res_id, p.reserva_id);
    v_ret := jsonb_build_object('success', true, 'codigo', 'CONCLUIDA', 'mensagem', v_texto, 'operacao_id', v_op.id,
                                'reserva_id', v_res_id, 'replay', false, 'antes', p.estado_original,
                                'depois', case when v_res_id is not null then public.fn_reserva_para_proposta(v_res_id) end);
    update bot_operacoes set estado = 'concluida', reservation_id = coalesce(v_res_id, reservation_id), resultado = v_ret
     where id = v_op.id;
    update assistente_propostas
       set estado = 'concluida', resultado = v_ret, operacao_id = v_op.id, decidida_por = v_ator, decidida_em = now(), motivo = null
     where id = p.id;
  else
    -- erro curto e sem número comprido (telefone, documento)
    v_msg := left(regexp_replace(coalesce(v_msg, 'A operação falhou.'), '\d{8,}', '***', 'g'), 300);
    v_codigo := coalesce((regexp_match(v_msg, '^(RESERVA_DUPLICADA|PAGAMENTO_SEM_VALOR):'))[1], 'FALHOU');
    v_ret := jsonb_build_object('success', false, 'codigo', v_codigo, 'mensagem', v_msg, 'operacao_id', v_op.id,
                                'reserva_id', p.reserva_id, 'replay', false);
    update bot_operacoes set estado = 'falhou', erro = v_msg, resultado = v_ret where id = v_op.id;
    update assistente_propostas
       set estado = 'falhou', resultado = v_ret, operacao_id = v_op.id, decidida_por = v_ator, decidida_em = now(), motivo = left(v_msg, 400)
     where id = p.id;
  end if;
  return v_ret;
end;
$$;
revoke all on function public.rpc_assistente_decidir(uuid, text, uuid, numeric) from public, anon, authenticated;
grant execute on function public.rpc_assistente_decidir(uuid, text, uuid, numeric) to service_role;
