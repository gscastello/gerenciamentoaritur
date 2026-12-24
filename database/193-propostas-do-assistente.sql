-- 193-propostas-do-assistente.sql — Arion, Fase 1 (#841), passo 1.1: proposta persistida do Assistente
--
-- Hoje o navegador manda a ação inteira ao servidor depois do "Confirmar". Aqui a proposta passa a existir no banco
-- (assistente_propostas) e a execução (migração 196) só aceita o id dela. Esta migração é só estrutura, sem comportamento novo:
--   * identidade verificada e matriz única de papéis (fn_ator_efetivo, fn_papel_efetivo, fn_assistente_pode);
--   * tabela assistente_propostas (ciclo antes da execução; todo estado diferente de 'aguardando' é final);
--   * bot_transicoes passa a aceitar a entidade 'proposta' (o check já aceita 'licao','correcao','tarefa': mantidos);
--   * bot_operacoes ganha motor / proposta_id / pedido_por / confirmado_por / correlation_id (linhas antigas = 'arion');
--   * painel (166), qualidade (171) e base de erros (161) passam a contar só o motor 'arion': os números atuais não mudam.
-- Aditiva e idempotente. Nada é apagado. Tabela nova SEM grant para anon.

-- ---------------------------------------------------------------------
-- 1) Identidade verificada e matriz de papéis (única, no banco)
-- ---------------------------------------------------------------------
-- Com login (auth.uid()) vale o login e p_actor é ignorado. Sem login só vale p_actor se quem chama é service_role
-- (as Edge Functions já verificaram o JWT ou a chave de voz) e o usuário existe, está ativo e não é só leitura.
create or replace function public.fn_ator_efetivo(p_actor uuid default null)
returns uuid
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v uuid := auth.uid();
begin
  if v is null and auth.role() = 'service_role' then
    v := p_actor;
  end if;
  if v is null then
    return null;
  end if;
  if exists (select 1 from users u
              where u.id = v and u.deleted_at is null and coalesce(u.active, true) and not coalesce(u.somente_leitura, false)) then
    return v;
  end if;
  return null;
end;
$$;

create or replace function public.fn_papel_efetivo(p_actor uuid default null)
returns user_role
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select u.role from users u where u.id = public.fn_ator_efetivo(p_actor)
$$;

-- Matriz única do que cada papel pode PEDIR e CONFIRMAR pelo Assistente. Espelha as guardas do app (28, 32, 72, 94, 95):
-- escrita = admin e atendente; financeiro e motorista só consultam; aprovar exceção de preço = só admin.
create or replace function public.fn_assistente_pode(p_papel user_role, p_tipo text)
returns boolean
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case
    when p_papel is null then false
    when p_tipo in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente',
                    'ensinar', 'ensinar_lugar', 'resolver_pendencia', 'solicitar_excecao_preco')
      then p_papel in ('admin', 'atendente')
    when p_tipo = 'aprovar_excecao_preco' then p_papel = 'admin'
    else false
  end
$$;

revoke all on function public.fn_ator_efetivo(uuid) from public, anon, authenticated;
revoke all on function public.fn_papel_efetivo(uuid) from public, anon, authenticated;
revoke all on function public.fn_assistente_pode(user_role, text) from public, anon, authenticated;
grant execute on function public.fn_ator_efetivo(uuid) to service_role;
grant execute on function public.fn_papel_efetivo(uuid) to service_role;
grant execute on function public.fn_assistente_pode(user_role, text) to service_role;

-- ---------------------------------------------------------------------
-- 2) assistente_propostas
-- ---------------------------------------------------------------------
-- args: já no formato das RPCs que o executor chama (ver 196). resumo: texto do cartão (sem telefone).
-- reserva_versao = reservations.updated_at no momento da proposta; estado_original = campos de negócio da reserva (sem telefone).
-- operacao_id e excecao_preco_id ganham a chave estrangeira depois (tabelas criadas aqui e na 194).
create table if not exists public.assistente_propostas (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references public.users (id),
  origem            text not null check (origem in ('web', 'voz')),
  sessao            text,
  motor             text not null default 'assistente' check (motor in ('assistente', 'arion')),
  tipo              text not null check (tipo in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume',
                                                  'instruir_cliente', 'ensinar', 'ensinar_lugar', 'resolver_pendencia')),
  args              jsonb not null check (jsonb_typeof(args) = 'object'),
  resumo            text not null check (length(btrim(resumo)) > 0),
  reserva_id        uuid references public.reservations (id),
  alvo_id           uuid,
  reserva_versao    timestamptz,
  estado_original   jsonb,
  preco_oficial     numeric(10, 2),
  valor_solicitado  numeric(10, 2),
  excecao_preco_id  uuid,
  estado            text not null default 'aguardando'
                      check (estado in ('aguardando', 'concluida', 'falhou', 'recusada', 'expirada', 'substituida')),
  motivo            text,
  correlation_id    uuid not null,
  operacao_id       uuid,
  resultado         jsonb,
  criada_em         timestamptz not null default now(),
  expira_em         timestamptz not null,
  decidida_em       timestamptz,
  decidida_por      uuid references public.users (id)
);
create index if not exists idx_assistente_propostas_usuario on public.assistente_propostas (user_id, estado, criada_em desc);
create index if not exists idx_assistente_propostas_correlacao on public.assistente_propostas (correlation_id);
create index if not exists idx_assistente_propostas_reserva on public.assistente_propostas (reserva_id) where reserva_id is not null;

