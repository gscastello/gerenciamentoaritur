-- =====================================================================
-- ROTA PIRAPEMAS — 145: NOTIFICAÇÕES NO CELULAR (issue #570)
-- =====================================================================
-- O aviso do sino (app_notifications) também chega no celular de cada pessoa
-- com o app fechado (Web Push). O admin escolhe quais tipos cada pessoa recebe.
--   - push_aparelhos ........ um celular/navegador que a pessoa ligou no sino
--   - push_preferencias ..... escolha do admin por pessoa e tipo (sem linha = recebe)
--   - pendência só vai ao celular quando é urgente: veio do WhatsApp
--     (as do sistema, como pagamento pendente, ficam só no sino)
--   - quem não pode ver o aviso no sino também não recebe no celular
-- O envio é da Edge Function notificar-celular, chamada pelo gatilho via pg_net
-- com a chave da rotina do revisor (x-rotina), como as outras rotinas.
-- Idempotente.
-- =====================================================================

create table if not exists public.push_aparelhos (
  endpoint   text primary key,
  user_id    uuid not null references public.users(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_push_aparelhos_user on public.push_aparelhos (user_id);

create table if not exists public.push_preferencias (
  user_id    uuid not null references public.users(id) on delete cascade,
  kind       text not null,
  ativo      boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind)
);

alter table public.push_aparelhos    enable row level security;
alter table public.push_preferencias enable row level security;

-- aparelhos: cada um vê os seus (escrita só pelas RPCs abaixo)
drop policy if exists push_aparelhos_select on public.push_aparelhos;
create policy push_aparelhos_select on public.push_aparelhos for select to authenticated
  using (user_id = (select auth.uid()));

-- escolhas: o admin vê todas, cada um vê as suas (escrita só pela RPC do admin)
drop policy if exists push_preferencias_select on public.push_preferencias;
create policy push_preferencias_select on public.push_preferencias for select to authenticated
  using (user_id = (select auth.uid()) or (select fn_has_role(array['admin']::user_role[])));

revoke all on public.push_aparelhos, public.push_preferencias from anon;
grant select on public.push_aparelhos, public.push_preferencias to authenticated;
grant all on public.push_aparelhos, public.push_preferencias to service_role;

drop trigger if exists trg_somente_leitura on public.push_preferencias;
create trigger trg_somente_leitura before insert or update or delete on public.push_preferencias
  for each statement execute function public.fn_trava_somente_leitura();

-- ---------------------------------------------------------------------
-- RPCs do app
-- ---------------------------------------------------------------------
-- liga este aparelho para quem está logado (o mesmo celular trocando de login passa para o novo)
create or replace function public.rpc_ligar_aparelho(p_endpoint text, p_p256dh text, p_auth text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not fn_has_role(array['admin','atendente','motorista','financeiro']::user_role[]) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  if coalesce(p_endpoint, '') !~ '^https://' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    return jsonb_build_object('success', false, 'message', 'Aparelho inválido.');
  end if;
  insert into push_aparelhos (endpoint, user_id, p256dh, auth)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth)
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  return jsonb_build_object('success', true);
end;
$$;

create or replace function public.rpc_desligar_aparelho(p_endpoint text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from push_aparelhos where endpoint = p_endpoint and user_id = auth.uid();
  return jsonb_build_object('success', true);
end;
$$;

-- o admin escolhe se a pessoa recebe aquele tipo no celular
create or replace function public.rpc_definir_aviso_no_celular(p_user uuid, p_kind text, p_ativo boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not fn_has_role(array['admin']::user_role[]) then
    return jsonb_build_object('success', false, 'message', 'Só o admin escolhe quem recebe.');
  end if;
  if exists (select 1 from users where id = auth.uid() and somente_leitura) then
    return jsonb_build_object('success', false, 'message', 'Login de demonstração: esta ação não está disponível.');
  end if;
  if p_kind is null or p_ativo is null or not exists (select 1 from users where id = p_user) then
    return jsonb_build_object('success', false, 'message', 'Pedido inválido.');
  end if;
  insert into push_preferencias (user_id, kind, ativo) values (p_user, p_kind, p_ativo)
  on conflict (user_id, kind) do update set ativo = excluded.ativo, updated_at = now();
  return jsonb_build_object('success', true);
end;
$$;

revoke all on function public.rpc_ligar_aparelho(text, text, text) from public, anon;
revoke all on function public.rpc_desligar_aparelho(text) from public, anon;
revoke all on function public.rpc_definir_aviso_no_celular(uuid, text, boolean) from public, anon;
grant execute on function public.rpc_ligar_aparelho(text, text, text) to authenticated;
grant execute on function public.rpc_desligar_aparelho(text) to authenticated;
grant execute on function public.rpc_definir_aviso_no_celular(uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Quem recebe um aviso no celular (usada pela Edge Function e pelo gatilho)
-- ---------------------------------------------------------------------
create or replace function public.fn_aparelhos_do_aviso(p_id uuid)
returns table (endpoint text, p256dh text, auth text)
language sql stable security definer set search_path = public, pg_temp as $$
  select a.endpoint, a.p256dh, a.auth
  from app_notifications n
  join users u on u.active and u.deleted_at is null and not coalesce(u.somente_leitura, false)
              and u.role in ('admin','atendente','motorista','financeiro')
  join push_aparelhos a on a.user_id = u.id
  left join push_preferencias p on p.user_id = u.id and p.kind = n.kind
  where n.id = p_id
    -- pendência só a urgente (veio do WhatsApp: cliente esperando)
    and (n.kind <> 'pendencia' or n.meta->>'source' = 'whatsapp')
    -- mesma regra do sino (31/101): vencimento só admin e financeiro
    and (n.kind <> 'vencimento' or u.role in ('admin','financeiro'))
    and coalesce(p.ativo, true)
$$;
revoke all on function public.fn_aparelhos_do_aviso(uuid) from public, anon, authenticated;
grant execute on function public.fn_aparelhos_do_aviso(uuid) to service_role;

-- ---------------------------------------------------------------------
-- Gatilho: aviso novo com alguém para receber → chama a função (pg_net, não trava o insert)
-- ---------------------------------------------------------------------
create or replace function public.fn_aviso_para_o_celular() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from fn_aparelhos_do_aviso(NEW.id)) then
    perform net.http_post(
      url := 'https://szwnsacgpsvioswrelqo.supabase.co/functions/v1/notificar-celular',
      headers := jsonb_build_object(
        'content-type', 'application/json',
        'x-rotina', (select decrypted_secret from vault.decrypted_secrets where name = 'rotina_revisor_token')
      ),
      body := jsonb_build_object('id', NEW.id),
      timeout_milliseconds := 5000
    );
  end if;
  return NEW;
exception when others then
  -- o aviso no sino nunca se perde por causa do celular
  raise warning 'fn_aviso_para_o_celular: %', sqlerrm;
  return NEW;
end;
$$;

drop trigger if exists trg_aviso_para_o_celular on public.app_notifications;
create trigger trg_aviso_para_o_celular after insert on public.app_notifications
  for each row execute function public.fn_aviso_para_o_celular();
