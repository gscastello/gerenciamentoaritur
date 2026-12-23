-- 218-corretor-automatico-corrigir.sql — Corretor automático de reservas (#841), parte 2: corrigir, registrar e desfazer
-- NÃO aplicada em produção. Projeto: docs/arion-evolucao/corretor-automatico.md (§3.4 a §3.6, §6). Requer a 217 e a 211.
--
--   * fn_corretor_corrigir(p_pedido jsonb): UMA transação (service_role). Idempotente (chave), trava a reserva, confere prova
--     literal no banco, vaga, duplicidade, viagem que não saiu, preço (nunca R$ 0, valor de pessoa fica), limite do dia e 1 por reserva,
--     e a trava da conversa. Modo sombra: roda tudo e desfaz (raise CR001); só a decisão fica. Nunca cancela (A6).
--   * O aviso ao cliente NÃO é enviado aqui: vira tarefa 'comunicacao' aguardando liberação (bot_tarefas, 198/199), AGENTS §8.
--   * fn_corretor_registrar (por token): registrar/esperar, pendência única, causa e módulo.
--   * rpc_corretor_desfazer (admin) e fn_corretor_desfazer_auto (freio): só se a reserva está exatamente no 'depois'.
--     Desfazer = erro do Corretor: a categoria volta para sombra e 2 desfeitas em 14 dias põem tudo em sombra (§6).
-- Códigos de recusa: DESLIGADO, DADOS_INVALIDOS, RESERVA_NAO_ENCONTRADA, RESERVA_MUDOU, ENCOMENDA, RESERVA_INATIVA, SEM_ATOR,
--   VIAGEM_JA_SAIU, CATEGORIA_DESLIGADA, PROVA_NAO_CONFERE, EQUIPE_ATENDENDO, CONVERSA_ATIVA, TRANSFERIDA, EQUIPE_MEXEU_DEPOIS,
--   SEM_CONVERSA, LIMITE_DIA, JA_CORRIGIDA, SEM_MUDANCA, PONTO_INVALIDO, VIAGEM_CANCELADA, RESERVA_DUPLICADA, VENDAS_FECHADAS,
--   SEM_VAGA, DEPOIS_DIVERGE, EDICAO_RECUSADA, FALHOU. Aditiva e idempotente.

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------
-- a viagem ainda não saiu: agendada e (data futura, ou hoje mais de 2 h antes da primeira saída do sentido; segunda-feira ajustada)
create or replace function public.fn_corretor_viagem_aberta(p_data date, p_sentido trip_direction)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  with saida as (
    select (p_data + min(rp.base_time)) at time zone 'America/Fortaleza'
           - case when p_sentido = 'ida' and extract(dow from p_data) = 1 then
               coalesce((select make_interval(hours => (value ->> 'hours')::int) from settings
                          where key = 'monday_adjustment' and (value ->> 'active')::boolean), interval '0')
             else interval '0' end as em
      from route_points rp where rp.direction = p_sentido and rp.active and rp.deleted_at is null
  )
  select coalesce((select t.status = 'agendada' and t.finished_at is null from trips t
                    where t.trip_date = p_data and t.direction = p_sentido and t.deleted_at is null limit 1), true)
     and (p_data > (now() at time zone 'America/Fortaleza')::date
          or (p_data = (now() at time zone 'America/Fortaleza')::date
              and coalesce((select now() < em - interval '2 hours' from saida), false)))
$$;
revoke all on function public.fn_corretor_viagem_aberta(date, trip_direction) from public, anon, authenticated;
grant execute on function public.fn_corretor_viagem_aberta(date, trip_direction) to service_role;

-- null se cabe; senão o código. p_precisa = lugares a mais que a viagem precisa dar
create or replace function public.fn_corretor_vaga(p_data date, p_sentido trip_direction, p_precisa integer)
returns text language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v jsonb := fn_vagas_para_o_bot(p_data, p_sentido);
begin
  if coalesce((v ->> 'vendas_fechadas')::boolean, false) then return 'VENDAS_FECHADAS'; end if;
  if coalesce((v ->> 'available')::int, 0) < p_precisa then return 'SEM_VAGA'; end if;
  return null;
end $$;
revoke all on function public.fn_corretor_vaga(date, trip_direction, integer) from public, anon, authenticated;
grant execute on function public.fn_corretor_vaga(date, trip_direction, integer) to service_role;

-- ---------------------------------------------------------------------
-- fn_corretor_corrigir
--   p_pedido: {reservation_id, versao (updated_at lido na fila), correlation_id?, causa?, modulo?, preco_tabela? (chave presente,
--   nulo = tabela sem preço), antes? (fn_reserva_para_proposta), achados:[{campo, valor_correto, evidencia, mensagem_id}]}
--   campo: data | sentido | ponto | bairro | embarque | desembarque | quantidade. mensagem_id = bot_observations.id da fala do cliente.
--   devolve {success, estado: aplicada|sombra|recusada, codigo, decisao_id, aviso_necessario, replay, acao_sugerida}
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_corrigir(p_pedido jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_cfg jsonb := fn_corretor_cfg();
  v_did uuid := gen_random_uuid();
  v_rid uuid; v_versao timestamptz; v_corr uuid; v_chave text; v_ex corretor_decisoes;
  r reservations%rowtype; v_trip trips%rowtype; v_cust customers%rowtype;
  v_ponto_atual text; v_conv uuid; v_bot uuid;
  a jsonb; v_campo text; v_valor text; v_ev text; v_msg uuid; v_cat text; v_modo text; v_hprova timestamptz; v_t timestamptz;
  v_vistos text[] := '{}'; v_cats text[] := '{}'; v_cat_main text; v_sombra boolean := false;
  v_data date; v_sent trip_direction; v_ponto text; v_qtd integer; v_mudou_viagem boolean := false;
  v_det jsonb := '{}'::jsonb; v_move jsonb; v_extra jsonb; v_tab numeric; v_acf jsonb; v_humano boolean;
  v_trocou boolean := false; v_aviso_nec boolean := false; v_aviso text;
  v_pode jsonb; v_antes jsonb; v_depois jsonb; v_cod text; v_n integer; v_op uuid; v_corr_id uuid; v_r jsonb; v_precisa integer;
  v_msgerr text; v_state text; v_area text; v_tmp text; v_alvo_trip uuid; v_campos text[] := '{}';
begin
  begin
    v_rid := (p_pedido ->> 'reservation_id')::uuid;
    v_versao := (p_pedido ->> 'versao')::timestamptz;
    v_corr := coalesce(nullif(p_pedido ->> 'correlation_id', '')::uuid, gen_random_uuid());
  exception when others then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'DADOS_INVALIDOS', 'replay', false);
  end;
  if v_rid is null or v_versao is null or jsonb_typeof(p_pedido -> 'achados') is distinct from 'array'
     or jsonb_array_length(p_pedido -> 'achados') = 0 then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'DADOS_INVALIDOS', 'replay', false);
  end if;
  v_chave := 'corretor:' || v_rid || ':' || floor(extract(epoch from v_versao) * 1000000)::bigint
             || ':' || md5('corrigir' || (p_pedido -> 'achados')::text);

  -- 1) idempotência: o que foi aplicado ou desfeito não se refaz (sombra e recusa são reavaliadas)
  select * into v_ex from corretor_decisoes where chave = v_chave;
  if found then
    if v_ex.estado in ('aplicada', 'consolidada', 'desfeita') then
      return jsonb_build_object('success', true, 'estado', v_ex.estado, 'codigo', 'REPLAY', 'decisao_id', v_ex.id,
                                'aviso_necessario', v_ex.aviso = 'pendente', 'replay', true);
    end if;
    v_did := v_ex.id;
  end if;

  -- tudo daqui até o fim roda num bloco só: qualquer recusa (CR002) ou a sombra (CR001) desfaz o que foi escrito
  begin
    -- 2) liga
    if not coalesce((v_cfg ->> 'ligado')::boolean, true) then raise exception 'DESLIGADO' using errcode = 'CR002'; end if;

    -- 3) trava e estado esperado
    select * into r from reservations where id = v_rid and deleted_at is null for update;
    if not found then raise exception 'RESERVA_NAO_ENCONTRADA' using errcode = 'CR002'; end if;
    v_antes := fn_reserva_para_proposta(v_rid);
    if r.updated_at is distinct from v_versao
       or (p_pedido ? 'antes' and (v_antes - 'atualizada_em') is distinct from ((p_pedido -> 'antes') - 'atualizada_em')) then
      raise exception 'RESERVA_MUDOU' using errcode = 'CR002';
    end if;

    -- 4) proibições duras
    if r.type is distinct from 'passagem' then raise exception 'ENCOMENDA' using errcode = 'CR002'; end if;
    if r.status not in ('confirmada', 'pendente', 'espera') then raise exception 'RESERVA_INATIVA' using errcode = 'CR002'; end if;
    select * into v_trip from trips where id = r.trip_id;
    select code into v_ponto_atual from route_points where id = r.route_point_id;
    select * into v_cust from customers where id = r.customer_id;
    select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
    if v_bot is null then raise exception 'SEM_ATOR' using errcode = 'CR002'; end if;
    if not fn_corretor_viagem_aberta(v_trip.trip_date, v_trip.direction) then
      raise exception 'VIAGEM_JA_SAIU' using errcode = 'CR002';
    end if;
    select w.id into v_conv from whatsapp_conversations w
     where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(v_cust.phone)
     order by w.last_inbound_at desc nulls last limit 1;

    -- 5) achados: formato, categoria, modo e prova literal (segunda conferência, a primeira é da Edge Function)
    v_data := v_trip.trip_date; v_sent := v_trip.direction; v_ponto := v_ponto_atual; v_qtd := r.quantity;
    for a in select * from jsonb_array_elements(p_pedido -> 'achados') loop
      v_campo := a ->> 'campo'; v_valor := btrim(coalesce(a ->> 'valor_correto', '')); v_ev := coalesce(a ->> 'evidencia', '');
      if v_campo is null or v_campo not in ('data', 'sentido', 'ponto', 'bairro', 'embarque', 'desembarque', 'quantidade')
         or v_campo = any (v_vistos) or v_valor = '' then
        raise exception 'DADOS_INVALIDOS' using errcode = 'CR002';
      end if;
      v_vistos := v_vistos || v_campo;
      v_msg := nullif(a ->> 'mensagem_id', '')::uuid;
      if v_msg is null or fn_normalizar_local(v_ev) = '' or length(fn_normalizar_local(v_ev)) < 3 then
        raise exception 'PROVA_NAO_CONFERE' using errcode = 'CR002';
      end if;
      select o.created_at into v_t
        from bot_observations o join whatsapp_conversations w on w.id = o.conversation_id
       where o.id = v_msg and o.author = 'cliente' and w.deleted_at is null
         and w.telefone_variantes && fn_variantes_telefone(v_cust.phone)
         and position(fn_normalizar_local(v_ev) in fn_normalizar_local(o.content)) > 0
         and (v_campo not in ('data', 'sentido') or o.created_at > r.created_at);
      if not found then raise exception 'PROVA_NAO_CONFERE' using errcode = 'CR002'; end if;
      if v_campo in ('bairro', 'embarque', 'desembarque')
         and position(fn_normalizar_local(v_valor) in fn_normalizar_local(v_ev)) = 0 then
        raise exception 'PROVA_NAO_CONFERE' using errcode = 'CR002';  -- o valor tem de estar dentro da fala
      end if;
      v_hprova := greatest(coalesce(v_hprova, v_t), v_t);
      v_cat := case v_campo when 'embarque' then 'endereco' when 'desembarque' then 'endereco' else v_campo end;
      v_cats := v_cats || v_cat;
      v_modo := coalesce(v_cfg #>> array['categorias', v_cat], 'sombra');
      if v_modo = 'desligada' then raise exception 'CATEGORIA_DESLIGADA' using errcode = 'CR002'; end if;
      if v_modo <> 'aplicar' then v_sombra := true; end if;
      begin
        case v_campo
          when 'data' then if v_valor::date is distinct from v_data then v_data := v_valor::date; v_campos := v_campos || v_campo; end if;
          when 'sentido' then
            if v_valor not in ('ida', 'volta') then raise exception 'DADOS_INVALIDOS' using errcode = 'CR002'; end if;
            if v_valor::trip_direction is distinct from v_sent then v_sent := v_valor::trip_direction; v_campos := v_campos || v_campo; end if;
          when 'ponto' then if v_valor is distinct from v_ponto then v_ponto := v_valor; v_campos := v_campos || v_campo; end if;
          when 'quantidade' then
            if v_valor::int < 1 or v_valor::int > 30 then raise exception 'DADOS_INVALIDOS' using errcode = 'CR002'; end if;
            if v_valor::int is distinct from v_qtd then v_qtd := v_valor::int; v_campos := v_campos || v_campo; end if;
          when 'bairro' then
            if fn_normalizar_local(v_valor) is distinct from fn_normalizar_local(coalesce(r.pickup_neighborhood, '')) then
              v_det := v_det || jsonb_build_object('pickup_neighborhood', v_valor); v_campos := v_campos || v_campo;
              v_trocou := v_trocou or (btrim(coalesce(r.pickup_neighborhood, '')) <> ''
                                       and position(fn_normalizar_local(r.pickup_neighborhood) in fn_normalizar_local(v_valor)) = 0);
            end if;
          when 'embarque' then
            if fn_normalizar_local(v_valor) is distinct from fn_normalizar_local(coalesce(r.pickup_detail, '')) then
              v_det := v_det || jsonb_build_object('pickup_detail', v_valor); v_campos := v_campos || v_campo;
              v_trocou := v_trocou or (btrim(coalesce(r.pickup_detail, '')) <> ''
                                       and position(fn_normalizar_local(r.pickup_detail) in fn_normalizar_local(v_valor)) = 0);
            end if;
          when 'desembarque' then
            if fn_normalizar_local(v_valor) is distinct from fn_normalizar_local(coalesce(r.dropoff_location, '')) then
              v_det := v_det || jsonb_build_object('dropoff_location', v_valor); v_campos := v_campos || v_campo;
              v_trocou := v_trocou or (btrim(coalesce(r.dropoff_location, '')) <> ''
                                       and position(fn_normalizar_local(r.dropoff_location) in fn_normalizar_local(v_valor)) = 0);
            end if;
        end case;
      exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
        raise exception 'DADOS_INVALIDOS' using errcode = 'CR002';
      end;
    end loop;
    v_cat_main := (select c from unnest(array['data', 'sentido', 'ponto', 'quantidade', 'bairro', 'endereco']) c where c = any (v_cats) limit 1);
    if cardinality(v_campos) = 0 then raise exception 'SEM_MUDANCA' using errcode = 'CR002'; end if;
    if coalesce(v_cfg ->> 'modo', 'sombra') <> 'aplicar' then v_sombra := true; end if;

    -- 6) trava da conversa
    v_pode := fn_corretor_pode_agir(v_conv, v_rid, v_campos, v_hprova);
    if v_pode ->> 'acao' in ('esperar', 'registrar') then raise exception '%', v_pode ->> 'codigo' using errcode = 'CR002'; end if;
    if v_pode ->> 'acao' = 'sombra' then v_sombra := true; end if;

    -- 7) limites (só quando vai aplicar de verdade)
    if not v_sombra then
      select count(*) into v_n from corretor_decisoes
       where estado in ('aplicada', 'consolidada', 'desfeita') and acao = 'corrigir'
         and (criada_em at time zone 'America/Fortaleza')::date = (now() at time zone 'America/Fortaleza')::date;
      if v_n >= coalesce((v_cfg ->> 'limite_dia')::int, 10) then raise exception 'LIMITE_DIA' using errcode = 'CR002'; end if;
      if exists (select 1 from corretor_decisoes d where d.reservation_id = v_rid and d.estado in ('aplicada', 'consolidada')
                    and d.criada_em > now() - interval '30 days') then
        raise exception 'JA_CORRIGIDA' using errcode = 'CR002';
      end if;
    end if;

    -- 8) destino: ponto no sentido, viagem não cancelada nem já saída, duplicidade e vaga
    if v_data is distinct from v_trip.trip_date or v_sent is distinct from v_trip.direction or v_ponto is distinct from v_ponto_atual then
      if not exists (select 1 from route_points z where z.direction = v_sent and z.code = v_ponto and z.active and z.deleted_at is null) then
        raise exception 'PONTO_INVALIDO' using errcode = 'CR002';
      end if;
      v_move := jsonb_build_object('trip_date', v_data, 'direction', v_sent, 'route_point_code', v_ponto);
    end if;
    v_mudou_viagem := v_data is distinct from v_trip.trip_date or v_sent is distinct from v_trip.direction;
    if v_mudou_viagem then
      if exists (select 1 from trips x where x.trip_date = v_data and x.direction = v_sent and x.deleted_at is null and x.status = 'cancelada') then
        raise exception 'VIAGEM_CANCELADA' using errcode = 'CR002';
      end if;
      if not fn_corretor_viagem_aberta(v_data, v_sent) then raise exception 'VIAGEM_JA_SAIU' using errcode = 'CR002'; end if;
      if exists (select 1 from reservations o
                   join trips x on x.id = o.trip_id
                   join customers c2 on c2.id = o.customer_id
                  where x.trip_date = v_data and x.direction = v_sent and x.deleted_at is null and o.id <> r.id
                    and o.type = 'passagem' and o.deleted_at is null and o.status in ('confirmada', 'embarcado', 'pendente', 'espera')
                    and (o.customer_id = r.customer_id
                         or (v_cust.phone is not null and c2.phone = any (fn_variantes_telefone(v_cust.phone))))) then
        raise exception 'RESERVA_DUPLICADA' using errcode = 'CR002';
      end if;
    end if;
    if v_mudou_viagem or v_qtd > r.quantity then
      perform 1 from trips x where (x.trip_date = v_trip.trip_date and x.direction = v_trip.direction)
                                or (x.trip_date = v_data and x.direction = v_sent) order by x.id for update;
      v_precisa := case when v_mudou_viagem then v_qtd else v_qtd - r.quantity end;
      v_cod := fn_corretor_vaga(v_data, v_sent, v_precisa);
      if v_cod is not null then raise exception '%', v_cod using errcode = 'CR002'; end if;
    end if;
    if v_qtd is distinct from r.quantity then v_trocou := true; end if;

    -- 9) preço: só o da tabela (vindo do servidor). Valor posto por pessoa fica; sem preço na tabela, nunca R$ 0
    v_extra := jsonb_build_object('corretor', jsonb_build_object('decisao_id', v_did, 'mudancas', to_jsonb(v_campos)));
    if p_pedido ? 'preco_tabela' then
      v_tab := nullif(p_pedido ->> 'preco_tabela', '')::numeric;
      v_humano := exists (select 1 from audit_logs au
                           where au.entity_table = 'reservations' and au.entity_id = r.id
                             and au.performed_by is not null and au.performed_by is distinct from v_bot
                             and ((au.action = 'create' and au.after_data ->> 'unit_price' is not null)
                                  or (au.action in ('update', 'status_change')
                                      and au.before_data ->> 'unit_price' is distinct from au.after_data ->> 'unit_price')));
      if v_tab is null then
        v_acf := case when jsonb_typeof(r.extra_data -> 'a_confirmar') = 'array' then r.extra_data -> 'a_confirmar' else '[]'::jsonb end;
        if not v_acf ? 'valor' then v_acf := v_acf || '["valor"]'::jsonb; end if;
        v_extra := v_extra || jsonb_build_object('a_confirmar', v_acf);
      elsif (coalesce(r.unit_price, 0) = 0 or not v_humano) and r.unit_price is distinct from v_tab and v_tab > 0 then
        v_det := v_det || jsonb_build_object('unit_price', v_tab);
      end if;
    end if;

    -- 10) aviso ao cliente: dia, sentido, ponto, quantidade ou endereço TROCADO; completar endereço não avisa
    v_aviso_nec := (v_data is distinct from v_trip.trip_date or v_sent is distinct from v_trip.direction
                    or v_ponto is distinct from v_ponto_atual or v_trocou);
    v_aviso := case when v_aviso_nec then 'pendente' else 'nao_precisa' end;

    -- 11) a operação (motor 'corretor') e o marcador que a auditoria lê (195); depois a edição atômica (211)
    insert into bot_operacoes (chave, conversation_id, acao, reservation_id, estado, pedido, motor, pedido_por, confirmado_por, correlation_id)
    values ('corretor:' || v_did, v_conv, 'alterar', r.id, 'autorizada',
            jsonb_build_object('tipo', 'corretor', 'decisao_id', v_did, 'campos', to_jsonb(v_campos)), 'corretor', v_bot, v_bot, v_corr)
    returning id into v_op;
    update bot_operacoes set estado = 'em_execucao' where id = v_op;
    perform set_config('app.operacao_id', v_op::text, true);
    v_r := rpc_edit_reservation(r.id, nullif(v_det, '{}'::jsonb),
                                case when v_qtd is distinct from r.quantity then v_qtd end, null::jsonb, v_move, null::jsonb, null::jsonb,
                                v_extra, null::reservation_status, v_bot);
    if coalesce((v_r ->> 'success')::boolean, false) is not true then
      raise exception 'EDICAO_RECUSADA: %', coalesce(v_r ->> 'message', 'recusada') using errcode = 'P0001';
    end if;
    v_depois := fn_reserva_para_proposta(r.id);
    -- confere que o banco ficou como se pediu
    if (v_depois ->> 'data')::date is distinct from v_data or (v_depois ->> 'sentido') is distinct from v_sent::text
       or (v_depois ->> 'quantidade')::int is distinct from v_qtd
       or (v_move is not null and (v_depois ->> 'ponto') is distinct from v_ponto)
       or (v_det ? 'unit_price' and (v_depois ->> 'valor_unitario')::numeric is distinct from (v_det ->> 'unit_price')::numeric) then
      raise exception 'DEPOIS_DIVERGE' using errcode = 'P0001';
    end if;
    perform set_config('app.operacao_id', '', true);

    -- 12) sombra: tudo certo, mas desfaz (a decisão é gravada no handler)
    if v_sombra then raise exception 'SOMBRA' using errcode = 'CR001'; end if;

    update bot_operacoes set estado = 'concluida',
           resultado = jsonb_build_object('decisao_id', v_did, 'antes', v_antes, 'depois', v_depois) where id = v_op;
    insert into corretor_decisoes (id, chave, reservation_id, customer_id, conversation_id, acao, estado, categoria, versao, antes, depois,
                                   achados, causa, modulo, aviso, operacao_id, correlation_id, consolidar_em)
    values (v_did, v_chave, r.id, r.customer_id, v_conv, 'corrigir', 'aplicada', v_cat_main, v_versao, v_antes, v_depois,
            p_pedido -> 'achados', nullif(p_pedido ->> 'causa', ''), left(p_pedido ->> 'modulo', 80), v_aviso, v_op, v_corr, now() + interval '72 hours')
    on conflict (chave) do update
      set estado = 'aplicada', categoria = excluded.categoria, antes = excluded.antes, depois = excluded.depois, achados = excluded.achados,
          causa = excluded.causa, modulo = excluded.modulo, aviso = excluded.aviso, operacao_id = excluded.operacao_id,
          correlation_id = excluded.correlation_id, codigo_recusa = null, criada_em = now(), consolidar_em = excluded.consolidar_em;

    -- base de erros: só nomes de campo e valores de rota, nunca contato nem endereço
    v_area := case r.extra_data ->> 'origem' when 'agendado_equipe' then 'leitura_agendado' when 'atendente' then 'resposta_ao_cliente' else 'outro' end;
    insert into bot_correcoes (o_que_errou, o_certo, area, modulo, causa, conversation_id, origem_chave, reserva_id, status, resolvida_em, created_by)
    values ('Reserva diferente do pedido do cliente em: ' || array_to_string(v_campos, ', ') || '.',
            'Corrigido pelo Corretor: ' || array_to_string(array(
               select c || case c when 'data' then ' ' || v_data when 'sentido' then ' ' || v_sent when 'ponto' then ' ' || v_ponto
                                    when 'quantidade' then ' ' || v_qtd else '' end from unnest(v_campos) c), ', ') || '.',
            v_area, left(p_pedido ->> 'modulo', 80), nullif(p_pedido ->> 'causa', ''), v_conv, 'corretor:' || v_did, r.id, 'corrigida', now(), v_bot)
    on conflict (origem_chave) where origem_chave is not null do nothing
    returning id into v_corr_id;
    update corretor_decisoes set correcao_id = v_corr_id where id = v_did;
    -- fecha o que o sinal abriu (tarefa do auditor e pendência do revisor desta reserva)
    update bot_tarefas set estado = 'concluida', resultado = jsonb_build_object('resolvida_por', 'corretor')
     where tipo = 'auditor' and chave = 'auditor:' || r.id and estado = 'aguardando_humano';
    update support_tickets set status = 'resolvida', resolved_at = now(), meta = meta || jsonb_build_object('resolvida_por', 'corretor')
     where status = 'aberta' and meta ->> 'revisao_cliente' = r.customer_id::text;
    -- aviso: só a tarefa de comunicação, aguardando liberação (nada é enviado daqui)
    if v_aviso_nec then
      insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, dados)
      values ('comunicacao', 'corretor-aviso:' || v_did, 'Avisar o cliente da correção da reserva (aguarda liberação do dono).', 'bot', 1,
              'aguardando_humano', jsonb_build_object('decisao_id', v_did, 'reservation_id', r.id, 'motivo', 'aviso_do_corretor', 'campos', to_jsonb(v_campos)))
      on conflict (tipo, chave) do nothing;
    end if;
    return jsonb_build_object('success', true, 'estado', 'aplicada', 'codigo', 'APLICADA', 'decisao_id', v_did,
                              'aviso_necessario', v_aviso_nec, 'replay', false);
  exception
    when sqlstate 'CR001' then
      perform set_config('app.operacao_id', '', true);
      insert into corretor_decisoes (id, chave, reservation_id, customer_id, conversation_id, acao, estado, categoria, versao, antes, depois,
                                     achados, causa, modulo, correlation_id)
      values (v_did, v_chave, v_rid, v_cust.id, v_conv, 'corrigir', 'sombra', v_cat_main, v_versao, v_antes, v_depois,
              p_pedido -> 'achados', nullif(p_pedido ->> 'causa', ''), left(p_pedido ->> 'modulo', 80), v_corr)
      on conflict (chave) do update
        set estado = 'sombra', depois = excluded.depois, antes = excluded.antes, achados = excluded.achados, criada_em = now(), codigo_recusa = null;
      return jsonb_build_object('success', true, 'estado', 'sombra', 'codigo', 'SOMBRA', 'decisao_id', v_did,
                                'aviso_necessario', v_aviso_nec, 'replay', false);
    when others then
      get stacked diagnostics v_msgerr = message_text, v_state = returned_sqlstate;
      if v_state in ('40P01', '40001') then raise; end if;  -- deadlock/serialização: a chamada pode repetir
      perform set_config('app.operacao_id', '', true);
      if v_state = 'CR002' then
        v_cod := v_msgerr;
      elsif v_state in ('22P02', '22007', '22008', '22003') then
        v_cod := 'DADOS_INVALIDOS';
      elsif v_msgerr like 'EDICAO_RECUSADA:%' then
        v_cod := 'EDICAO_RECUSADA';
      elsif v_msgerr = 'DEPOIS_DIVERGE' then
        v_cod := 'DEPOIS_DIVERGE';
      else
        v_cod := 'FALHOU';
      end if;
      v_msgerr := left(regexp_replace(coalesce(v_msgerr, ''), '\d{8,}', '***', 'g'), 300);
      -- pausas e limites não ficam gravados (a reavaliação é normal); o resto fica no livro-razão
      if v_cod not in ('DESLIGADO', 'LIMITE_DIA', 'EQUIPE_ATENDENDO', 'CONVERSA_ATIVA', 'DADOS_INVALIDOS', 'RESERVA_NAO_ENCONTRADA')
         and r.id is not null then
        insert into corretor_decisoes (id, chave, reservation_id, customer_id, conversation_id, acao, estado, categoria, versao, antes, achados,
                                       codigo_recusa, nota, causa, modulo, correlation_id)
        values (v_did, v_chave, r.id, r.customer_id, v_conv, 'corrigir', 'recusada', v_cat_main, v_versao, v_antes, p_pedido -> 'achados',
                v_cod, case when v_cod in ('EDICAO_RECUSADA', 'FALHOU') then left(v_msgerr, 300) end,
                nullif(p_pedido ->> 'causa', ''), left(p_pedido ->> 'modulo', 80), v_corr)
        on conflict (chave) do update set estado = 'recusada', codigo_recusa = excluded.codigo_recusa, nota = excluded.nota, criada_em = now();
      end if;
      return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', v_cod, 'replay', false,
        'acao_sugerida', case when v_cod in ('EQUIPE_ATENDENDO', 'CONVERSA_ATIVA') then 'esperar'
                              when v_cod in ('RESERVA_MUDOU', 'DESLIGADO', 'LIMITE_DIA', 'DADOS_INVALIDOS', 'RESERVA_NAO_ENCONTRADA', 'SEM_MUDANCA') then null
                              else 'registrar' end);
  end;
