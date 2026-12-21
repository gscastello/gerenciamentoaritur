-- Cancelamento do Arion sob a trava (A3, continuação da 156): fn_bot_pode_agir e rpc_cancel_reservation na MESMA
-- transação. Vale só para o caminho do atendente; painel, roteiro e revisor continuam em rpc_cancel_reservation.
create or replace function public.rpc_bot_cancelar_reserva(p_conversation_id uuid, p_reservation_id uuid, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare v_motivo text;
begin
  v_motivo := fn_bot_pode_agir(p_conversation_id);
  if v_motivo is not null then
    return jsonb_build_object('success', false, 'code', 'BOT_NAO_PODE_AGIR', 'message', 'O bot não pode agir: ' || v_motivo || '.');
  end if;
  return rpc_cancel_reservation(p_reservation_id, p_actor);
end;
$function$;

revoke all on function public.rpc_bot_cancelar_reserva(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.rpc_bot_cancelar_reserva(uuid, uuid, uuid) to service_role;
