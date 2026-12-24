-- 194-excecao-de-preco.sql — Arion, Fase 1 (#841), passo 1.2: exceção de preço com autorização e auditoria
--
-- O preço da passagem é o da tabela. Um valor dito no chat (pelo modelo, pelo cliente ou pelo navegador) nunca vira unit_price:
-- se a proposta traz um valor diferente do oficial, ela só executa com uma exceção APROVADA, ligada a essa proposta, com os
-- mesmos valores (a conferência está no executor, 196). Aqui ficam a tabela e as duas RPCs. Sem tela nesta fase.
--   * rpc_solicitar_excecao_preco: admin ou atendente, só da própria proposta que ainda aguarda; exige justificativa.
--   * rpc_decidir_excecao_preco: só admin (matriz fn_assistente_pode). Decisão D2 do plano, sem resposta do dono: o admin
--     aprova inclusive a própria exceção; atendente nunca aprova.
-- Requer a 193 (propostas e identidade verificada). Aditiva e idempotente. Tabela nova SEM grant para anon.

create table if not exists public.excecoes_de_preco (
  id                uuid primary key default gen_random_uuid(),
  proposta_id       uuid references public.assistente_propostas (id),
  reserva_id        uuid references public.reservations (id),
  valor_oficial     numeric(10, 2),                       -- nulo = sem preço na tabela
  valor_solicitado  numeric(10, 2) not null check (valor_solicitado >= 0),
  justificativa     text not null check (length(btrim(justificativa)) >= 5),
  estado            text not null default 'pendente' check (estado in ('pendente', 'aprovada', 'recusada')),
  created_by        uuid not null references public.users (id),
  updated_by        uuid references public.users (id),
  decidida_por      uuid references public.users (id),
  decidida_em       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists idx_excecoes_de_preco_proposta on public.excecoes_de_preco (proposta_id) where proposta_id is not null;
create index if not exists idx_excecoes_de_preco_estado on public.excecoes_de_preco (estado, created_at desc);

do $$
begin
  alter table public.assistente_propostas add constraint assistente_propostas_excecao_fkey
    foreign key (excecao_preco_id) references public.excecoes_de_preco (id);
exception when duplicate_object then null;
end $$;

alter table public.excecoes_de_preco enable row level security;
revoke all on public.excecoes_de_preco from anon, authenticated, public, service_role;
grant select on public.excecoes_de_preco to authenticated;
grant select, insert, update on public.excecoes_de_preco to service_role;   -- sem DELETE
drop policy if exists excecoes_de_preco_select on public.excecoes_de_preco;
create policy excecoes_de_preco_select on public.excecoes_de_preco for select to authenticated
  using (created_by = (select auth.uid()) or (select fn_has_role(array['admin']::user_role[])));

drop trigger if exists trg_somente_leitura on public.excecoes_de_preco;
create trigger trg_somente_leitura before insert or update or delete on public.excecoes_de_preco
  for each statement execute function public.fn_trava_somente_leitura();
drop trigger if exists trg_excecoes_de_preco_updated_at on public.excecoes_de_preco;
create trigger trg_excecoes_de_preco_updated_at before update on public.excecoes_de_preco
  for each row execute function public.fn_set_updated_at();
drop trigger if exists trg_audit_excecoes_de_preco on public.excecoes_de_preco;
create trigger trg_audit_excecoes_de_preco after insert or update on public.excecoes_de_preco
  for each row execute function public.fn_audit_trigger();

-- Decidida uma vez, não muda mais; os valores pedidos nunca mudam.
create or replace function public.fn_excecao_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.proposta_id is distinct from old.proposta_id or new.reserva_id is distinct from old.reserva_id
     or new.valor_oficial is distinct from old.valor_oficial or new.valor_solicitado is distinct from old.valor_solicitado
     or new.justificativa is distinct from old.justificativa or new.created_by is distinct from old.created_by then
    raise exception 'Os dados da exceção de preço não mudam depois de pedidos.' using errcode = '23514';
  end if;
  if old.estado <> 'pendente' and new.estado is distinct from old.estado then
    raise exception 'Exceção de preço já decidida (%).', old.estado using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_excecao_confere_transicao() from public, anon, authenticated;
drop trigger if exists trg_excecao_confere on public.excecoes_de_preco;
create trigger trg_excecao_confere before update on public.excecoes_de_preco
  for each row execute function public.fn_excecao_confere_transicao();

-- Valor unitário que a proposta quer gravar (nulo = a proposta não mexe em preço). Formato dos args: ver 196.
create or replace function public.fn_proposta_preco(p_tipo text, p_args jsonb)
returns numeric
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case
    when p_tipo in ('criar', 'lancar_rascunho') then nullif(p_args ->> 'p_unit_price', '')::numeric
    when p_tipo = 'mudar' then nullif(p_args #>> '{edit,p_details,unit_price}', '')::numeric
  end
$$;
revoke all on function public.fn_proposta_preco(text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_proposta_preco(text, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- rpc_solicitar_excecao_preco(proposta, valor, justificativa, ator)
-- ---------------------------------------------------------------------
create or replace function public.rpc_solicitar_excecao_preco(
  p_proposta_id uuid, p_valor numeric, p_justificativa text, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator  uuid := public.fn_ator_efetivo(p_actor);
  v_papel user_role := public.fn_papel_efetivo(p_actor);
  p       assistente_propostas;
  v_exc   excecoes_de_preco;
  v_preco numeric;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem pediu não foi identificado.');
  end if;
  if not public.fn_assistente_pode(v_papel, 'solicitar_excecao_preco') then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Sem permissão para pedir exceção de preço.');
  end if;
  select * into p from assistente_propostas where id = p_proposta_id for update;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'NAO_ENCONTRADA', 'mensagem', 'Proposta não encontrada.');
  end if;
  if p.user_id <> v_ator then
    return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_DE_OUTRO', 'mensagem', 'Essa proposta é de outra pessoa.');
  end if;
  if p.estado <> 'aguardando' or now() > p.expira_em then
    return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_ENCERRADA', 'mensagem', 'A proposta não está mais aguardando.');
  end if;
  v_preco := public.fn_proposta_preco(p.tipo, p.args);
  if v_preco is null or p_valor is null or v_preco <> p_valor then
    return jsonb_build_object('success', false, 'codigo', 'VALOR_DIFERENTE_DA_PROPOSTA',
      'mensagem', 'O valor da exceção precisa ser o valor que a proposta quer gravar.');
  end if;
  if v_preco is not distinct from p.preco_oficial then
    return jsonb_build_object('success', false, 'codigo', 'SEM_EXCECAO_NECESSARIA', 'mensagem', 'O valor já é o da tabela.');
  end if;
  if length(btrim(coalesce(p_justificativa, ''))) < 5 then
    return jsonb_build_object('success', false, 'codigo', 'JUSTIFICATIVA_CURTA', 'mensagem', 'Explique o motivo (ao menos 5 letras).');
  end if;

  -- pedir de novo devolve o mesmo pedido
  select * into v_exc from excecoes_de_preco
   where proposta_id = p.id and estado in ('pendente', 'aprovada') order by created_at desc limit 1;
  if found then
    return jsonb_build_object('success', true, 'excecao_id', v_exc.id, 'estado', v_exc.estado, 'replay', true);
  end if;

  insert into excecoes_de_preco (proposta_id, reserva_id, valor_oficial, valor_solicitado, justificativa, created_by, updated_by)
  values (p.id, p.reserva_id, p.preco_oficial, p_valor, btrim(p_justificativa), v_ator, v_ator)
  returning * into v_exc;
  update assistente_propostas set excecao_preco_id = v_exc.id where id = p.id;
  return jsonb_build_object('success', true, 'excecao_id', v_exc.id, 'estado', v_exc.estado, 'replay', false);
end;
$$;
revoke all on function public.rpc_solicitar_excecao_preco(uuid, numeric, text, uuid) from public, anon, authenticated;
grant execute on function public.rpc_solicitar_excecao_preco(uuid, numeric, text, uuid) to service_role;

-- ---------------------------------------------------------------------
-- rpc_decidir_excecao_preco(exceção, aprovar?, ator): só admin
-- ---------------------------------------------------------------------
create or replace function public.rpc_decidir_excecao_preco(p_id uuid, p_aprovar boolean, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator  uuid := public.fn_ator_efetivo(p_actor);
  v_papel user_role := public.fn_papel_efetivo(p_actor);
  v_exc   excecoes_de_preco;
  v_novo  text := case when p_aprovar then 'aprovada' else 'recusada' end;
  p       assistente_propostas;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem decidiu não foi identificado.');
  end if;
  if p_aprovar is null or not public.fn_assistente_pode(v_papel, 'aprovar_excecao_preco') then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Só o administrador decide exceção de preço.');
  end if;
  select * into v_exc from excecoes_de_preco where id = p_id for update;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'NAO_ENCONTRADA', 'mensagem', 'Exceção não encontrada.');
  end if;
  if v_exc.estado <> 'pendente' then
    return jsonb_build_object('success', v_exc.estado = v_novo, 'codigo', upper(v_exc.estado), 'estado', v_exc.estado, 'replay', true);
  end if;
  if p_aprovar then
    -- aprovar só vale para proposta que ainda aguarda (a aprovada de uma proposta morta não serve a nada)
    select * into p from assistente_propostas where id = v_exc.proposta_id for update;
    if not found or p.estado <> 'aguardando' or now() > p.expira_em then
      return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_ENCERRADA', 'mensagem', 'A proposta não está mais aguardando.');
    end if;
  end if;
  update excecoes_de_preco
     set estado = v_novo, decidida_por = v_ator, decidida_em = now(), updated_by = v_ator
   where id = v_exc.id;
  return jsonb_build_object('success', true, 'codigo', upper(v_novo), 'estado', v_novo, 'replay', false);
end;
$$;
revoke all on function public.rpc_decidir_excecao_preco(uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.rpc_decidir_excecao_preco(uuid, boolean, uuid) to service_role;
