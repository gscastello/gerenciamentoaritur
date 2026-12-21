-- 186 — Tela de Pedido: tudo o que se sabe de um pedido numa leitura só (equipe).
--
-- bot_pedidos não tem leitura para o app e bot_observations/bot_operacoes/auditoria_reservas são só
-- de admin; a tela precisa delas também para a atendente. Só leitura, só admin/atendente.
-- Idempotente.

create or replace function public.rpc_contexto_do_pedido(
  p_reservation_id uuid default null,
  p_ticket_id uuid default null
) returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_res_id uuid := p_reservation_id;
  v_conv uuid;
  v_fone text;
  v_fones text[];
  v_t record;
begin
  if not coalesce(fn_has_role(array['admin','atendente']::user_role[]), false) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;

  if p_ticket_id is not null then
    select phone, meta into v_t from support_tickets where id = p_ticket_id;
    v_fone := v_t.phone;
    if v_res_id is null and v_t.meta->>'reservation_id' ~ '^[0-9a-f-]{36}$' then
      v_res_id := (v_t.meta->>'reservation_id')::uuid;
    end if;
    if v_t.meta->>'conversation_id' ~ '^[0-9a-f-]{36}$' then
      v_conv := (v_t.meta->>'conversation_id')::uuid;
    end if;
  end if;

  if v_res_id is not null then
    select coalesce(f.telefone, v_fone) into v_fone from v_reservations_flat f where f.id = v_res_id;
  end if;
  v_fones := coalesce(fn_variantes_telefone(v_fone), '{}');
  v_fones := array_remove(v_fones, '');

  if v_conv is null and cardinality(v_fones) > 0 then
    select id into v_conv from whatsapp_conversations
      where deleted_at is null and telefone_variantes && v_fones
      order by last_message_at desc nulls last limit 1;
  end if;

  return jsonb_build_object(
    'success', true,
    'telefone', v_fone,
    'reserva_id', v_res_id,
    'reservas', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.data), '[]') from (
        select f.* from v_reservations_flat f
         where f.id = v_res_id
            or (f.telefone = any (v_fones) and f.status <> 'cancelada'
                and f.data >= (now() at time zone 'America/Fortaleza')::date - 1)
         order by (f.id = v_res_id) desc nulls last, f.data
         limit 8) x),
    'conversa', (
      select coalesce(jsonb_agg(jsonb_build_object('em', x.created_at, 'quem', x.author, 'texto', x.content)
                                order by x.created_at), '[]') from (
        select o.created_at, o.author, o.content from bot_observations o
         where o.conversation_id = v_conv
         order by o.created_at desc limit 60) x),
    'pedidos', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.atualizado_em desc), '[]') from (
        select p.id, p.status, p.itens, p.faltando, p.motivo_equipe, p.atualizado_em from bot_pedidos p
         where p.conversation_id = v_conv
         order by p.atualizado_em desc limit 3) x),
    'rascunhos', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc), '[]') from (
        select d.id, d.status, d.trip_date, d.direction, d.route_point_code, d.pickup_neighborhood,
               d.pickup_detail, d.dropoff_location, d.quantity, d.client_excerpt, d.notes, d.updated_at
          from reservation_drafts d
         where d.conversation_id = v_conv or d.reservation_id = v_res_id
         order by d.updated_at desc limit 5) x),
    'operacoes', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.criado_em desc), '[]') from (
        select o.id, o.acao, o.estado, o.pedido, o.verificacao, o.erro, o.criado_em from bot_operacoes o
         where o.reservation_id = v_res_id or o.conversation_id = v_conv
         order by o.criado_em desc limit 5) x),
    'auditoria', (
      select coalesce(jsonb_agg(jsonb_build_object('resultado', a.resultado, 'achado', a.achado, 'em', a.auditada_em)), '[]')
        from auditoria_reservas a where a.reservation_id = v_res_id),
    'pendencias', (
      select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from (
        select s.id, s.subject as assunto, s.detail, s.created_at from support_tickets s
         where s.status = 'aberta'
           and (s.id = p_ticket_id or fn_normalizar_telefone(s.phone) = any (v_fones))
         order by s.created_at desc limit 10) x)
  );
end;
$function$;

revoke all on function public.rpc_contexto_do_pedido(uuid, uuid) from public, anon;
grant execute on function public.rpc_contexto_do_pedido(uuid, uuid) to authenticated, service_role;
