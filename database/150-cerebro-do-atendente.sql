-- 150-cerebro-do-atendente.sql — issue #654 (atendente fase 1, tarefa 1)
--
-- Onde o atendente guarda o que sabe: o PEDIDO em andamento (tabela nova), a FICHA do cliente
-- (bot_customer_notes.ficha) e o CADERNO (bot_knowledge oficial + bot_learnings lições). Nada daqui é
-- chamado pelo bot que está no ar. Nada para anon; o pedido só é lido e gravado pelas RPCs. Idempotente.

create table if not exists public.bot_pedidos (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.whatsapp_conversations(id),
  chatwoot_conversation_id bigint,
  customer_id uuid references public.customers(id),
  phone text,
  status text not null default 'aberto'
    check (status in ('aberto', 'esperando_cliente', 'esperando_sim', 'gravado', 'com_equipe', 'desistiu', 'expirado')),
  itens jsonb not null default '[]'::jsonb check (jsonb_typeof(itens) = 'array'), -- {acao, reservation_id?, campos, prova}
  faltando text[] not null default '{}',
  perguntas jsonb not null default '[]'::jsonb,
  resumo_enviado jsonb,
  sim_message_id bigint,
  reservation_ids uuid[] not null default '{}',
  motivo_equipe text,
  ultima_mensagem_id bigint,
  versao int not null default 1,
  atualizado_por uuid,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create unique index if not exists uq_bot_pedidos_aberto on public.bot_pedidos (conversation_id)
  where status in ('aberto', 'esperando_cliente', 'esperando_sim');

alter table public.bot_pedidos enable row level security;
revoke all on public.bot_pedidos from anon, authenticated, public;
grant all on public.bot_pedidos to service_role;
drop trigger if exists trg_somente_leitura on public.bot_pedidos;
create trigger trg_somente_leitura before insert or update or delete on public.bot_pedidos
  for each statement execute function fn_trava_somente_leitura();

-- ficha: {costume: [...], enderecos: [...], marca_para: [{customer_id, confirmada_em}]}; cada item leva
-- origem (equipe|cliente|conversa) e em; remover = marcar arquivado_em, nunca apagar.
alter table public.bot_customer_notes add column if not exists ficha jsonb not null default '{}'::jsonb;

-- preço e horário NÃO entram no caderno: vêm do banco na hora
alter table public.bot_knowledge add column if not exists categoria text not null default 'regra'
  check (categoria in ('regra', 'lugar', 'jeito_de_falar', 'exemplo', 'politica'));

-- p_versao = 0 abre o pedido; senão grava só se for a versão atual do pedido aberto da conversa.
-- p_extra: perguntas, resumo_enviado, sim_message_id, reservation_ids, motivo_equipe, ultima_mensagem_id.
create or replace function public.rpc_pedido_salvar(
  p_conversation_id uuid, p_itens jsonb, p_faltando text[], p_status text, p_versao int,
  p_extra jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_versao int; e jsonb := coalesce(p_extra, '{}'::jsonb);
begin
  if not (coalesce(fn_has_role(array['admin', 'atendente']::user_role[]), false)
          or session_user = 'postgres' or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;

  if p_versao = 0 then
    begin
      insert into bot_pedidos (conversation_id, chatwoot_conversation_id, customer_id, phone, versao)
      select w.id, w.chatwoot_conversation_id, w.customer_id, fn_normalizar_telefone(w.phone), 0
        from whatsapp_conversations w where w.id = p_conversation_id
      returning id into v_id;
    exception when unique_violation then
      return jsonb_build_object('success', false, 'message', 'pedido mudou');
    end;
    if v_id is null then
      return jsonb_build_object('success', false, 'message', 'Conversa não encontrada.');
    end if;
  end if;

  update bot_pedidos set
    itens = coalesce(p_itens, itens),
    faltando = coalesce(p_faltando, faltando),
    status = coalesce(p_status, status),
    perguntas = coalesce(e -> 'perguntas', perguntas),
    resumo_enviado = case when e ? 'resumo_enviado' then nullif(e -> 'resumo_enviado', 'null'::jsonb) else resumo_enviado end,
    sim_message_id = case when e ? 'sim_message_id' then (e ->> 'sim_message_id')::bigint else sim_message_id end,
    reservation_ids = case when e ? 'reservation_ids'
      then array(select x::uuid from jsonb_array_elements_text(e -> 'reservation_ids') x) else reservation_ids end,
    motivo_equipe = case when e ? 'motivo_equipe' then e ->> 'motivo_equipe' else motivo_equipe end,
    ultima_mensagem_id = coalesce((e ->> 'ultima_mensagem_id')::bigint, ultima_mensagem_id),
    versao = versao + 1,
    atualizado_por = auth.uid(),
    atualizado_em = now()
  where conversation_id = p_conversation_id
    and status in ('aberto', 'esperando_cliente', 'esperando_sim')
    and versao = p_versao
  returning id, versao into v_id, v_versao;

  if not found then
    return jsonb_build_object('success', false, 'message', 'pedido mudou');
  end if;
  return jsonb_build_object('success', true, 'id', v_id, 'versao', v_versao);
end
$$;

create or replace function public.rpc_pedido_da_conversa(p_conversation_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (coalesce(fn_has_role(array['admin', 'atendente']::user_role[]), false)
          or session_user = 'postgres' or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  return jsonb_build_object('success', true, 'pedido',
    (select to_jsonb(p) from bot_pedidos p
      where p.conversation_id = p_conversation_id and p.status in ('aberto', 'esperando_cliente', 'esperando_sim')));
end
$$;

-- sem itens arquivados; ligação "marca para" só depois de confirmada
create or replace function public.rpc_ficha_do_cliente(p_customer_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f jsonb;
begin
  if not (coalesce(fn_has_role(array['admin', 'atendente']::user_role[]), false)
          or session_user = 'postgres' or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  select ficha into f from bot_customer_notes where customer_id = p_customer_id order by updated_at desc limit 1;
  return jsonb_build_object('success', true, 'ficha', (
    select jsonb_object_agg(k, coalesce(
      (select jsonb_agg(i) from jsonb_array_elements(case when jsonb_typeof(f -> k) = 'array' then f -> k else '[]'::jsonb end) i
        where i ->> 'arquivado_em' is null and (k <> 'marca_para' or i ->> 'confirmada_em' is not null)), '[]'::jsonb))
      from unnest(array['costume', 'enderecos', 'marca_para']) k));
end
$$;

-- ordem FIXA (cache das instruções)
create or replace function public.rpc_caderno_do_atendente()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (coalesce(fn_has_role(array['admin', 'atendente']::user_role[]), false)
          or session_user = 'postgres' or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  return jsonb_build_object('success', true,
    'itens', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'categoria', categoria, 'titulo', title, 'texto', content) order by sort_order, id)
                         from bot_knowledge where active and deleted_at is null), '[]'::jsonb),
    'licoes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'tipo', kind, 'titulo', title, 'texto', content) order by created_at, id)
                          from bot_learnings where status = 'ativa'), '[]'::jsonb));
end
$$;

revoke all on function public.rpc_pedido_salvar(uuid, jsonb, text[], text, int, jsonb) from public, anon;
revoke all on function public.rpc_pedido_da_conversa(uuid) from public, anon;
revoke all on function public.rpc_ficha_do_cliente(uuid) from public, anon;
revoke all on function public.rpc_caderno_do_atendente() from public, anon;
grant execute on function public.rpc_pedido_salvar(uuid, jsonb, text[], text, int, jsonb) to authenticated, service_role;
grant execute on function public.rpc_pedido_da_conversa(uuid) to authenticated, service_role;
grant execute on function public.rpc_ficha_do_cliente(uuid) to authenticated, service_role;
grant execute on function public.rpc_caderno_do_atendente() to authenticated, service_role;