alter table public.assistente_propostas enable row level security;
revoke all on public.assistente_propostas from anon, authenticated, public, service_role;
grant select on public.assistente_propostas to authenticated;
grant select, insert, update on public.assistente_propostas to service_role;   -- sem DELETE: proposta nunca se apaga
drop policy if exists assistente_propostas_select on public.assistente_propostas;
create policy assistente_propostas_select on public.assistente_propostas for select to authenticated
  using (user_id = (select auth.uid()) or (select fn_has_role(array['admin']::user_role[])));

drop trigger if exists trg_somente_leitura on public.assistente_propostas;
create trigger trg_somente_leitura before insert or update or delete on public.assistente_propostas
  for each statement execute function public.fn_trava_somente_leitura();

-- Só 'aguardando' sai do lugar (para qualquer outro estado, uma vez). O conteúdo da proposta nunca muda depois de criado;
-- única exceção: excecao_preco_id, que só vai de nulo para um valor, enquanto aguarda (a 194 liga a exceção de preço à proposta).
-- 'concluida' e 'falhou' só existem com operação (operacao_id), que é a prova de que o executor rodou.
create or replace function public.fn_proposta_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if old.estado <> 'aguardando' then
    raise exception 'Proposta encerrada (%) não muda.', old.estado using errcode = '23514';
  end if;
  if new.user_id is distinct from old.user_id or new.tipo is distinct from old.tipo or new.args is distinct from old.args
     or new.resumo is distinct from old.resumo or new.reserva_id is distinct from old.reserva_id
     or new.alvo_id is distinct from old.alvo_id or new.reserva_versao is distinct from old.reserva_versao
     or new.preco_oficial is distinct from old.preco_oficial or new.valor_solicitado is distinct from old.valor_solicitado
     or new.correlation_id is distinct from old.correlation_id or new.expira_em is distinct from old.expira_em
     or new.origem is distinct from old.origem or new.motor is distinct from old.motor
     or new.estado_original is distinct from old.estado_original or new.sessao is distinct from old.sessao
     or (old.excecao_preco_id is not null and new.excecao_preco_id is distinct from old.excecao_preco_id) then
    raise exception 'O conteúdo da proposta não muda depois de criado.' using errcode = '23514';
  end if;
  if new.estado in ('concluida', 'falhou') and new.operacao_id is null then
    raise exception 'Proposta % só encerra com a operação que a executou.', new.estado using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_proposta_confere_transicao() from public, anon, authenticated;
drop trigger if exists trg_proposta_confere on public.assistente_propostas;
create trigger trg_proposta_confere before update on public.assistente_propostas
  for each row execute function public.fn_proposta_confere_transicao();

-- ---------------------------------------------------------------------
-- 3) Histórico imutável (bot_transicoes) também para a proposta
-- ---------------------------------------------------------------------
-- A lista de entidades vem da 162 ('pedido','operacao','licao','correcao','tarefa'); só acrescenta 'proposta'.
alter table public.bot_transicoes drop constraint if exists bot_transicoes_entidade_check;
alter table public.bot_transicoes add constraint bot_transicoes_entidade_check
  check (entidade in ('pedido', 'operacao', 'licao', 'correcao', 'tarefa', 'proposta'));