end;
$function$;
revoke all on function public.fn_corretor_corrigir(jsonb) from public, anon, authenticated;
grant execute on function public.fn_corretor_corrigir(jsonb) to service_role;

-- ---------------------------------------------------------------------
-- fn_corretor_registrar (por token): registrar | esperar
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_registrar(
  p_token text, p_reservation_id uuid, p_versao timestamptz, p_acao text, p_motivo text, p_causa text, p_modulo text,
  p_nota text, p_correlation_id uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  r reservations%rowtype; v_chave text; v_ex corretor_decisoes; v_id uuid; v_nota text; v_bot uuid;
  v_motivos constant text[] := array['sem_erro', 'mudou_de_ideia_ja_certo', 'precisa_dono_preco', 'precisa_dono_vaga', 'cancelamento_sem_prova',
    'cancelamento_pedido', 'divergencia_sem_prova', 'equipe_mexeu_depois', 'fora_do_catalogo', 'conteudo_suspeito', 'ja_corrigido_por_pessoa'];
  v_causas constant text[] := array['leitura', 'regra', 'conhecimento_ausente', 'lugar_desconhecido', 'ferramenta', 'dado', 'transcricao', 'nao_e_erro'];
  v_urgente boolean; v_abre boolean;
begin
  if not public.fn_rotina_autorizada('corretor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  if p_acao not in ('registrar', 'esperar') or p_versao is null
     or (p_acao = 'registrar' and (p_motivo is null or p_motivo <> all (v_motivos)))
     or (p_causa is not null and p_causa <> all (v_causas)) then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS');
  end if;
  select * into r from reservations where id = p_reservation_id and deleted_at is null;
  if not found then return jsonb_build_object('success', false, 'codigo', 'RESERVA_NAO_ENCONTRADA'); end if;
  v_nota := left(regexp_replace(coalesce(p_nota, ''), '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 300);
  v_chave := 'corretor:' || r.id || ':' || floor(extract(epoch from p_versao) * 1000000)::bigint
             || ':' || md5(p_acao || coalesce(p_motivo, ''));
  select * into v_ex from corretor_decisoes where chave = v_chave;
  if found then
    return jsonb_build_object('success', true, 'estado', v_ex.estado, 'decisao_id', v_ex.id, 'replay', true);
  end if;
  insert into corretor_decisoes (chave, reservation_id, customer_id, acao, estado, versao, motivo, causa, modulo, nota, correlation_id, depois)
  values (v_chave, r.id, r.customer_id, p_acao, case p_acao when 'esperar' then 'esperando' else 'registrada' end, p_versao,
          p_motivo, p_causa, left(p_modulo, 80), nullif(v_nota, ''), p_correlation_id,
          case when p_motivo = 'ja_corrigido_por_pessoa' then fn_reserva_para_proposta(r.id) end)
  returning id into v_id;
  if p_acao = 'esperar' then
    return jsonb_build_object('success', true, 'estado', 'esperando', 'decisao_id', v_id, 'replay', false);
  end if;
  -- a causa vai para a correção aberta desta reserva (o status continua com a equipe)
  update bot_correcoes set causa = coalesce(causa, p_causa), modulo = coalesce(modulo, left(p_modulo, 80))
   where status = 'aberta' and reserva_id = r.id;
  if p_motivo in ('sem_erro', 'mudou_de_ideia_ja_certo') then
    update bot_tarefas set estado = 'concluida', resultado = jsonb_build_object('resolvida_por', 'corretor', 'motivo', p_motivo)
     where tipo = 'auditor' and chave = 'auditor:' || r.id and estado = 'aguardando_humano';
  end if;
  -- pendência única por reserva para o que só o dono resolve; urgente com viagem em até 24 h
  if p_motivo like 'precisa_dono_%' or p_motivo like 'cancelamento_%' or p_motivo = 'divergencia_sem_prova' then
    v_abre := not exists (select 1 from support_tickets s where s.status = 'aberta' and s.meta ->> 'corretor_reserva' = r.id::text);
    if v_abre then
      select (t.trip_date + time '00:00') at time zone 'America/Fortaleza' < now() + interval '24 hours' into v_urgente
        from trips t where t.id = r.trip_id;
      insert into support_tickets (source, customer_id, subject, detail, meta)
      values ('sistema', r.customer_id, 'Corretor: conferir reserva', coalesce(nullif(v_nota, ''), p_motivo),
              jsonb_build_object('corretor_reserva', r.id, 'motivo', p_motivo, 'urgente', coalesce(v_urgente, false)));
    end if;
  end if;
  return jsonb_build_object('success', true, 'estado', 'registrada', 'decisao_id', v_id, 'replay', false);
end $$;
revoke all on function public.fn_corretor_registrar(text, uuid, timestamptz, text, text, text, text, text, uuid) from public;
grant execute on function public.fn_corretor_registrar(text, uuid, timestamptz, text, text, text, text, text, uuid) to anon, authenticated, service_role;

-- a Edge Function conta o que aconteceu com o aviso liberado (enviado | falhou | desligado)
create or replace function public.fn_corretor_aviso_resolver(p_token text, p_decisao_id uuid, p_desfecho text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if not public.fn_rotina_autorizada('corretor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  if p_desfecho not in ('enviado', 'falhou', 'desligado') then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS');
  end if;
  update corretor_decisoes set aviso = p_desfecho where id = p_decisao_id and aviso = 'pendente';
  if not found then return jsonb_build_object('success', false, 'codigo', 'SEM_AVISO_PENDENTE'); end if;
  update bot_tarefas set estado = 'concluida', dados = coalesce(dados, '{}'::jsonb) - 'texto',
         resultado = jsonb_build_object('desfecho', p_desfecho)
   where tipo = 'comunicacao' and chave = 'corretor-aviso:' || p_decisao_id and estado = 'aguardando_humano';
  return jsonb_build_object('success', true);
end $$;
revoke all on function public.fn_corretor_aviso_resolver(text, uuid, text) from public;
grant execute on function public.fn_corretor_aviso_resolver(text, uuid, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- desfazer: aplica o 'antes' se a reserva está exatamente no 'depois'
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_desfazer_core(p_decisao_id uuid, p_actor uuid)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  d corretor_decisoes; r reservations%rowtype; v_bot uuid; v_op uuid; v_r jsonb; v_det jsonb := '{}'::jsonb; v_move jsonb; v_qtd integer;
  v_antes jsonb; v_depois jsonb; v_campos text[]; v_data date; v_sent trip_direction; v_cod text; v_precisa integer;
  v_trip trips%rowtype; v_n integer; v_cfg jsonb; v_msg text;
begin
  select * into d from corretor_decisoes where id = p_decisao_id for update;
  if not found then return jsonb_build_object('success', false, 'codigo', 'NAO_ENCONTRADA'); end if;
  if d.estado = 'desfeita' then return jsonb_build_object('success', true, 'codigo', 'REPLAY', 'replay', true); end if;
  if d.estado not in ('aplicada', 'consolidada') then return jsonb_build_object('success', false, 'codigo', 'NAO_APLICADA'); end if;
  select * into r from reservations where id = d.reservation_id and deleted_at is null for update;
  if not found or r.updated_at is distinct from (d.depois ->> 'atualizada_em')::timestamptz
     or (fn_reserva_para_proposta(r.id) - 'atualizada_em') is distinct from (d.depois - 'atualizada_em') then
    return jsonb_build_object('success', false, 'codigo', 'RESERVA_MUDOU');
  end if;
  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
  v_antes := d.antes; v_depois := d.depois;
  v_campos := array(select jsonb_array_elements_text(coalesce(
     (select o.pedido -> 'campos' from bot_operacoes o where o.id = d.operacao_id), '[]'::jsonb)));
  if 'bairro' = any (v_campos) then v_det := v_det || jsonb_build_object('pickup_neighborhood', v_antes ->> 'bairro'); end if;
  if 'embarque' = any (v_campos) then v_det := v_det || jsonb_build_object('pickup_detail', v_antes ->> 'embarque'); end if;
  if 'desembarque' = any (v_campos) then v_det := v_det || jsonb_build_object('dropoff_location', v_antes ->> 'desembarque'); end if;
  if (v_antes ->> 'valor_unitario') is distinct from (v_depois ->> 'valor_unitario') then
    v_det := v_det || jsonb_build_object('unit_price', (v_antes ->> 'valor_unitario')::numeric);
  end if;
  v_qtd := case when (v_antes ->> 'quantidade')::int is distinct from r.quantity then (v_antes ->> 'quantidade')::int end;
  v_data := (v_antes ->> 'data')::date; v_sent := (v_antes ->> 'sentido')::trip_direction;
  select * into v_trip from trips where id = r.trip_id;
  if v_data is distinct from v_trip.trip_date or v_sent is distinct from v_trip.direction or (v_antes ->> 'ponto') is distinct from (v_depois ->> 'ponto') then
    v_move := jsonb_build_object('trip_date', v_data, 'direction', v_sent, 'route_point_code', v_antes ->> 'ponto');
    if v_data is distinct from v_trip.trip_date or v_sent is distinct from v_trip.direction then
      if not fn_corretor_viagem_aberta(v_data, v_sent) then return jsonb_build_object('success', false, 'codigo', 'VIAGEM_JA_SAIU'); end if;
      perform 1 from trips x where (x.trip_date = v_trip.trip_date and x.direction = v_trip.direction)
                                or (x.trip_date = v_data and x.direction = v_sent) order by x.id for update;
      v_cod := fn_corretor_vaga(v_data, v_sent, coalesce(v_qtd, r.quantity));
      if v_cod is not null then return jsonb_build_object('success', false, 'codigo', v_cod); end if;
    end if;
  end if;
  if v_move is null and v_qtd is not null and v_qtd > r.quantity then
    v_cod := fn_corretor_vaga(v_trip.trip_date, v_trip.direction, v_qtd - r.quantity);
    if v_cod is not null then return jsonb_build_object('success', false, 'codigo', v_cod); end if;
  end if;

  insert into bot_operacoes (chave, conversation_id, acao, reservation_id, estado, pedido, motor, pedido_por, confirmado_por, correlation_id)
  values ('corretor-desfazer:' || d.id, d.conversation_id, 'alterar', r.id, 'autorizada',
          jsonb_build_object('tipo', 'corretor_desfazer', 'decisao_id', d.id), 'corretor', coalesce(p_actor, v_bot), coalesce(p_actor, v_bot), d.correlation_id)
  returning id into v_op;
  update bot_operacoes set estado = 'em_execucao' where id = v_op;
  perform set_config('app.operacao_id', v_op::text, true);
  v_r := rpc_edit_reservation(r.id, nullif(v_det, '{}'::jsonb), v_qtd, null::jsonb, v_move, null::jsonb, null::jsonb,
                              jsonb_build_object('corretor', jsonb_build_object('decisao_id', d.id, 'desfeita', true)), null::reservation_status, v_bot);
  if coalesce((v_r ->> 'success')::boolean, false) is not true then
    perform set_config('app.operacao_id', '', true);
    raise exception 'EDICAO_RECUSADA: %', coalesce(v_r ->> 'message', 'recusada') using errcode = 'P0001';
  end if;
  perform set_config('app.operacao_id', '', true);
  update bot_operacoes set estado = 'concluida', resultado = jsonb_build_object('decisao_id', d.id, 'desfeita', true) where id = v_op;
  update corretor_decisoes set estado = 'desfeita', desfeita_em = now(), desfeita_por = p_actor where id = d.id;
  -- o original avisou (ou ia avisar): desfazer é outra mudança, o aviso fica como tarefa aguardando liberação
  if d.aviso in ('pendente', 'enviado') then
    insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, dados)
    values ('comunicacao', 'corretor-aviso:' || d.id || ':desfeita', 'Avisar o cliente que a correção foi desfeita (aguarda liberação do dono).', 'bot', 1,
            'aguardando_humano', jsonb_build_object('decisao_id', d.id, 'reservation_id', r.id, 'motivo', 'aviso_do_corretor_desfeito'))
    on conflict (tipo, chave) do nothing;
  end if;
  -- freio: um erro numa categoria volta a categoria para sombra; 2 em 14 dias põem o corretor todo em sombra
  v_cfg := fn_corretor_cfg();
  if d.categoria is not null then
    update settings set value = jsonb_set(coalesce(value, '{}'::jsonb), array['categorias', d.categoria], '"sombra"'::jsonb, true)
     where key = 'corretor';
  end if;
  select count(*) into v_n from corretor_decisoes where estado = 'desfeita' and desfeita_em > now() - interval '14 days';
  if v_n >= 2 then
    update settings set value = jsonb_set(value, '{modo}', '"sombra"'::jsonb, true) where key = 'corretor';
  end if;
  return jsonb_build_object('success', true, 'codigo', 'DESFEITA', 'decisao_id', d.id, 'aviso_necessario', d.aviso in ('pendente', 'enviado'), 'replay', false);
end $function$;
revoke all on function public.fn_corretor_desfazer_core(uuid, uuid) from public, anon, authenticated;

-- app (admin) ou service_role com p_actor admin
create or replace function public.rpc_corretor_desfazer(p_decisao_id uuid, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_uid uuid := coalesce(auth.uid(), p_actor);
begin
  if v_uid is null or not exists (select 1 from users u where u.id = v_uid and u.role = 'admin' and u.active and u.deleted_at is null
                                    and not u.somente_leitura) then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO');
  end if;
  return fn_corretor_desfazer_core(p_decisao_id, v_uid);
end $$;
revoke all on function public.rpc_corretor_desfazer(uuid, uuid) from public, anon;
grant execute on function public.rpc_corretor_desfazer(uuid, uuid) to authenticated, service_role;

-- só o freio automático (cron/Edge Function com service_role)
create or replace function public.fn_corretor_desfazer_auto(p_decisao_id uuid, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  return fn_corretor_desfazer_core(p_decisao_id, null) || jsonb_build_object('motivo', left(p_motivo, 100));
end $$;
revoke all on function public.fn_corretor_desfazer_auto(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_corretor_desfazer_auto(uuid, text) to service_role;
