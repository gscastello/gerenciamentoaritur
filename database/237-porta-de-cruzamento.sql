-- 237-porta-de-cruzamento.sql — Arion (#841): porta de cruzamento da cidade da Volta (v1), em MODO SOMBRA.
-- NÃO aplicada em produção. Idempotente. Requer 77/78 (cidade_lugares, fn_lugares_citados, fn_lugares_no_texto),
-- 66 (fn_normalizar_local, customer_habitual_addresses), 10 (dropoff_area). Projeto: docs/arion-evolucao/porta-de-cruzamento.md.
--
--   * fn_veredito_da_cidade(evid, escolhida, prova): PURA (immutable). Espelho em supabase/functions/_shared/portaDeCruzamentoPura.ts;
--     os mesmos casos rodam nos dois (database/tests/53-porta-de-cruzamento.sql, entre CASOS-INICIO e CASOS-FIM).
--   * fn_evidencias_da_cidade: só evidência ASSENTADA (embarcado, ou criada/alterada por pessoa); a própria reserva fica fora.
--   * fn_prova_do_cliente: "cliente disse" só com citação literal conferida numa mensagem do cliente (inbound) do mesmo telefone.
--   * trg_1_porta_de_cruzamento (BEFORE INSERT/UPDATE em reservations): grava o veredito em porta_cruzamento_decisoes.
--     settings.porta_cruzamento = {"modo":"sombra"|"aplicar","categorias":{"cidade_volta":"sombra"|"aplicar"|"desligada"}}.
--     Barra só com modo E categoria em "aplicar" (freio por categoria). Começa em sombra: em sombra NUNCA barra. Um erro do
--     cálculo vira uma linha 'erro' e nunca falha a gravação (nos dois modos). No modo aplicar: o bot não grava contra a evidência
--     (PORTA_CRUZAMENTO, P0001, detail JSON com as opções para perguntar ou abrir pendência); a pessoa grava discorda/ambíguo
--     só com extra_data.cruzamento_aceito = true. Limitação: no modo aplicar a recusa desfaz também a linha de decisão.

-- ---------------------------------------------------------------------
-- 1) Regra pura
-- ---------------------------------------------------------------------
create or replace function public.fn_veredito_da_cidade(p_evid jsonb, p_escolhida text, p_prova jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare
  v_outra text := case p_escolhida when 'pirapemas' then 'cantanhede' when 'cantanhede' then 'pirapemas' end;
  lo int; lx int; co int; cx int; v_cad text; v_lugar text; v_cost text; v_ver text; v_disse boolean; v_forte boolean;
begin
  if v_outra is null then
    return jsonb_build_object('veredito', 'sem_evidencia', 'cliente_disse', false, 'bot_pode_gravar', false,
      'lugar', 'nada', 'costume', 'nada', 'motivo', 'cidade_fora_da_regra', 'opcoes', jsonb_build_array('pirapemas', 'cantanhede'));
  end if;
  lo := coalesce((p_evid #>> array['lugares', p_escolhida])::int, 0);
  lx := coalesce((p_evid #>> array['lugares', v_outra])::int, 0);
  co := coalesce((p_evid #>> array['costume', p_escolhida])::int, 0);
  cx := coalesce((p_evid #>> array['costume', v_outra])::int, 0);
  v_cad := nullif(p_evid ->> 'cadastro', '');

  v_lugar := case
    when lo = 0 and lx = 0 then 'nada'
    when (lx = 0 and lo >= 2) or (lo >= 3 and lo >= 3 * lx) then 'concorda'
    when lx = 0 and lo = 1 then 'fraca'
    when lx >= 2 and lx >= 3 * lo then 'discorda'
    else 'ambiguo' end;
  -- o costume fixado pela equipe vence o histórico (como fn_endereco_de_costume)
  v_cost := case
    when v_cad is not null then case when v_cad = p_escolhida then 'concorda' else 'discorda' end
    when co = 0 and cx = 0 then 'nada'
    when cx = 0 or co >= 3 * cx then 'concorda'
    when co = 0 or cx >= 3 * co then 'discorda'
    else 'ambiguo' end;

  v_ver := case
    when 'discorda' in (v_lugar, v_cost) then
      case when 'concorda' in (v_lugar, v_cost) then 'ambiguo' else 'discorda' end
    when v_lugar = 'ambiguo' and v_cost = 'concorda' and lo >= lx then 'concorda'
    when 'ambiguo' in (v_lugar, v_cost) then 'ambiguo'
    when 'concorda' in (v_lugar, v_cost) then 'concorda'
    else 'sem_evidencia' end;

  v_disse := coalesce((p_prova ->> 'cliente_disse')::boolean, false);
  v_forte := lx >= 10 and lo = 0;
  return jsonb_build_object('veredito', v_ver, 'cliente_disse', v_disse,
    'bot_pode_gravar', v_ver = 'concorda' or (v_disse and not v_forte),
    'lugar', v_lugar, 'costume', v_cost,
    'motivo', case when v_disse and v_forte then 'cliente_disse_contra_evidencia_forte'
                   when v_disse then 'cliente_disse' else v_ver end,
    'opcoes', jsonb_build_array('pirapemas', 'cantanhede'));
end $$;
revoke all on function public.fn_veredito_da_cidade(jsonb, text, jsonb) from public, anon;
grant execute on function public.fn_veredito_da_cidade(jsonb, text, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2) Evidência assentada (lugar + costume), com a própria reserva fora
-- ---------------------------------------------------------------------
create or replace function public.fn_evidencias_da_cidade(p_texto text, p_customer_id uuid, p_excluir uuid, p_antes timestamptz)
returns jsonb language sql stable security definer set search_path = public as $$
  with bot as (select id from users where name = 'Bot WhatsApp' limit 1),
  assentadas as (
    select r.* from reservations r
    where r.deleted_at is null and r.type = 'passagem' and r.status in ('confirmada', 'embarcado')
      and r.id is distinct from p_excluir and (p_antes is null or r.created_at < p_antes)
      and (r.status = 'embarcado'
           or (r.created_by is not null and r.created_by is distinct from (select id from bot)
               and coalesce(r.extra_data ->> 'origem', '') not in ('agente', 'agendado_equipe'))
           or (r.updated_by is not null and r.updated_by is distinct from (select id from bot)))
  ),
  lugares as (
    select l.cidade, count(distinct v.reservation_id)::int n
    from fn_lugares_citados(coalesce(p_texto, '')) c
    join cidade_lugares l on l.nucleo = c.nucleo
    join cidade_lugares_vistas v on v.lugar_id = l.id
    join assentadas a on a.id = v.reservation_id
    group by l.cidade
  ),
  costume as (
    select case when t.direction = 'volta' then rp.code else a.dropoff_area end cidade, count(*)::int n
    from assentadas a join trips t on t.id = a.trip_id left join route_points rp on rp.id = a.route_point_id
    where a.customer_id = p_customer_id
      and (case when t.direction = 'volta' then rp.code else a.dropoff_area end) in ('pirapemas', 'cantanhede')
    group by 1
  )
  select jsonb_build_object(
    'lugares', jsonb_build_object('pirapemas', coalesce((select n from lugares where cidade = 'pirapemas'), 0),
                                  'cantanhede', coalesce((select n from lugares where cidade = 'cantanhede'), 0)),
    'costume', jsonb_build_object('pirapemas', coalesce((select n from costume where cidade = 'pirapemas'), 0),
                                  'cantanhede', coalesce((select n from costume where cidade = 'cantanhede'), 0)),
    'cadastro', (select h.route_point_code from customer_habitual_addresses h
                 where h.customer_id = p_customer_id and h.direction = 'volta' and h.deleted_at is null
                   and h.route_point_code in ('pirapemas', 'cantanhede')
                   and (p_antes is null or h.created_at < p_antes)
                 order by h.updated_at desc limit 1))
$$;
revoke all on function public.fn_evidencias_da_cidade(text, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_evidencias_da_cidade(text, uuid, uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------
-- 3) "Cliente disse": citação literal conferida na mensagem do cliente
-- ---------------------------------------------------------------------
create or replace function public.fn_prova_do_cliente(p_customer_id uuid, p_prova jsonb, p_escolhida text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_trecho text := fn_normalizar_local(p_prova ->> 'trecho');
  v_msg uuid; v_texto text; v_outra text;
begin
  v_outra := case p_escolhida when 'pirapemas' then 'cantanhede' when 'cantanhede' then 'pirapemas' end;
  begin v_msg := (p_prova ->> 'msg')::uuid; exception when others then v_msg := null; end;
  if v_msg is null or coalesce(v_trecho, '') = '' or v_outra is null then
    return jsonb_build_object('cliente_disse', false);
  end if;
  select fn_normalizar_local(coalesce(m.content ->> 'content', m.content ->> 'text', m.content ->> 'transcricao')) into v_texto
  from whatsapp_messages m join whatsapp_conversations w on w.id = m.conversation_id
  join customers c on c.id = p_customer_id
  where m.id = v_msg and m.direction = 'inbound' and w.telefone_variantes && fn_variantes_telefone(c.phone);
  return jsonb_build_object('cliente_disse',
    coalesce(position(v_trecho in v_texto) > 0, false)
    and ((' ' || v_trecho || ' ') like ('% ' || p_escolhida || ' %')
         or exists (select 1 from fn_lugares_no_texto(p_prova ->> 'trecho') l
                    where case p_escolhida when 'pirapemas' then l.em_pirapemas and not l.em_cantanhede
                                           else l.em_cantanhede and not l.em_pirapemas end)));
end $$;
revoke all on function public.fn_prova_do_cliente(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.fn_prova_do_cliente(uuid, jsonb, text) to service_role;

-- ---------------------------------------------------------------------
-- 4) Decisões da porta (sem grant para anon; leitura só admin)
-- ---------------------------------------------------------------------
create table if not exists public.porta_cruzamento_decisoes (
  id             bigint generated always as identity primary key,
  reservation_id uuid not null,            -- sem FK: no INSERT a reserva ainda não existe quando o BEFORE grava
  operacao       text not null check (operacao in ('INSERT', 'UPDATE')),
  categoria      text not null,
  modo           text not null check (modo in ('sombra', 'aplicar')),
  ator           uuid,
  ator_tipo      text not null check (ator_tipo in ('bot', 'pessoa')),
  origem         text,
  escolhida      text,
  veredito       text not null check (veredito in ('concorda', 'discorda', 'ambiguo', 'sem_evidencia', 'erro')),
  cliente_disse  boolean not null default false,
  barraria       boolean not null,         -- o que o modo aplicar faria
  aceito         boolean not null default false,
  evidencias     jsonb not null default '{}'::jsonb,
  motivo         text,
  created_at     timestamptz not null default now()
);
create index if not exists idx_porta_cruzamento_reserva on public.porta_cruzamento_decisoes (reservation_id, created_at desc);
alter table public.porta_cruzamento_decisoes enable row level security;
revoke all on public.porta_cruzamento_decisoes from public, anon, authenticated, service_role;
grant select on public.porta_cruzamento_decisoes to authenticated, service_role;
drop policy if exists porta_cruzamento_decisoes_select on public.porta_cruzamento_decisoes;
create policy porta_cruzamento_decisoes_select on public.porta_cruzamento_decisoes for select to authenticated
  using ((select fn_has_role(array['admin']::user_role[])));

insert into public.settings (key, value)
values ('porta_cruzamento', '{"modo":"sombra","categorias":{"cidade_volta":"sombra"}}'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 5) Gatilho
-- ---------------------------------------------------------------------
create or replace function public.fn_porta_de_cruzamento()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_cfg jsonb; v_modo text; v_cat text; v_aplicar boolean; v_dir text; v_code text; v_bot uuid; v_ator uuid;
  v_eh_bot boolean; v_evid jsonb := '{}'::jsonb; v_prova jsonb; v_v jsonb; v_aceito boolean; v_barra boolean;
  v_ver text; v_motivo text;
begin
  if new.deleted_at is not null or new.type <> 'passagem' or new.status not in ('confirmada', 'pendente') then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status in ('confirmada', 'pendente')
     and new.route_point_id is not distinct from old.route_point_id and new.trip_id is not distinct from old.trip_id
     and new.pickup_detail is not distinct from old.pickup_detail and new.street is not distinct from old.street
     and new.reference_point is not distinct from old.reference_point then
    return new;
  end if;
  select value into v_cfg from settings where key = 'porta_cruzamento';
  v_modo := case when v_cfg ->> 'modo' = 'aplicar' then 'aplicar' else 'sombra' end;
  v_cat := coalesce(v_cfg #>> '{categorias,cidade_volta}', 'sombra');
  if v_cat = 'desligada' then return new; end if;
  v_aplicar := v_modo = 'aplicar' and v_cat = 'aplicar';

  select t.direction::text, rp.code into v_dir, v_code
  from trips t left join route_points rp on rp.id = new.route_point_id where t.id = new.trip_id;
  if v_dir is distinct from 'volta' or coalesce(v_code, '') not in ('pirapemas', 'cantanhede') then return new; end if;

  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
  v_ator := coalesce(auth.uid(), case when tg_op = 'UPDATE' then new.updated_by else new.created_by end);
  -- quem não se identifica é tratado como bot: nunca grava contra a evidência no modo aplicar
  v_eh_bot := v_ator is null or v_ator is not distinct from v_bot
              or (tg_op = 'INSERT' and coalesce(new.extra_data ->> 'origem', '') in ('agente', 'agendado_equipe'));
  v_aceito := not v_eh_bot and coalesce((new.extra_data ->> 'cruzamento_aceito')::boolean, false);

  begin
    v_evid := fn_evidencias_da_cidade(concat_ws(', ', new.pickup_detail, new.street, new.reference_point),
                                      new.customer_id, new.id, null);  -- sem corte de tempo ao vivo; o replay passa created_at
    v_prova := fn_prova_do_cliente(new.customer_id, coalesce(new.extra_data -> 'cruzamento_prova', '{}'::jsonb), v_code);
    v_v := fn_veredito_da_cidade(v_evid, v_code, v_prova);
    v_ver := v_v ->> 'veredito';
    v_motivo := v_v ->> 'motivo';
    v_barra := case when v_eh_bot then not (v_v ->> 'bot_pode_gravar')::boolean
                    else v_ver in ('discorda', 'ambiguo') and not v_aceito end;
  exception when others then
    -- falha aberta nos dois modos: um erro do cálculo nunca perde a reserva (AGENTS §6); fica a linha 'erro'
    v_ver := 'erro'; v_motivo := left(sqlerrm, 200); v_barra := false; v_v := '{}'::jsonb;
  end;

  if v_aplicar and v_barra then
    raise exception 'PORTA_CRUZAMENTO: a cidade da Volta (%) não confere com a evidência (%).', v_code, v_ver
      using errcode = 'P0001',
            detail = jsonb_build_object('campo', 'cidade_volta', 'escolhida', v_code, 'veredito', v_ver,
              'motivo', v_motivo, 'opcoes', v_v -> 'opcoes', 'evidencias', v_evid,
              'quem', case when v_eh_bot then 'bot' else 'pessoa' end)::text,
            hint = case when v_eh_bot then 'perguntar ao cliente ou abrir pendência'
                        else 'confirmar com extra_data.cruzamento_aceito = true' end;
  end if;

  begin
    insert into porta_cruzamento_decisoes (reservation_id, operacao, categoria, modo, ator, ator_tipo, origem, escolhida,
      veredito, cliente_disse, barraria, aceito, evidencias, motivo)
    values (new.id, tg_op, 'cidade_volta', v_modo, v_ator, case when v_eh_bot then 'bot' else 'pessoa' end,
      new.extra_data ->> 'origem', v_code, v_ver, coalesce((v_v ->> 'cliente_disse')::boolean, false), v_barra, v_aceito,
      v_evid, v_motivo);
  exception when others then
    null;   -- registrar nunca derruba a gravação da reserva
  end;
  return new;
end $$;
revoke all on function public.fn_porta_de_cruzamento() from public, anon, authenticated;

drop trigger if exists trg_1_porta_de_cruzamento on public.reservations;
create trigger trg_1_porta_de_cruzamento
  before insert or update of route_point_id, trip_id, pickup_detail, street, reference_point, extra_data, status
  on public.reservations
  for each row execute function public.fn_porta_de_cruzamento();