-- Corpo da 159, com o ramo novo da proposta (bot_pedidos e bot_operacoes seguem idênticos).
create or replace function public.fn_bot_registra_transicao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if tg_table_name = 'bot_pedidos' then
    insert into bot_transicoes (entidade, entidade_id, de, para) values ('pedido', new.id, old.status, new.status);
  elsif tg_table_name = 'assistente_propostas' then
    if tg_op = 'INSERT' then
      insert into bot_transicoes (entidade, entidade_id, de, para, por) values ('proposta', new.id, null, new.estado, new.user_id);
    else
      insert into bot_transicoes (entidade, entidade_id, de, para, motivo, por)
      values ('proposta', new.id, old.estado, new.estado, left(new.motivo, 400), new.decidida_por);
    end if;
  elsif tg_op = 'INSERT' then
    insert into bot_transicoes (entidade, entidade_id, de, para, por) values ('operacao', new.id, null, new.estado, new.confirmado_por);
  else
    insert into bot_transicoes (entidade, entidade_id, de, para, motivo, por)
    values ('operacao', new.id, old.estado, new.estado, left(new.erro, 400), new.confirmado_por);
  end if;
  return null;
end;
$$;
revoke all on function public.fn_bot_registra_transicao() from public, anon, authenticated;

drop trigger if exists trg_proposta_transicao_ins on public.assistente_propostas;
create trigger trg_proposta_transicao_ins after insert on public.assistente_propostas
  for each row execute function public.fn_bot_registra_transicao();
drop trigger if exists trg_proposta_transicao_upd on public.assistente_propostas;
create trigger trg_proposta_transicao_upd after update of estado on public.assistente_propostas
  for each row when (old.estado is distinct from new.estado) execute function public.fn_bot_registra_transicao();

-- ---------------------------------------------------------------------
-- 4) bot_operacoes: de quem é a operação e quem pediu/confirmou
-- ---------------------------------------------------------------------
alter table public.bot_operacoes add column if not exists motor text not null default 'arion';
alter table public.bot_operacoes add column if not exists proposta_id uuid;
alter table public.bot_operacoes add column if not exists pedido_por uuid references public.users (id);
alter table public.bot_operacoes add column if not exists confirmado_por uuid references public.users (id);
alter table public.bot_operacoes add column if not exists correlation_id uuid;

alter table public.bot_operacoes drop constraint if exists bot_operacoes_motor_check;
alter table public.bot_operacoes add constraint bot_operacoes_motor_check check (motor in ('arion', 'assistente'));

-- acao: os quatro do Arion + os tipos do Assistente ('mudar' grava como 'alterar')
alter table public.bot_operacoes drop constraint if exists bot_operacoes_acao_check;
alter table public.bot_operacoes add constraint bot_operacoes_acao_check
  check (acao in ('criar', 'alterar', 'cancelar', 'espera', 'lancar_rascunho', 'descartar_rascunho', 'costume',
                  'instruir_cliente', 'ensinar', 'ensinar_lugar', 'resolver_pendencia'));

do $$
begin
  alter table public.bot_operacoes add constraint bot_operacoes_proposta_fkey
    foreign key (proposta_id) references public.assistente_propostas (id);
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.assistente_propostas add constraint assistente_propostas_operacao_fkey
    foreign key (operacao_id) references public.bot_operacoes (id);
exception when duplicate_object then null;
end $$;
create unique index if not exists uq_bot_operacoes_proposta on public.bot_operacoes (proposta_id) where proposta_id is not null;
create index if not exists idx_bot_operacoes_correlacao on public.bot_operacoes (correlation_id) where correlation_id is not null;

-- ---------------------------------------------------------------------
-- 5) Leituras do Arion só contam o motor 'arion' (copiadas das versões vivas; a única diferença é o filtro de motor)
-- ---------------------------------------------------------------------
-- 161: operação que falhou vira linha na base de erros (só as do Arion; o Assistente já mostra o erro no cartão)
create or replace function public.fn_erros_das_operacoes()
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_bot uuid;
  v_n integer;
begin
  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
  if v_bot is null then
    return 0;
  end if;
  insert into bot_correcoes (o_que_errou, o_certo, area, modulo, conversation_id, origem_chave, created_by)
  select 'Operação "' || o.acao || '" terminou em ' || replace(o.estado, '_', ' ')
           || coalesce(' (campos: ' || nullif((
                select string_agg(distinct left(split_part(d, ':', 1), 40), ', ')
                  from jsonb_array_elements_text(
                         case when jsonb_typeof(o.verificacao -> 'divergencias') = 'array'
                              then o.verificacao -> 'divergencias' else '[]'::jsonb end) d), '') || ')', '')
           || case when o.erro ~ '^[A-Za-z0-9_.:-]{1,40}$' then ' (erro ' || o.erro || ')' else '' end || '.',
         'Investigar a causa e confirmar se a reserva ficou certa.',
         'ferramenta', 'operacao_' || o.acao, o.conversation_id, 'op:' || o.id, v_bot
    from bot_operacoes o
   where o.motor = 'arion'
     and (o.estado in ('falhou', 'parcialmente_concluida')
          or o.verificacao ->> 'ok' = 'false')
  on conflict (origem_chave) where origem_chave is not null do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_erros_das_operacoes() from public, anon, authenticated;
