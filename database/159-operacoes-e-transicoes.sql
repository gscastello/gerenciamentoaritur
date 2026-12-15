-- 159-operacoes-e-transicoes.sql — Arion 2.0, fase 3 (máquina de estados persistente)
--
-- Aditivo: nada no bot que está no ar usa estas tabelas ainda. Só service_role escreve; admin lê.
--   * bot_operacoes: uma ação do atendente (criar/alterar/cancelar/espera) com estado, resultado e releitura.
--   * bot_transicoes: histórico só de inserção das mudanças de estado (de bot_pedidos.status e bot_operacoes.estado).
--   * gatilho BEFORE UPDATE recusa transição inválida (espelha operacaoPura.ts).
--   * rpc_operacao_registrar: upsert pela chave (idempotente); 'concluida' nunca muda.
-- Idempotente.

create table if not exists public.bot_operacoes (
  id uuid primary key default gen_random_uuid(),
  chave text not null unique,
  conversation_id uuid references public.whatsapp_conversations (id),
  pedido_id uuid references public.bot_pedidos (id),
  acao text not null check (acao in ('criar', 'alterar', 'cancelar', 'espera')),
  reservation_id uuid,
  estado text not null check (estado in ('autorizada', 'em_execucao', 'concluida', 'parcialmente_concluida', 'falhou', 'interrompida')),
  pedido jsonb,
  resultado jsonb,
  verificacao jsonb,
  erro text,
  mensagem_id bigint,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists idx_bot_operacoes_conversa on public.bot_operacoes (conversation_id, criado_em desc);
create index if not exists idx_bot_operacoes_em_execucao on public.bot_operacoes (estado, atualizado_em) where estado = 'em_execucao';

create table if not exists public.bot_transicoes (
  id bigserial primary key,
  entidade text not null check (entidade in ('pedido', 'operacao')),
  entidade_id uuid not null,
  de text,
  para text,
  motivo text,
  em timestamptz not null default now()
);
create index if not exists idx_bot_transicoes_entidade on public.bot_transicoes (entidade, entidade_id, em);

alter table public.bot_operacoes enable row level security;
alter table public.bot_transicoes enable row level security;
revoke all on public.bot_operacoes from anon, authenticated, public;
revoke all on public.bot_transicoes from anon, authenticated, public;
revoke all on sequence public.bot_transicoes_id_seq from anon, authenticated, public;
grant select on public.bot_operacoes to authenticated;
grant select on public.bot_transicoes to authenticated;
grant all on public.bot_operacoes to service_role;
grant select, insert on public.bot_transicoes to service_role;
grant usage on sequence public.bot_transicoes_id_seq to service_role;
revoke update, delete, truncate on public.bot_transicoes from service_role;
drop policy if exists bot_operacoes_select on public.bot_operacoes;
create policy bot_operacoes_select on public.bot_operacoes for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));
drop policy if exists bot_transicoes_select on public.bot_transicoes;
create policy bot_transicoes_select on public.bot_transicoes for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));

drop trigger if exists trg_somente_leitura on public.bot_operacoes;
create trigger trg_somente_leitura before insert or update or delete on public.bot_operacoes
  for each statement execute function public.fn_trava_somente_leitura();
drop trigger if exists trg_somente_leitura on public.bot_transicoes;
create trigger trg_somente_leitura before insert or update or delete on public.bot_transicoes
  for each statement execute function public.fn_trava_somente_leitura();

-- histórico imutável: nem service_role altera ou apaga
create or replace function public.fn_bot_transicoes_imutavel()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  raise exception 'bot_transicoes só aceita inserção.' using errcode = '25006';
end;
$$;
revoke all on function public.fn_bot_transicoes_imutavel() from public, anon, authenticated;
drop trigger if exists trg_transicoes_imutavel on public.bot_transicoes;
create trigger trg_transicoes_imutavel before update or delete on public.bot_transicoes
  for each row execute function public.fn_bot_transicoes_imutavel();

-- transição válida de estado de operação (espelha operacaoPura.podeTransicionar)
create or replace function public.fn_operacao_transicao_valida(p_de text, p_para text)
returns boolean language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case p_de
    when 'autorizada' then p_para in ('em_execucao', 'interrompida')
    when 'em_execucao' then p_para in ('concluida', 'parcialmente_concluida', 'falhou', 'interrompida')
    when 'interrompida' then p_para in ('concluida', 'falhou')
    else false
  end;
