-- 158 — Processamento da mensagem (Arion 2.0, fase 3): a mensagem de entrada passa a ter estado.
-- Antes, ela virava "processada" ao ser reivindicada (152); se a função morresse depois, ninguém sabia.
-- Colunas nulas (linhas antigas ficam nulas, sem reescrever a tabela); contrato de fn_reivindicar_mensagem
-- continua 'novo'/'processado'.
alter table whatsapp_messages
  add column if not exists processamento text,
  add column if not exists tentativas smallint,
  add column if not exists processado_em timestamptz,
  add column if not exists erro text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_messages_processamento_chk') then
    alter table whatsapp_messages add constraint whatsapp_messages_processamento_chk
      check (processamento is null or processamento in ('em_processamento','concluida','falhou','ignorada')) not valid;
    alter table whatsapp_messages validate constraint whatsapp_messages_processamento_chk;
  end if;
end $$;

create index if not exists idx_whatsapp_messages_em_processamento
  on whatsapp_messages (created_at) where processamento = 'em_processamento';

create or replace function fn_reivindicar_mensagem(
  p_conversation_id uuid, p_wa_message_id text, p_type text, p_content jsonb
) returns text
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into whatsapp_messages (conversation_id, wa_message_id, direction, message_type, content, processamento, tentativas)
  values (p_conversation_id, nullif(p_wa_message_id, ''), 'inbound', (case when p_type in ('text','interactive','template','button','system') then p_type else 'text' end)::wa_message_type, coalesce(p_content, '{}'::jsonb), 'em_processamento', 1)
  on conflict (wa_message_id) where wa_message_id is not null do nothing
  returning id into v_id;
  if v_id is null then return 'processado'; end if;
  update whatsapp_conversations set last_inbound_at = now() where id = p_conversation_id;
  return 'novo';
end $$;

-- Marca o desfecho. Só sai de 'em_processamento'; devolve false se não achou (ex.: mensagem sem id).
create or replace function fn_mensagem_concluir(p_wa_message_id text, p_estado text, p_erro text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if p_estado not in ('concluida','falhou','ignorada') then raise exception 'estado invalido: %', p_estado; end if;
  update whatsapp_messages
     set processamento = p_estado, processado_em = now(), erro = left(p_erro, 300)
   where wa_message_id = nullif(p_wa_message_id, '') and direction = 'inbound' and processamento = 'em_processamento';
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

create or replace function rpc_mensagens_paradas(p_minutos int)
returns table (id uuid, conversation_id uuid, wa_message_id text, created_at timestamptz, tentativas smallint)
language sql security definer set search_path = public as $$
  select m.id, m.conversation_id, m.wa_message_id, m.created_at, m.tentativas
    from whatsapp_messages m
   where m.processamento = 'em_processamento' and m.created_at < now() - make_interval(mins => greatest(p_minutos, 0))
   order by m.created_at limit 200;
$$;

revoke all on function fn_reivindicar_mensagem(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function fn_mensagem_concluir(text, text, text) from public, anon, authenticated;
revoke all on function rpc_mensagens_paradas(int) from public, anon, authenticated;
grant execute on function fn_reivindicar_mensagem(uuid, text, text, jsonb) to service_role;
grant execute on function fn_mensagem_concluir(text, text, text) to service_role;
grant execute on function rpc_mensagens_paradas(int) to service_role;