grant execute on function public.fn_erros_das_operacoes() to service_role;

-- 166: painel do Arion
create or replace function public.rpc_arion_painel(p_dias int default 7)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_dias int := least(greatest(coalesce(p_dias, 7), 1), 90);
  v_ini timestamptz := now() - make_interval(days => least(greatest(coalesce(p_dias, 7), 1), 90));
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  return jsonb_build_object(
    'success', true,
    'dias', v_dias,
    'pedidos', coalesce((
      select jsonb_object_agg(status, n)
        from (select status, count(*) n from bot_pedidos where criado_em >= v_ini group by status) s), '{}'::jsonb),
    'operacoes', coalesce((
      select jsonb_object_agg(estado, n)
        from (select estado, count(*) n from bot_operacoes where criado_em >= v_ini and motor = 'arion' group by estado) s), '{}'::jsonb),
    'mensagens', coalesce((
      select jsonb_object_agg(est, n)
        from (select coalesce(processamento, 'sem_estado') est, count(*) n
                from whatsapp_messages where created_at >= v_ini and direction = 'inbound' group by 1) s), '{}'::jsonb),
    'latencia_s', (
      select jsonb_build_object(
        'p50', round((percentile_cont(0.5) within group (order by extract(epoch from processado_em - created_at)))::numeric, 1),
        'p90', round((percentile_cont(0.9) within group (order by extract(epoch from processado_em - created_at)))::numeric, 1),
        'amostra', count(*))
        from whatsapp_messages
       where created_at >= v_ini and direction = 'inbound' and processamento = 'concluida' and processado_em is not null),
    'ultima_recebida', (select max(created_at) from whatsapp_messages where direction = 'inbound'),
    'ultima_concluida', (select max(processado_em) from whatsapp_messages where direction = 'inbound' and processamento = 'concluida'),
    'transferencias_para_humano', (
      select count(*) from audit_logs
       where entity_table = 'whatsapp_conversations' and performed_at >= v_ini
         and after_data->>'attendance_mode' = 'humano')
  );
end;
$$;
revoke all on function public.rpc_arion_painel(int) from public, anon;
grant execute on function public.rpc_arion_painel(int) to authenticated, service_role;

