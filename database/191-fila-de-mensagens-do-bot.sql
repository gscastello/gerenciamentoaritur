-- Fila persistente de mensagens do Chatwoot (issue #831).
-- A mensagem é gravada ANTES de processar; se a Edge Function cair, a rotina (pg_cron) reprocessa.
-- Idempotente por (chatwoot_message_id, evento): o reenvio do webhook não cria segunda linha nem segunda resposta.
-- Sem grant para anon/authenticated: só a service_role (Edge Function) lê e escreve.

create table if not exists public.bot_fila_mensagens (
  id uuid primary key default gen_random_uuid(),
  chatwoot_message_id bigint not null,
  evento text not null default 'message_created',
  payload jsonb not null,
  status text not null default 'pendente' check (status in ('pendente', 'processando', 'feita', 'falhou')),
  tentativas integer not null default 0,
  proxima_tentativa_em timestamptz not null default now(),
  iniciada_em timestamptz,
  concluida_em timestamptz,
  ultimo_erro text,
  criada_em timestamptz not null default now(),
  unique (chatwoot_message_id, evento)
);
create index if not exists bot_fila_mensagens_abertas_idx on public.bot_fila_mensagens (proxima_tentativa_em) where status in ('pendente', 'processando');
alter table public.bot_fila_mensagens enable row level security; -- sem política: só o servidor
revoke all on public.bot_fila_mensagens from public, anon, authenticated;

-- grava a mensagem; devolve o id da linha (a existente, se o webhook foi reenviado)
create or replace function public.fn_fila_gravar(p_message_id bigint, p_evento text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into bot_fila_mensagens (chatwoot_message_id, evento, payload)
  values (p_message_id, p_evento, p_payload)
  on conflict (chatwoot_message_id, evento) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from bot_fila_mensagens where chatwoot_message_id = p_message_id and evento = p_evento;
  end if;
  return v_id;
end $$;

-- reivindica UMA linha: pendente já vencida, ou "processando" presa há mais de 5 min. Devolve o payload (ou nada).
create or replace function public.fn_fila_reivindicar(p_id uuid)
returns table (id uuid, payload jsonb, tentativas integer) language sql security definer set search_path = public as $$
  update bot_fila_mensagens f
     set status = 'processando', iniciada_em = now(), tentativas = f.tentativas + 1
   where f.id = p_id
     and ((f.status = 'pendente' and f.proxima_tentativa_em <= now())
       or (f.status = 'processando' and f.iniciada_em < now() - interval '5 minutes'))
  returning f.id, f.payload, f.tentativas
$$;

-- ids prontos para a rotina (pendentes vencidas ou presas), mais antigos primeiro; só o que tem mais de 1 min
create or replace function public.fn_fila_prontas(p_limite integer default 10)
returns setof uuid language sql stable security definer set search_path = public as $$
  select id from bot_fila_mensagens
   where criada_em < now() - interval '1 minute'
     and ((status = 'pendente' and proxima_tentativa_em <= now())
       or (status = 'processando' and iniciada_em < now() - interval '5 minutes'))
   order by criada_em
   limit greatest(1, least(coalesce(p_limite, 10), 50))
$$;

create or replace function public.fn_fila_concluir(p_id uuid)
returns void language sql security definer set search_path = public as $$
  update bot_fila_mensagens set status = 'feita', concluida_em = now(), ultimo_erro = null where id = p_id
$$;

create or replace function public.fn_fila_falhar(p_id uuid, p_erro text, p_status text, p_proxima timestamptz)
returns void language sql security definer set search_path = public as $$
  update bot_fila_mensagens
     set status = case when p_status = 'falhou' then 'falhou' else 'pendente' end,
         proxima_tentativa_em = coalesce(p_proxima, proxima_tentativa_em),
         ultimo_erro = left(p_erro, 500)
   where id = p_id
$$;

revoke all on function public.fn_fila_gravar(bigint, text, jsonb), public.fn_fila_reivindicar(uuid), public.fn_fila_prontas(integer),
  public.fn_fila_concluir(uuid), public.fn_fila_falhar(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_fila_gravar(bigint, text, jsonb), public.fn_fila_reivindicar(uuid), public.fn_fila_prontas(integer),
  public.fn_fila_concluir(uuid), public.fn_fila_falhar(uuid, text, text, timestamptz) to service_role;

-- Chave da rotina (mesmo padrão do revisor, database/97): token no Vault, só o hash na tabela
do $$
declare v_token text;
begin
  if not exists (select 1 from public.rotinas_chaves where nome = 'fila') then
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    perform vault.create_secret(v_token, 'rotina_fila_token', 'chave da rotina da fila de mensagens do bot (#831)');
    insert into public.rotinas_chaves (nome, hash) values ('fila', encode(extensions.digest(v_token, 'sha256'), 'hex'));
  end if;
end $$;

-- a cada minuto: a Edge Function reprocessa as presas; de madrugada: limpa as concluídas com mais de 14 dias
do $$
begin
  perform cron.unschedule('fila-de-mensagens') where exists (select 1 from cron.job where jobname = 'fila-de-mensagens');
  perform cron.schedule('fila-de-mensagens', '* * * * *', $job$
    select net.http_post(
      url := 'https://szwnsacgpsvioswrelqo.supabase.co/functions/v1/chatwoot-bot',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-rotina', (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_fila_token')),
      body := '{"rotina":"fila"}'::jsonb,
      timeout_milliseconds := 5000
    );
  $job$);
  perform cron.unschedule('fila-de-mensagens-limpeza') where exists (select 1 from cron.job where jobname = 'fila-de-mensagens-limpeza');
  perform cron.schedule('fila-de-mensagens-limpeza', '20 3 * * *',
    $job$ delete from public.bot_fila_mensagens where status = 'feita' and concluida_em < now() - interval '14 days' $job$);
end $$;
