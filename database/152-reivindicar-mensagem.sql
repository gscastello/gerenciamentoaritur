-- Idempotência do webhook em um passo só: quem insere primeiro "reivindica" a mensagem.
-- Duas entregas do mesmo wa_message_id: uma recebe 'novo', a outra 'processado'.
-- Tipo que não é valor do enum (imagem, áudio, documento…) é guardado como 'text', senão o cast derrubaria a mensagem.
create or replace function fn_reivindicar_mensagem(
  p_conversation_id uuid, p_wa_message_id text, p_type text, p_content jsonb
) returns text
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into whatsapp_messages (conversation_id, wa_message_id, direction, message_type, content)
  values (p_conversation_id, nullif(p_wa_message_id, ''), 'inbound', (case when p_type in ('text','interactive','template','button','system') then p_type else 'text' end)::wa_message_type, coalesce(p_content, '{}'::jsonb))
  on conflict (wa_message_id) where wa_message_id is not null do nothing
  returning id into v_id;
  if v_id is null then return 'processado'; end if;
  update whatsapp_conversations set last_inbound_at = now() where id = p_conversation_id;
  return 'novo';
end $$;

revoke all on function fn_reivindicar_mensagem(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function fn_reivindicar_mensagem(uuid, text, text, jsonb) to service_role;
