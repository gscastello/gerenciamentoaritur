-- 217-corretor-automatico-base.sql — Corretor automático de reservas (#841), parte 1: livro-razão, chave, ajustes e fila
-- NÃO aplicada em produção. Projeto: docs/arion-evolucao/corretor-automatico.md (§3.1, §3.2, §4.3).
--
--   * corretor_decisoes: livro-razão (nunca DELETE, sem grant para anon, admin lê). Guarda antes/depois para desfazer.
--   * Chave própria no Vault ('rotina_corretor_token') + rotinas_chaves 'corretor' (padrão da 173; o created_at dela não limita a fila).
--   * settings.corretor: nasce LIGADO e em SOMBRA, todas as categorias em sombra (a RPC roda a transação e desfaz).
--   * bot_operacoes aceita motor 'corretor' (o painel e a qualidade da 193 continuam contando só 'arion').
--   * fn_corretor_pendentes / fn_corretor_fila (por token) / fn_corretor_pode_agir (trava da conversa, A5).
-- Requer 159, 161, 173, 193, 195, 196. Aditiva e idempotente. Nenhuma RPC de negócio existente é reescrita.

-- ---------------------------------------------------------------------
-- 1) corretor_decisoes
-- ---------------------------------------------------------------------
create table if not exists public.corretor_decisoes (
  id uuid primary key default gen_random_uuid(),
  chave text not null unique,
  reservation_id uuid not null references public.reservations (id),
  customer_id uuid references public.customers (id),
  conversation_id uuid references public.whatsapp_conversations (id),
  acao text not null check (acao in ('corrigir', 'perguntar', 'registrar', 'esperar', 'desfazer')),
  estado text not null check (estado in ('sombra', 'aplicada', 'perguntada', 'registrada', 'esperando', 'recusada', 'desfeita', 'consolidada')),
  categoria text check (categoria is null or categoria in ('endereco', 'bairro', 'quantidade', 'ponto', 'data', 'sentido')),
  versao timestamptz,
  antes jsonb,
  depois jsonb,
  achados jsonb not null default '[]'::jsonb,
  motivo text,
  codigo_recusa text,
  causa text,
  modulo text,
  nota text check (nota is null or length(nota) <= 300),
  aviso text check (aviso is null or aviso in ('pendente', 'enviado', 'nao_precisa', 'falhou', 'desligado')),
  operacao_id uuid references public.bot_operacoes (id),
  correlation_id uuid,
  correcao_id uuid references public.bot_correcoes (id) on delete set null,
  caso_id uuid references public.bot_casos (id) on delete set null,
  criada_em timestamptz not null default now(),
  consolidar_em timestamptz,
  desfeita_em timestamptz,
  desfeita_por uuid references public.users (id)
);
create index if not exists idx_corretor_decisoes_reserva on public.corretor_decisoes (reservation_id, criada_em desc);
create index if not exists idx_corretor_decisoes_estado on public.corretor_decisoes (estado, criada_em desc);
create index if not exists idx_corretor_decisoes_operacao on public.corretor_decisoes (operacao_id) where operacao_id is not null;

alter table public.corretor_decisoes enable row level security;
revoke all on public.corretor_decisoes from anon, authenticated, public;
grant select on public.corretor_decisoes to authenticated;
grant select, insert, update on public.corretor_decisoes to service_role;
drop policy if exists corretor_decisoes_select on public.corretor_decisoes;
create policy corretor_decisoes_select on public.corretor_decisoes for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));

create or replace function public.fn_corretor_sem_delete() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  raise exception 'corretor_decisoes não aceita DELETE: a decisão fica no histórico.' using errcode = '25006';
end;
$$;
revoke all on function public.fn_corretor_sem_delete() from public, anon, authenticated;
drop trigger if exists trg_corretor_sem_delete on public.corretor_decisoes;
create trigger trg_corretor_sem_delete before delete on public.corretor_decisoes
  for each row execute function public.fn_corretor_sem_delete();
drop trigger if exists trg_somente_leitura on public.corretor_decisoes;
create trigger trg_somente_leitura before insert or update or delete on public.corretor_decisoes
  for each statement execute function public.fn_trava_somente_leitura();

-- ---------------------------------------------------------------------
-- 2) chave da rotina, settings e motor
-- ---------------------------------------------------------------------
do $$
declare v_token text;
begin
  if not exists (select 1 from public.rotinas_chaves where nome = 'corretor') then
    v_token := encode(extensions.gen_random_bytes(24), 'hex');
    perform vault.create_secret(v_token, 'rotina_corretor_token', 'chave do corretor de reservas na nuvem');
    insert into public.rotinas_chaves (nome, hash) values ('corretor', encode(extensions.digest(v_token, 'sha256'), 'hex'));
  end if;
