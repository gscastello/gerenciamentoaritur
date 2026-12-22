-- 197 — rpc_bot_criar_reserva: preço vazio nunca vira R$ 0 (Arion, passo 1.8).
-- Corpo copiado de 156 (único que define a função); troca só o preço: sem p_unit_price (ou null) numa PASSAGEM grava
-- unit_price/total_price nulos e marca extra_data.a_confirmar com "valor" (a equipe confirma). Encomenda segue como era (0).
-- Preço explícito, inclusive 0 dito de propósito, é gravado como veio. Mesma assinatura (sem overload). Idempotente.
create or replace function public.rpc_bot_criar_reserva(p_conversation_id uuid, p_args jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare
  v_motivo text;
  v_tipo   reservation_type := coalesce((p_args->>'p_type')::reservation_type, 'passagem');
  v_preco  numeric := (p_args->>'p_unit_price')::numeric;
  v_extra  jsonb := coalesce(p_args->'p_extra_data', '{}'::jsonb);
begin
  v_motivo := fn_bot_pode_agir(p_conversation_id);
  if v_motivo is not null then
    return jsonb_build_object('success', false, 'code', 'BOT_NAO_PODE_AGIR', 'message', 'O bot não pode agir: ' || v_motivo || '.');
  end if;
  if v_preco is null then
    if v_tipo = 'passagem' then
      if jsonb_typeof(v_extra->'a_confirmar') is distinct from 'array' then
        v_extra := v_extra || jsonb_build_object('a_confirmar', '[]'::jsonb);
      end if;
      if not (v_extra->'a_confirmar') ? 'valor' then
        v_extra := jsonb_set(v_extra, '{a_confirmar}', (v_extra->'a_confirmar') || '["valor"]'::jsonb);
      end if;
    else
      v_preco := 0;
    end if;
  end if;
  return rpc_create_reservation(
    p_trip_date => (p_args->>'p_trip_date')::date,
    p_direction => (p_args->>'p_direction')::trip_direction,
    p_customer_name => p_args->>'p_customer_name',
    p_customer_phone => p_args->>'p_customer_phone',
    p_type => v_tipo,
    p_route_point_code => p_args->>'p_route_point_code',
    p_quantity => coalesce((p_args->>'p_quantity')::int, 1),
    p_unit_price => v_preco,
    p_payment_method => coalesce((p_args->>'p_payment_method')::payment_method, 'dinheiro'),
    p_pickup_neighborhood => p_args->>'p_pickup_neighborhood',
    p_pickup_detail => p_args->>'p_pickup_detail',
    p_street => p_args->>'p_street',
    p_reference_point => p_args->>'p_reference_point',
    p_dropoff_location => p_args->>'p_dropoff_location',
    p_pending_reason => p_args->>'p_pending_reason',
    p_status => coalesce((p_args->>'p_status')::reservation_status, 'confirmada'),
    p_extra_data => v_extra,
    p_whatsapp_source_message_id => p_args->>'p_whatsapp_source_message_id',
    p_created_by => (p_args->>'p_created_by')::uuid,
    p_dropoff_area => p_args->>'p_dropoff_area',
    p_dropoff_detail => p_args->>'p_dropoff_detail',
    p_customer_phone_secondary => p_args->>'p_customer_phone_secondary');
end;
$function$;

revoke all on function public.rpc_bot_criar_reserva(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.rpc_bot_criar_reserva(uuid, jsonb) to service_role;
