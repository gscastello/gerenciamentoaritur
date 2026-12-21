-- 162-tarefas-do-bot.sql — Arion 2.0, fase 5 (P1, classe A): livro-razão persistente das tarefas da máquina
--
-- Aditivo: nada no bot que está no ar usa esta tabela ainda. Só service_role escreve; admin lê.
--   * bot_tarefas: uma rodada/rotina da máquina com estado, tentativas, espera (backoff) e resultado.
--     `dados` guarda só ids; nunca telefone, nome ou texto de cliente.
--   * gatilho BEFORE UPDATE recusa transição inválida (espelha tarefaPura.ts); 'concluida' é imutável; DELETE recusado.
--   * histórico em bot_transicoes (entidade 'tarefa'), só de inserção.
--   * rpc_tarefa_iniciar / rpc_tarefa_terminar: idempotentes; esgotou tentativas ou gravidade alta -> aguardando_humano
--     com pendência (support_tickets) e aviso (app_notifications, kind 'tarefa').
--   * rpc_tarefa_resolver / rpc_tarefas_painel: só admin.
-- Idempotente.

create table if not exists public.bot_tarefas (
  id uuid primary key default gen_random_uuid(),
  tipo text not null check (tipo in ('lembrete_rodada', 'sentinela_rodada', 'revisor_rodada', 'reconciliar_operacao', 'mensagem_parada', 'rotina_sem_rodar')),
  chave text not null,
  descricao text,
  responsavel text not null default 'bot' check (responsavel in ('bot', 'equipe')),
  prioridade smallint not null default 2 check (prioridade between 1 and 3),
  prazo timestamptz,
  estado text not null default 'pendente' check (estado in ('pendente', 'em_execucao', 'concluida', 'falhou', 'aguardando_humano', 'cancelada')),
  tentativas smallint not null default 0,
  max_tentativas smallint not null default 3,
  proxima_em timestamptz,
  depende_de uuid[],
  dados jsonb,
  resultado jsonb,
  erro text,
  gravidade text check (gravidade is null or gravidade in ('baixa', 'media', 'alta')),
  ticket_id uuid references public.support_tickets (id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (tipo, chave)
);
create index if not exists idx_bot_tarefas_a_tentar on public.bot_tarefas (estado, proxima_em) where estado in ('pendente', 'falhou');
create index if not exists idx_bot_tarefas_prazo on public.bot_tarefas (estado, prazo) where estado <> 'concluida';
create index if not exists idx_bot_tarefas_ticket on public.bot_tarefas (ticket_id) where ticket_id is not null;

-- histórico: entidade 'tarefa' (preserva as que já existem)
alter table public.bot_transicoes drop constraint if exists bot_transicoes_entidade_check;
alter table public.bot_transicoes add constraint bot_transicoes_entidade_check
  check (entidade in ('pedido', 'operacao', 'licao', 'correcao', 'tarefa'));

-- aviso da equipe: kind 'tarefa' (aditivo)
alter table public.app_notifications drop constraint if exists app_notifications_kind_check;
alter table public.app_notifications add constraint app_notifications_kind_check
  check (kind in ('lotacao', 'cancelamento', 'mudanca_embarque', 'mudanca_desembarque', 'pendencia', 'vencimento', 'consumo', 'manutencao', 'fechamento', 'tarefa'));

alter table public.bot_tarefas enable row level security;
revoke all on public.bot_tarefas from anon, authenticated, public;
grant select on public.bot_tarefas to authenticated;
grant all on public.bot_tarefas to service_role;
revoke delete, truncate on public.bot_tarefas from service_role;
drop policy if exists bot_tarefas_select on public.bot_tarefas;
create policy bot_tarefas_select on public.bot_tarefas for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));

drop trigger if exists trg_somente_leitura on public.bot_tarefas;
create trigger trg_somente_leitura before insert or update or delete on public.bot_tarefas
  for each statement execute function public.fn_trava_somente_leitura();

-- nunca apaga (nem service_role)
create or replace function public.fn_tarefa_sem_delete()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  raise exception 'bot_tarefas não aceita DELETE: cancele a tarefa.' using errcode = '25006';
end;
$$;
revoke all on function public.fn_tarefa_sem_delete() from public, anon, authenticated;
drop trigger if exists trg_tarefa_sem_delete on public.bot_tarefas;
create trigger trg_tarefa_sem_delete before delete on public.bot_tarefas
  for each row execute function public.fn_tarefa_sem_delete();

-- transição válida (espelha tarefaPura.podeTransicionar)
create or replace function public.fn_tarefa_transicao_valida(
  p_de text, p_para text, p_tentativas int, p_max int, p_proxima_em timestamptz)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select case p_de
    when 'pendente' then p_para in ('em_execucao', 'cancelada')
    when 'em_execucao' then p_para in ('concluida', 'falhou', 'aguardando_humano')
    when 'falhou' then (p_para = 'em_execucao' and p_tentativas < p_max and (p_proxima_em is null or now() >= p_proxima_em))
                       or p_para = 'aguardando_humano'
    when 'aguardando_humano' then p_para in ('concluida', 'cancelada')
    else false
  end;