end $$;

insert into public.settings (key, value) values ('corretor', jsonb_build_object(
  'ligado', true, 'modo', 'sombra',
  'categorias', jsonb_build_object('endereco', 'sombra', 'bairro', 'sombra', 'quantidade', 'sombra', 'ponto', 'sombra', 'data', 'sombra', 'sentido', 'sombra'),
  'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80, 'equipe_quieta_min', 30))
on conflict (key) do nothing;

-- valores padrão + o que estiver em settings.corretor
create or replace function public.fn_corretor_cfg() returns jsonb
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('ligado', true, 'modo', 'sombra', 'limite_dia', 10, 'disparos_dia', 16, 'disparos_semana', 80,
                            'equipe_quieta_min', 30, 'categorias', '{}'::jsonb)
         || coalesce((select value from settings where key = 'corretor'), '{}'::jsonb)
$$;
revoke all on function public.fn_corretor_cfg() from public, anon, authenticated;
grant execute on function public.fn_corretor_cfg() to service_role;

alter table public.bot_operacoes drop constraint if exists bot_operacoes_motor_check;
alter table public.bot_operacoes add constraint bot_operacoes_motor_check check (motor in ('arion', 'assistente', 'corretor'));

-- ---------------------------------------------------------------------
-- 3) a fila: reserva futura com sinal de erro (nada de tabela de fila)
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_pendentes()
returns table(reservation_id uuid, trip_date date, peso integer, versao timestamptz)
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  with base as (
    select r.id, r.customer_id, r.updated_at, t.trip_date, c.phone
      from reservations r
      join trips t on t.id = r.trip_id
      join customers c on c.id = r.customer_id
     where r.deleted_at is null and r.type = 'passagem' and r.status in ('confirmada', 'pendente', 'espera')
       and t.deleted_at is null and t.status = 'agendada'
       and t.trip_date >= (now() at time zone 'America/Fortaleza')::date
  ), sinais as (
    select b.id, 3 as peso from base b
     where exists (select 1 from bot_correcoes k
                    where k.status = 'aberta'
                      and (k.reserva_id = b.id
                           or (k.reserva_id is null and k.telefone is not null and b.phone = any (fn_variantes_telefone(k.telefone)))))
    union all
    select b.id, 3 from base b
     where exists (select 1 from support_tickets s
                    where s.status = 'aberta' and s.meta ->> 'revisao_cliente' = b.customer_id::text)
    union all
    select b.id, 2 from base b
     where exists (select 1 from auditoria_reservas a where a.reservation_id = b.id and a.resultado in ('erro', 'duvida'))
    union all
    select b.id, 2 from base b
     where exists (select 1 from revisoes_reservas v
                    where v.customer_id = b.customer_id and v.resultado = 'pendencia'
                      and v.revisado_em = (select max(v2.revisado_em) from revisoes_reservas v2 where v2.customer_id = b.customer_id))
  )
  select b.id, b.trip_date, max(s.peso)::int, b.updated_at
    from base b
    join sinais s on s.id = b.id
   where not exists (select 1 from corretor_decisoes d
                      where d.reservation_id = b.id and d.versao = b.updated_at
                        and d.estado in ('sombra', 'aplicada', 'perguntada', 'registrada', 'desfeita', 'consolidada'))
     and not exists (select 1 from corretor_decisoes d
                      where d.reservation_id = b.id and d.estado in ('aplicada', 'consolidada') and d.criada_em > now() - interval '30 days')
     and not exists (select 1 from corretor_decisoes d
                      where d.reservation_id = b.id and d.estado = 'esperando' and d.criada_em > now() - interval '2 hours'
                        and not exists (select 1 from whatsapp_conversations w
                                          join bot_observations o on o.conversation_id = w.id
                                         where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(b.phone)
                                           and o.author in ('cliente', 'equipe') and o.created_at > d.criada_em))
     and (b.trip_date = (now() at time zone 'America/Fortaleza')::date
          or not exists (select 1 from whatsapp_conversations w
                          join bot_observations o on o.conversation_id = w.id
                         where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(b.phone)
                           and o.author in ('cliente', 'equipe', 'bot') and o.created_at > now() - interval '10 minutes'))
   group by b.id, b.trip_date, b.updated_at
$$;
revoke all on function public.fn_corretor_pendentes() from public, anon, authenticated;
grant execute on function public.fn_corretor_pendentes() to service_role;

-- sem nome, telefone nem endereço do cadastro; número longo dentro da mensagem vira [numero]
create or replace function public.fn_corretor_fila(p_token text, p_limite integer default 10)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v jsonb;
begin
  if not public.fn_rotina_autorizada('corretor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(x.item order by x.trip_date, x.peso desc), '[]'::jsonb) into v
  from (
    select p.trip_date, p.peso, jsonb_build_object(
      'reservation_id', r.id, 'versao', p.versao,
      'reserva', jsonb_build_object(
        'data', t.trip_date, 'sentido', t.direction, 'ponto', rp.code, 'bairro', r.pickup_neighborhood, 'embarque', r.pickup_detail,
        'rua', r.street, 'desembarque', r.dropoff_location, 'quantidade', r.quantity, 'tipo', r.type, 'status', r.status,
        'origem', r.extra_data ->> 'origem',
        'criada_em', to_char(r.created_at at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI')),
      'outras_reservas', (
        select coalesce(jsonb_agg(jsonb_build_object('reservation_id', o.id, 'data', t2.trip_date, 'sentido', t2.direction,
                                                     'ponto', rp2.code, 'quantidade', o.quantity, 'status', o.status)
                                 order by t2.trip_date), '[]'::jsonb)
          from reservations o
          join trips t2 on t2.id = o.trip_id
          left join route_points rp2 on rp2.id = o.route_point_id
         where o.customer_id = r.customer_id and o.id <> r.id and o.deleted_at is null and o.type = 'passagem'
           and o.status in ('confirmada', 'pendente', 'espera') and t2.deleted_at is null
           and t2.trip_date >= (now() at time zone 'America/Fortaleza')::date),
      'sinais', (
        select coalesce(jsonb_agg(sn), '[]'::jsonb) from (
          select jsonb_build_object('fonte', 'correcao', 'peso', 'forte', 'area', k.area,
                   'o_que_errou', left(regexp_replace(k.o_que_errou, '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 200),
                   'o_certo', left(regexp_replace(k.o_certo, '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 200)) sn
            from bot_correcoes k
           where k.status = 'aberta'
             and (k.reserva_id = r.id or (k.reserva_id is null and k.telefone is not null and c.phone = any (fn_variantes_telefone(k.telefone))))
          union all
          select jsonb_build_object('fonte', 'auditor', 'peso', 'medio', 'resultado', a.resultado,
                   'achado', left(regexp_replace(coalesce(a.achado, ''), '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 200))
            from auditoria_reservas a where a.reservation_id = r.id and a.resultado in ('erro', 'duvida')
          union all
          select jsonb_build_object('fonte', 'revisor', 'peso', 'medio', 'resultado', v.resultado,
                   'observacoes', left(regexp_replace(coalesce(v.observacoes, ''), '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 200))
            from revisoes_reservas v
           where v.customer_id = r.customer_id and v.resultado = 'pendencia'
             and v.revisado_em = (select max(v2.revisado_em) from revisoes_reservas v2 where v2.customer_id = r.customer_id)
          union all
          select jsonb_build_object('fonte', 'pendencia', 'peso', 'forte', 'assunto', left(s.subject, 100))
            from support_tickets s where s.status = 'aberta' and s.meta ->> 'revisao_cliente' = r.customer_id::text
        ) q),
      'pontos_validos', (
        select jsonb_build_object(
          'ida', coalesce((select jsonb_agg(jsonb_build_object('code', z.code, 'nome', z.name) order by z.display_order)
                             from route_points z where z.direction = 'ida' and z.active and z.deleted_at is null), '[]'::jsonb),
          'volta', coalesce((select jsonb_agg(jsonb_build_object('code', z.code, 'nome', z.name) order by z.display_order)
                               from route_points z where z.direction = 'volta' and z.active and z.deleted_at is null), '[]'::jsonb))),
      'ja_perguntado', (
        select coalesce(jsonb_agg(distinct d.achados ->> 'codigo'), '[]'::jsonb)
          from corretor_decisoes d where d.reservation_id = r.id and d.acao = 'perguntar' and d.achados ->> 'codigo' is not null),
      'mensagens', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'id', m.id, 'quando', to_char(m.created_at at time zone 'America/Fortaleza', 'YYYY-MM-DD HH24:MI'),
                 'autor', m.author,
                 'texto', left(regexp_replace(m.content, '\+?\d[\d ().-]{7,}\d', '[numero]', 'g'), 400)) order by m.created_at), '[]'::jsonb)
          from (select o.id, o.created_at, o.author, o.content
                  from whatsapp_conversations w
                  join bot_observations o on o.conversation_id = w.id
                 where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone(c.phone)
                   and o.author in ('cliente', 'equipe', 'bot')
                 order by o.created_at + interval '0' desc limit 40) m)
    ) item
    from fn_corretor_pendentes() p
    join reservations r on r.id = p.reservation_id
    join trips t on t.id = r.trip_id
    left join route_points rp on rp.id = r.route_point_id
    join customers c on c.id = r.customer_id
    order by p.trip_date, p.peso desc
    limit greatest(1, least(coalesce(p_limite, 10), 20))
  ) x;
  return v;
end $$;
revoke all on function public.fn_corretor_fila(text, integer) from public;
grant execute on function public.fn_corretor_fila(text, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4) trava da conversa (A5): respeita a equipe, mas não exige o modo 'ia'
--    devolve {pode, acao: corrigir|sombra|esperar|registrar, codigo}
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_pode_agir(
  p_conversation_id uuid, p_reservation_id uuid, p_campos text[] default '{}'::text[], p_hora_prova timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_conv whatsapp_conversations%rowtype;
  v_cfg jsonb := fn_corretor_cfg();
  v_min integer := coalesce((v_cfg ->> 'equipe_quieta_min')::int, 30);
  v_hoje boolean;
  v_bot uuid;
  v_ligado boolean;
begin
  select * into v_conv from whatsapp_conversations where id = p_conversation_id and deleted_at is null;
  if not found then
    return jsonb_build_object('pode', false, 'acao', 'registrar', 'codigo', 'SEM_CONVERSA');
  end if;
  select (t.trip_date = (now() at time zone 'America/Fortaleza')::date) into v_hoje
    from reservations r join trips t on t.id = r.trip_id where r.id = p_reservation_id;
  v_hoje := coalesce(v_hoje, false);
  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;

  if v_conv.equipe_escreveu_em is not null and v_conv.equipe_escreveu_em > now() - make_interval(mins => v_min) then
    return jsonb_build_object('pode', false, 'acao', 'esperar', 'codigo', 'EQUIPE_ATENDENDO');
  end if;
  if not v_hoje and exists (select 1 from bot_observations o
                             where o.conversation_id = p_conversation_id and o.author in ('cliente', 'equipe')
                               and o.created_at > now() - interval '10 minutes') then
    return jsonb_build_object('pode', false, 'acao', 'esperar', 'codigo', 'CONVERSA_ATIVA');
  end if;
  if fn_effective_attendance_mode(p_conversation_id) = 'humano'
     and exists (select 1 from audit_logs a
                  where a.entity_table = 'whatsapp_conversations' and a.entity_id = p_conversation_id
                    and a.action = 'status_change' and a.after_data ->> 'attendance_mode' = 'humano'
                    and a.performed_at > now() - interval '24 hours') then
    return jsonb_build_object('pode', false, 'acao', 'registrar', 'codigo', 'TRANSFERIDA');
  end if;
  -- pessoa mexeu na reserva depois da fala que serve de prova (conservador: qualquer campo; o refino por campo é do TS)
  if p_hora_prova is not null and exists (select 1 from audit_logs a
                                            where a.entity_table = 'reservations' and a.entity_id = p_reservation_id
                                              and a.action in ('update', 'status_change') and a.performed_at > p_hora_prova
                                              and a.performed_by is not null and a.performed_by is distinct from v_bot) then
    return jsonb_build_object('pode', false, 'acao', 'registrar', 'codigo', 'EQUIPE_MEXEU_DEPOIS');
  end if;
  select coalesce((value #>> '{piloto,ligado}')::boolean, false) into v_ligado from settings where key = 'bot_autonomia';
  if coalesce(v_ligado, false) and not coalesce(fn_piloto_vale(v_conv.phone), false) then
    return jsonb_build_object('pode', true, 'acao', 'sombra', 'codigo', 'PILOTO');
  end if;
  return jsonb_build_object('pode', true, 'acao', 'corrigir', 'codigo', null);
end $$;
revoke all on function public.fn_corretor_pode_agir(uuid, uuid, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.fn_corretor_pode_agir(uuid, uuid, text[], timestamptz) to service_role;