-- 171: qualidade do atendimento (a CTE "op" é a única que lê bot_operacoes)
create or replace function public.rpc_arion_qualidade(p_dias int default 7)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_dias int := least(greatest(coalesce(p_dias, 7), 1), 90);
  v_tz constant text := 'America/Sao_Paulo';
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ini timestamptz;
  v_dias_json jsonb;
  v_total jsonb;
  v_resp jsonb;
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  v_ini := ((v_hoje - (v_dias - 1)) )::timestamp at time zone v_tz;

  with d as (
    select g::date dia from generate_series(v_hoje - (v_dias - 1), v_hoje, interval '1 day') g
  ), rev as (
    select (revisado_em at time zone v_tz)::date dia,
           count(*) filter (where resultado = 'ok') ok,
           count(*) filter (where resultado = 'pendencia') pendencia,
           count(*) filter (where resultado = 'corrigida') corrigida,
           count(*) filter (where resultado = 'erro') erro,
           coalesce(sum(custo), 0) custo
      from revisoes_reservas where revisado_em >= v_ini group by 1
  ), cor as (
    select (created_at at time zone v_tz)::date dia, count(*) n
      from bot_correcoes where created_at >= v_ini group by 1
  ), op as (
    select (o.criado_em at time zone v_tz)::date dia,
           count(*) filter (where o.acao = 'criar' and o.reservation_id is not null) criadas,
           count(*) filter (where o.acao = 'criar' and r.cancelled_at is not null
                              and r.cancelled_at <= r.created_at + interval '24 hours') canceladas_24h,
           count(*) filter (where o.estado = 'parcialmente_concluida' or o.verificacao ->> 'ok' = 'false') divergencias,
           count(*) filter (where o.verificacao is not null) verificadas
      from bot_operacoes o left join reservations r on r.id = o.reservation_id
     where o.criado_em >= v_ini and o.motor = 'arion' group by 1
  ), res as (
    select (created_at at time zone v_tz)::date dia, count(*) n
      from reservations where created_at >= v_ini group by 1
  ), cia as (
    select (criado_em at time zone v_tz)::date dia, coalesce(sum(custo_usd), 0) v
      from ia_custos where criado_em >= v_ini group by 1
  ), cas as (
    select (created_at at time zone v_tz)::date dia, coalesce(sum(custo_usd), 0) v
      from assistente_uso where created_at >= v_ini group by 1
  ), linha as (
    select d.dia,
           coalesce(rev.ok, 0) rev_ok, coalesce(rev.pendencia, 0) rev_pendencia,
           coalesce(rev.corrigida, 0) rev_corrigida, coalesce(rev.erro, 0) rev_erro,
           coalesce(cor.n, 0) correcoes,
           coalesce(op.criadas, 0) ops_criadas, coalesce(op.canceladas_24h, 0) canceladas_24h,
           coalesce(op.divergencias, 0) divergencias, coalesce(op.verificadas, 0) verificadas,
           coalesce(res.n, 0) reservas,
           coalesce(rev.custo, 0) + coalesce(cia.v, 0) + coalesce(cas.v, 0) custo
      from d left join rev using (dia) left join cor using (dia) left join op using (dia)
           left join res using (dia) left join cia using (dia) left join cas using (dia)
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'dia', dia,
      'revisor', jsonb_build_object('ok', rev_ok, 'pendencia', rev_pendencia, 'corrigida', rev_corrigida, 'erro', rev_erro,
        'taxa_pendencia', round(100.0 * rev_pendencia / nullif(rev_ok + rev_pendencia + rev_corrigida, 0), 1),
        'taxa_correcao', round(100.0 * rev_corrigida / nullif(rev_ok + rev_pendencia + rev_corrigida, 0), 1)),
      'correcoes_registradas', correcoes,
      'ops_criadas', ops_criadas, 'canceladas_24h', canceladas_24h,
      'taxa_cancelada_24h', round(100.0 * canceladas_24h / nullif(ops_criadas, 0), 1),
      'divergencias', divergencias, 'verificadas', verificadas,
      'reservas_criadas', reservas, 'custo_usd', round(custo, 4),
      'custo_por_reserva', round(custo / nullif(reservas, 0), 4)
    ) order by dia), '[]'::jsonb),
    jsonb_build_object(
      'revisor', jsonb_build_object('ok', sum(rev_ok), 'pendencia', sum(rev_pendencia), 'corrigida', sum(rev_corrigida), 'erro', sum(rev_erro),
        'taxa_pendencia', round(100.0 * sum(rev_pendencia) / nullif(sum(rev_ok + rev_pendencia + rev_corrigida), 0), 1),
        'taxa_correcao', round(100.0 * sum(rev_corrigida) / nullif(sum(rev_ok + rev_pendencia + rev_corrigida), 0), 1)),
      'correcoes_registradas', sum(correcoes),
      'ops_criadas', sum(ops_criadas), 'canceladas_24h', sum(canceladas_24h),
      'taxa_cancelada_24h', round(100.0 * sum(canceladas_24h) / nullif(sum(ops_criadas), 0), 1),
      'divergencias', sum(divergencias), 'verificadas', sum(verificadas),
      'reservas_criadas', sum(reservas), 'custo_usd', round(sum(custo), 4),
      'custo_por_reserva', round(sum(custo) / nullif(sum(reservas), 0), 4))
    into v_dias_json, v_total
    from linha;

  -- primeira saída da conversa em até 1 h depois de cada mensagem recebida (bot ou equipe: a tabela não distingue)
  select jsonb_build_object(
      'p50', round((percentile_cont(0.5) within group (order by s))::numeric, 1),
      'p90', round((percentile_cont(0.9) within group (order by s))::numeric, 1),
      'amostra', count(*),
      'recebidas', (select count(*) from whatsapp_messages where created_at >= v_ini and direction = 'inbound'))
    into v_resp
    from (
      select extract(epoch from o.created_at - i.created_at) s
        from whatsapp_messages i
        cross join lateral (
          select m.created_at from whatsapp_messages m
           where m.conversation_id = i.conversation_id and m.direction = 'outbound'
             and m.created_at > i.created_at and m.created_at <= i.created_at + interval '1 hour'
           order by m.created_at limit 1) o
       where i.created_at >= v_ini and i.direction = 'inbound') t;

  return jsonb_build_object(
    'success', true, 'dias', v_dias,
    'por_dia', v_dias_json,
    'total', v_total || jsonb_build_object('resposta_s',
      case when (v_resp ->> 'amostra')::int = 0 then null else v_resp end),
    'reserva_mexida_depois_do_agendado', null
  );
end;
$$;
revoke all on function public.rpc_arion_qualidade(int) from public, anon;
grant execute on function public.rpc_arion_qualidade(int) to authenticated, service_role;
