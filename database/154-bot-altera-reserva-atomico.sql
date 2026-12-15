-- Alteração de reserva pelo bot numa transação só (A1): modo de atendimento, vagas do bot e vendas fechadas
-- conferidos no destino, edição e auditoria juntas. Antes eram duas chamadas (viagem, depois quantidade) e uma
-- falha na segunda deixava a viagem já mudada. rpc_edit_reservation aplica a quantidade e depois move; o gatilho
-- de capacidade do move confere o destino já com a quantidade final, e qualquer recusa desfaz a edição inteira.
-- rpc_edit_reservation tem duas versões: a chamada usa a de 10 parâmetros, com casts explícitos.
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
begin
  if fn_effective_attendance_mode(p_conversation_id) <> 'ia' then
    return jsonb_build_object('success', false, 'message', 'Conversa em atendimento humano: o bot não altera reservas.');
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

  -- trava as viagens em ordem fixa (por id) para não cruzar com outra alteração
  perform 1 from trips where id in (v_res.trip_id, coalesce(v_new_trip, v_res.trip_id)) order by id for update;

  select count(*) into v_atual from reservation_passengers
    where reservation_id = p_reservation_id and status in ('confirmado', 'embarcado');
  v_final := coalesce(p_quantity, v_atual);

  -- passagem extra e lista de espera não ocupam vaga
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

revoke all on function public.rpc_bot_alterar_reserva(uuid, uuid, jsonb, jsonb, integer, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.rpc_bot_alterar_reserva(uuid, uuid, jsonb, jsonb, integer, jsonb, jsonb, uuid) to service_role;