$$;
revoke all on function public.fn_tarefa_transicao_valida(text, text, int, int, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_tarefa_transicao_valida(text, text, int, int, timestamptz) to service_role;

create or replace function public.fn_tarefa_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if old.estado = 'concluida' then
    raise exception 'Tarefa concluída não muda.' using errcode = '23514';
  end if;
  if new.tipo is distinct from old.tipo or new.chave is distinct from old.chave then
    raise exception 'Tipo e chave da tarefa não mudam.' using errcode = '23514';
  end if;
  if new.estado is distinct from old.estado
     and not fn_tarefa_transicao_valida(old.estado, new.estado, old.tentativas, old.max_tentativas, old.proxima_em) then
    raise exception 'Transição inválida de tarefa: % -> %', old.estado, new.estado using errcode = '23514';
  end if;
  new.atualizado_em := now();
  return new;
end;
$$;
revoke all on function public.fn_tarefa_confere_transicao() from public, anon, authenticated;
drop trigger if exists trg_tarefa_confere on public.bot_tarefas;
create trigger trg_tarefa_confere before update on public.bot_tarefas
  for each row execute function public.fn_tarefa_confere_transicao();

-- histórico: de/para/erro/por (função de gatilho: ninguém executa por fora)
create or replace function public.fn_tarefa_registra_transicao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  insert into bot_transicoes (entidade, entidade_id, de, para, motivo, por, dados)
  values ('tarefa', new.id,
          case when tg_op = 'UPDATE' then old.estado end,
          new.estado,
          coalesce(nullif(current_setting('app.tarefa_motivo', true), ''), left(new.erro, 400)),
          auth.uid(),
          jsonb_build_object('tipo', new.tipo, 'chave', new.chave, 'tentativas', new.tentativas));
  return null;
end;
$$;
revoke all on function public.fn_tarefa_registra_transicao() from public, anon, authenticated;
drop trigger if exists trg_tarefa_transicao_ins on public.bot_tarefas;
create trigger trg_tarefa_transicao_ins after insert on public.bot_tarefas
  for each row execute function public.fn_tarefa_registra_transicao();
drop trigger if exists trg_tarefa_transicao_upd on public.bot_tarefas;
create trigger trg_tarefa_transicao_upd after update of estado on public.bot_tarefas
  for each row when (old.estado is distinct from new.estado) execute function public.fn_tarefa_registra_transicao();

-- passa a tarefa para aguardando_humano e avisa a equipe (pendência + aviso). Só chamada pelas RPCs abaixo.
create or replace function public.fn_tarefa_escalar(p_id uuid)
returns public.bot_tarefas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_tarefas;
  v_ticket uuid;
begin
  select * into v from bot_tarefas where id = p_id for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado <> 'aguardando_humano' then
    update bot_tarefas set estado = 'aguardando_humano' where id = p_id returning * into v;
  end if;
  if v.ticket_id is null then
    insert into support_tickets (source, subject, detail, meta)
    values ('sistema', 'Tarefa do bot precisa de revisão — ' || v.tipo,
            format('A tarefa "%s" parou após %s tentativa(s) (gravidade %s). Veja o painel de tarefas do bot.',
                   v.tipo, v.tentativas, coalesce(v.gravidade, 'media')),
            jsonb_build_object('tarefa_id', v.id))
    returning id into v_ticket;
    insert into app_notifications (kind, title, body, meta)
    values ('tarefa', 'Tarefa do bot precisa de você — ' || v.tipo,
            'A máquina não conseguiu concluir sozinha. Abra o painel de tarefas do bot.',
            jsonb_build_object('tarefa_id', v.id, 'tipo', v.tipo));
    update bot_tarefas set ticket_id = v_ticket where id = p_id returning * into v;
  end if;
  return v;
end;
$$;
revoke all on function public.fn_tarefa_escalar(uuid) from public, anon, authenticated;

-- Começa (ou retoma) a tarefa da rodada. pode=false: já feita, em andamento há menos de 10 min, esperando o backoff ou com a equipe.
create or replace function public.rpc_tarefa_iniciar(
  p_tipo text, p_chave text, p_dados jsonb default null, p_prioridade smallint default 2, p_prazo timestamptz default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_tarefas;
  v_pode boolean := false;
begin
  insert into bot_tarefas (tipo, chave, dados, prioridade, prazo)
  values (p_tipo, p_chave, p_dados, coalesce(p_prioridade, 2), p_prazo)
  on conflict (tipo, chave) do nothing;
  select * into v from bot_tarefas where tipo = p_tipo and chave = p_chave for update;

  if v.estado = 'em_execucao' and v.atualizado_em <= now() - interval '10 minutes' then
    -- travada (reinício no meio): conta como falha para poder tentar de novo sem repetir à toa
    update bot_tarefas set estado = 'falhou', erro = 'travada em execução', gravidade = 'media', proxima_em = now()
     where id = v.id returning * into v;
  end if;

  if v.estado = 'pendente'
     or (v.estado = 'falhou' and v.tentativas < v.max_tentativas and (v.proxima_em is null or now() >= v.proxima_em)) then
    update bot_tarefas set estado = 'em_execucao', tentativas = tentativas + 1, erro = null
     where id = v.id returning * into v;
    v_pode := true;
  elsif v.estado = 'falhou' and v.tentativas >= v.max_tentativas then
    v := fn_tarefa_escalar(v.id);
  end if;
  return to_jsonb(v) || jsonb_build_object('pode', v_pode);
end;
$$;
revoke all on function public.rpc_tarefa_iniciar(text, text, jsonb, smallint, timestamptz) from public, anon, authenticated;
grant execute on function public.rpc_tarefa_iniciar(text, text, jsonb, smallint, timestamptz) to service_role;

-- Termina a tarefa. 'falhou' marca a espera (2^n min, teto 60); tentativas esgotadas ou gravidade alta vão para a equipe.
create or replace function public.rpc_tarefa_terminar(
  p_id uuid, p_estado text, p_resultado jsonb default null, p_erro text default null, p_gravidade text default null)
returns public.bot_tarefas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_tarefas;
  v_grav text := case when p_gravidade in ('baixa', 'media', 'alta') then p_gravidade end;
begin
  if p_estado not in ('concluida', 'falhou') then
    raise exception 'Estado de término inválido: %', p_estado using errcode = '22023';
  end if;
  select * into v from bot_tarefas where id = p_id for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado = p_estado then
    return v;
  end if;
  if p_estado = 'concluida' then
    update bot_tarefas set estado = 'concluida', resultado = coalesce(p_resultado, resultado), erro = null
     where id = p_id returning * into v;
    return v;
  end if;
  update bot_tarefas
     set estado = 'falhou', resultado = coalesce(p_resultado, resultado), erro = left(p_erro, 1000),
         gravidade = coalesce(v_grav, 'media'),
         proxima_em = now() + least(power(2, tentativas), 60) * interval '1 minute'
   where id = p_id returning * into v;
  if v.tentativas >= v.max_tentativas or v.gravidade = 'alta' then
    v := fn_tarefa_escalar(v.id);
  end if;
  return v;
end;
$$;
revoke all on function public.rpc_tarefa_terminar(uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.rpc_tarefa_terminar(uuid, text, jsonb, text, text) to service_role;

-- A equipe (admin) resolve uma tarefa parada: concluida ou cancelada. Fecha também a pendência ligada.
create or replace function public.rpc_tarefa_resolver(p_id uuid, p_estado text, p_nota text default null)
returns public.bot_tarefas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_tarefas;
begin
  if auth.uid() is null or not fn_has_role(array['admin']::user_role[]) then
    raise exception 'Só o dono resolve uma tarefa parada.' using errcode = '42501';
  end if;
  if p_estado not in ('concluida', 'cancelada') then
    raise exception 'Estado inválido: %', p_estado using errcode = '22023';
  end if;
  select * into v from bot_tarefas where id = p_id for update;
  if not found then
    raise exception 'Tarefa não encontrada.' using errcode = 'P0002';
  end if;
  if v.estado <> 'aguardando_humano' then
    raise exception 'Só tarefa aguardando a equipe é resolvida aqui (está %).', v.estado using errcode = '23514';
  end if;
  perform set_config('app.tarefa_motivo', coalesce(left(nullif(btrim(p_nota), ''), 400), 'resolvida pela equipe'), true);
  update bot_tarefas set estado = p_estado where id = p_id returning * into v;
  if v.ticket_id is not null then
    update support_tickets set status = 'resolvida', resolved_at = now(), resolved_by = auth.uid()
     where id = v.ticket_id and status = 'aberta';
  end if;
  return v;
end;
$$;
revoke all on function public.rpc_tarefa_resolver(uuid, text, text) from public, anon;
grant execute on function public.rpc_tarefa_resolver(uuid, text, text) to authenticated, service_role;

-- Painel: só leitura, admin, até 200 linhas em ordem estável.
create or replace function public.rpc_tarefas_painel(p_estado text default null)
returns setof public.bot_tarefas
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or not fn_has_role(array['admin']::user_role[]) then
    raise exception 'Só o dono vê o painel de tarefas.' using errcode = '42501';
  end if;
  return query
    select * from bot_tarefas
     where p_estado is null or estado = p_estado
     order by prioridade, prazo nulls last, criado_em, id
     limit 200;
end;
$$;
revoke all on function public.rpc_tarefas_painel(text) from public, anon;
grant execute on function public.rpc_tarefas_painel(text) to authenticated, service_role;
