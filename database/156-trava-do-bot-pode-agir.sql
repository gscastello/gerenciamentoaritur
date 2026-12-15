-- Trava do Arion (A3): o bot só grava se a conversa está com ele. Vale SÓ para os caminhos novos do atendente
-- (rpc_bot_criar_reserva e rpc_bot_alterar_reserva); o leitor do "Agendado ☑️", o painel e a regra de sombra do TS
-- não mudam. fn_bot_pode_agir tem "for share" na conversa: serializa com rpc_transfer_to_human (que dá update
-- na mesma linha), então uma transferência concorrente ou espera ou é vista.
alter table public.whatsapp_conversations add column if not exists equipe_escreveu_em timestamptz;

-- devolve null se pode agir, ou o motivo da recusa
create or replace function public.fn_bot_pode_agir(p_conversation_id uuid) returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_conv   whatsapp_conversations%rowtype;
  v_ligado boolean;
begin
  select * into v_conv from whatsapp_conversations where id = p_conversation_id and deleted_at is null for share;
  if not found then return 'conversa não encontrada'; end if;
  if fn_effective_attendance_mode(p_conversation_id) <> 'ia' then
    return 'conversa em atendimento humano';
  end if;
  if v_conv.equipe_escreveu_em is not null and v_conv.equipe_escreveu_em > now() - interval '10 minutes' then
    return 'a equipe escreveu na conversa há menos de 10 minutos';
  end if;
  -- piloto só vale quando está ligado (hoje desligado); fora da lista, o bot não grava
  select coalesce((value #>> '{piloto,ligado}')::boolean, false) into v_ligado from settings where key = 'bot_autonomia';
  if coalesce(v_ligado, false) and not coalesce(fn_piloto_vale(v_conv.phone), false) then
    return 'passageiro fora do piloto';
  end if;
  return null;
end;
$function$;

revoke all on function public.fn_bot_pode_agir(uuid) from public, anon, authenticated;
grant execute on function public.fn_bot_pode_agir(uuid) to service_role;

-- mesma assinatura da 154 (sem overload): troca a checagem de modo pela trava completa
create or replace function public.rpc_bot_alterar_reserva(
  p_conversation_id uuid, p_reservation_id uuid, p_details jsonb, p_move jsonb,
  p_quantity integer, p_extra jsonb, p_resumo jsonb, p_actor uuid
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_res        reservations%rowtype;
  v_new_trip   uuid;
  v_alvo_data  date;
  v_alvo_dir   trip_direction;
  v_atual      integer;
  v_final      integer;
  v_precisa    integer;
  v_vagas      jsonb;
  v_outra      boolean := false;
  v_r          jsonb;
  v_motivo     text;
begin
  v_motivo := fn_bot_pode_agir(p_conversation_id);
  if v_motivo is not null then
    return jsonb_build_object('success', false, 'code', 'BOT_NAO_PODE_AGIR', 'message', 'O bot não pode agir: ' || v_motivo || '.');
  end if;

  select * into v_res from reservations where id = p_reservation_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Reserva não encontrada.');
  end if;
  if v_res.status not in ('confirmada', 'pendente', 'espera') then
    return jsonb_build_object('success', false, 'message', 'A reserva não está ativa.');
  end if;

  select trip_date, direction into v_alvo_data, v_alvo_dir from trips where id = v_res.trip_id;
  if p_move is not null and (p_move ? 'trip_date') then
    v_alvo_data := (p_move->>'trip_date')::date;
    v_alvo_dir  := (p_move->>'direction')::trip_direction;
    select id into v_new_trip from trips where trip_date = v_alvo_data and direction = v_alvo_dir and deleted_at is null;
    v_outra := v_new_trip is distinct from v_res.trip_id;
  end if;

  perform 1 from trips where id in (v_res.trip_id, coalesce(v_new_trip, v_res.trip_id)) order by id for update;

  select count(*) into v_atual from reservation_passengers
    where reservation_id = p_reservation_id and status in ('confirmado', 'embarcado');
  v_final := coalesce(p_quantity, v_atual);

  if v_res.status <> 'espera' and not fn_is_extra(v_res.extra_data) then
    v_precisa := case when v_outra then v_final else v_final - v_atual end;
    if v_outra or v_precisa > 0 then
      v_vagas := fn_vagas_para_o_bot(v_alvo_data, v_alvo_dir);
      if (v_vagas->>'vendas_fechadas')::boolean then
        return jsonb_build_object('success', false, 'message', 'VENDAS_FECHADAS: a equipe fechou as vendas dessa viagem.');
      end if;
      if v_precisa > (v_vagas->>'available')::int then
        return jsonb_build_object('success', false, 'message', 'Não há vagas para essa mudança.');
      end if;
    end if;
  end if;

  v_r := rpc_edit_reservation(
    p_reservation_id, p_details, p_quantity, null::jsonb, p_move, null::jsonb, null::jsonb, p_extra,
    null::reservation_status, p_actor);
  if coalesce((v_r->>'success')::boolean, false) is not true then
    return v_r;
  end if;

  insert into audit_logs (entity_table, entity_id, action, after_data, performed_by)
    values ('reservations', p_reservation_id, 'update',
            jsonb_build_object('acao', 'alterada', 'origem', 'whatsapp', 'mudou', coalesce(p_resumo, '[]'::jsonb)), p_actor);
  return jsonb_build_object('success', true, 'message', 'edited');
end;
$function$;

-- criação do Arion: trava e depois a rpc_create_reservation, na mesma transação (os campos vêm em p_args com os
-- nomes dos parâmetros da rpc_create_reservation)
create or replace function public.rpc_bot_criar_reserva(p_conversation_id uuid, p_args jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare v_motivo text;
begin
  v_motivo := fn_bot_pode_agir(p_conversation_id);
  if v_motivo is not null then
    return jsonb_build_object('success', false, 'code', 'BOT_NAO_PODE_AGIR', 'message', 'O bot não pode agir: ' || v_motivo || '.');
  end if;
  return rpc_create_reservation(
    p_trip_date => (p_args->>'p_trip_date')::date,
    p_direction => (p_args->>'p_direction')::trip_direction,
    p_customer_name => p_args->>'p_customer_name',
    p_customer_phone => p_args->>'p_customer_phone',
    p_type => coalesce((p_args->>'p_type')::reservation_type, 'passagem'),
    p_route_point_code => p_args->>'p_route_point_code',
    p_quantity => coalesce((p_args->>'p_quantity')::int, 1),
    p_unit_price => coalesce((p_args->>'p_unit_price')::numeric, 0),
    p_payment_method => coalesce((p_args->>'p_payment_method')::payment_method, 'dinheiro'),
    p_pickup_neighborhood => p_args->>'p_pickup_neighborhood',
    p_pickup_detail => p_args->>'p_pickup_detail',
    p_street => p_args->>'p_street',
    p_reference_point => p_args->>'p_reference_point',
    p_dropoff_location => p_args->>'p_dropoff_location',
    p_pending_reason => p_args->>'p_pending_reason',
    p_status => coalesce((p_args->>'p_status')::reservation_status, 'confirmada'),
    p_extra_data => coalesce(p_args->'p_extra_data', '{}'::jsonb),
    p_whatsapp_source_message_id => p_args->>'p_whatsapp_source_message_id',
    p_created_by => (p_args->>'p_created_by')::uuid,
    p_dropoff_area => p_args->>'p_dropoff_area',
    p_dropoff_detail => p_args->>'p_dropoff_detail',
    p_customer_phone_secondary => p_args->>'p_customer_phone_secondary');
end;
$function$;

revoke all on function public.rpc_bot_criar_reserva(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.rpc_bot_criar_reserva(uuid, jsonb) to service_role;