$$;
revoke all on function public.fn_operacao_transicao_valida(text, text) from public, anon, authenticated;
grant execute on function public.fn_operacao_transicao_valida(text, text) to service_role;

create or replace function public.fn_operacao_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.estado is distinct from old.estado and not fn_operacao_transicao_valida(old.estado, new.estado) then
    raise exception 'Transição inválida de operação: % -> %', old.estado, new.estado using errcode = '23514';
  end if;
  new.atualizado_em := now();
  return new;
end;
$$;
revoke all on function public.fn_operacao_confere_transicao() from public, anon, authenticated;
drop trigger if exists trg_operacao_confere on public.bot_operacoes;
create trigger trg_operacao_confere before update on public.bot_operacoes
  for each row execute function public.fn_operacao_confere_transicao();

create or replace function public.fn_bot_registra_transicao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if tg_table_name = 'bot_pedidos' then
    insert into bot_transicoes (entidade, entidade_id, de, para) values ('pedido', new.id, old.status, new.status);
  elsif tg_op = 'INSERT' then
    insert into bot_transicoes (entidade, entidade_id, de, para) values ('operacao', new.id, null, new.estado);
  else
    insert into bot_transicoes (entidade, entidade_id, de, para, motivo) values ('operacao', new.id, old.estado, new.estado, left(new.erro, 400));
  end if;
  return null;
end;
$$;
revoke all on function public.fn_bot_registra_transicao() from public, anon, authenticated;

drop trigger if exists trg_pedido_transicao on public.bot_pedidos;
create trigger trg_pedido_transicao after update of status on public.bot_pedidos
  for each row when (old.status is distinct from new.status) execute function public.fn_bot_registra_transicao();
drop trigger if exists trg_operacao_transicao_ins on public.bot_operacoes;
create trigger trg_operacao_transicao_ins after insert on public.bot_operacoes
  for each row execute function public.fn_bot_registra_transicao();
drop trigger if exists trg_operacao_transicao_upd on public.bot_operacoes;
create trigger trg_operacao_transicao_upd after update of estado on public.bot_operacoes
  for each row when (old.estado is distinct from new.estado) execute function public.fn_bot_registra_transicao();

-- p_dados: {pedido, resultado, verificacao, erro, pedido_id}. Upsert pela chave; 'concluida' devolve sem mudar.
create or replace function public.rpc_operacao_registrar(
  p_chave text, p_conversation_id uuid, p_acao text, p_reservation_id uuid, p_estado text,
  p_dados jsonb default '{}'::jsonb, p_mensagem_id bigint default null)
returns public.bot_operacoes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  d jsonb := coalesce(p_dados, '{}'::jsonb);
  v public.bot_operacoes;
begin
  select * into v from bot_operacoes where chave = p_chave for update;
  if found then
    if v.estado = 'concluida' then
      return v;
    end if;
    update bot_operacoes
       set estado = p_estado,
           reservation_id = coalesce(p_reservation_id, reservation_id),
           pedido = coalesce(d -> 'pedido', pedido),
           resultado = coalesce(d -> 'resultado', resultado),
           verificacao = coalesce(d -> 'verificacao', verificacao),
           erro = coalesce(d ->> 'erro', erro)
     where id = v.id
     returning * into v;
    return v;
  end if;
  insert into bot_operacoes (chave, conversation_id, pedido_id, acao, reservation_id, estado, pedido, resultado, verificacao, erro, mensagem_id)
  values (p_chave, p_conversation_id, nullif(d ->> 'pedido_id', '')::uuid, p_acao, p_reservation_id, p_estado,
          d -> 'pedido', d -> 'resultado', d -> 'verificacao', d ->> 'erro', p_mensagem_id)
  on conflict (chave) do nothing
  returning * into v;
  if v.id is null then
    select * into v from bot_operacoes where chave = p_chave;
  end if;
  return v;
end;
$$;
revoke all on function public.rpc_operacao_registrar(text, uuid, text, uuid, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.rpc_operacao_registrar(text, uuid, text, uuid, text, jsonb, bigint) to service_role;
