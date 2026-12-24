-- 221-corretor-consolidar-relatorio-freio.sql — Corretor automático (#841), parte 5: aprender, relatar e frear
-- NÃO aplicada em produção. Projeto: docs/arion-evolucao/corretor-automatico.md (§5, §6, §7). Requer 142, 148, 160, 161, 192, 204, 217-220.
--
--   * fn_corretor_mexida_por_pessoa(decisão): pessoa mexeu nos MESMOS campos em até 72 h depois da correção (erro do Corretor, §6).
--   * fn_corretor_freio(): orçamento de erro (no máximo 1 erro por 1.000 reservas em 14 dias) e freio: estourou -> modo 'sombra'.
--     Também dispara na hora em que uma decisão vira 'desfeita' (gatilho).
--   * fn_corretor_consolidar() (cron diário 06:40 Fortaleza): decisão 'aplicada' há >= 72 h e sem erro vira caso de regressão
--     (rpc_caso_da_correcao, sem duplicar; só correção de leitura do Agendado vira caso, regra da 142), estado 'consolidada';
--     3+ consolidadas com a mesma causa/categoria/módulo em 14 dias geram UMA lição em estado 'proposta' (nunca ativa).
--   * fn_corretor_relatorio() (cron diário 07:40 Fortaleza): uma notificação em português (kind 'corretor'), sem dado de passageiro.
-- Aditiva e idempotente.

-- ---------------------------------------------------------------------
-- 0) kind 'corretor' em app_notifications (acrescenta à lista que já existe, sem reescrever a de ninguém)
-- ---------------------------------------------------------------------
do $$
declare v_def text; v_kinds text[];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conname = 'app_notifications_kind_check' and conrelid = 'public.app_notifications'::regclass;
  if v_def is null or v_def like '%''corretor''%' then return; end if;
  select array_agg(m[1]) into v_kinds from regexp_matches(v_def, '''([a-z_]+)''', 'g') m;
  alter table public.app_notifications drop constraint app_notifications_kind_check;
  execute format('alter table public.app_notifications add constraint app_notifications_kind_check check (kind in (%s))',
                 (select string_agg(quote_literal(k), ', ') from unnest(array_append(v_kinds, 'corretor')) k));
end $$;

-- ---------------------------------------------------------------------
-- 1) erro do Corretor: pessoa mudou os mesmos campos em até 72 h
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_mexida_por_pessoa(p_decisao_id uuid)
returns boolean
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare d corretor_decisoes; v_bot uuid; v_cur jsonb; v_k text;
begin
  select * into d from corretor_decisoes where id = p_decisao_id;
  if not found or d.estado <> 'aplicada' or d.depois is null or d.antes is null then return false; end if;
  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
  if not exists (select 1 from audit_logs a
                  where a.entity_table = 'reservations' and a.entity_id = d.reservation_id
                    and a.performed_by is not null and a.performed_by is distinct from v_bot
                    and a.performed_at > d.criada_em and a.performed_at <= d.criada_em + interval '72 hours') then
    return false;
  end if;
  v_cur := fn_reserva_para_proposta(d.reservation_id);
  if v_cur is null then return false; end if;
  -- só campos da rota e do endereço: preço, pagamento e status não são "erro do Corretor"
  for v_k in select k from unnest(array['data', 'sentido', 'ponto', 'quantidade', 'bairro', 'embarque', 'rua', 'referencia',
                                        'desembarque', 'area_desembarque', 'detalhe_desembarque']) k loop
    if (d.antes -> v_k) is distinct from (d.depois -> v_k) and (v_cur -> v_k) is distinct from (d.depois -> v_k) then
      return true;
    end if;
  end loop;
  return false;
end $$;
revoke all on function public.fn_corretor_mexida_por_pessoa(uuid) from public, anon, authenticated;
grant execute on function public.fn_corretor_mexida_por_pessoa(uuid) to service_role;

-- ---------------------------------------------------------------------
-- 2) orçamento de erro e freio (§6): estourou -> o Corretor todo em sombra
--    p_total_reservas só existe para o teste fixar o denominador; em produção é a contagem real dos últimos 14 dias
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_freio(p_total_reservas integer default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_erros integer; v_res integer; v_estourou boolean; v_modo text;
begin
  select count(*) into v_erros from corretor_decisoes
   where (estado = 'desfeita' and desfeita_em > now() - interval '14 days')
      or (estado = 'aplicada' and motivo = 'mexida_por_pessoa' and criada_em > now() - interval '14 days');
  v_res := coalesce(p_total_reservas, (select count(*) from reservations
                                        where created_at > now() - interval '14 days' and type = 'passagem' and deleted_at is null));
  v_estourou := v_erros > 0 and v_erros * 1000 > v_res;   -- mais de 1 erro por 1.000 reservas
  v_modo := fn_corretor_cfg() ->> 'modo';
  if v_estourou and v_modo is distinct from 'sombra' then
    update settings set value = jsonb_set(coalesce(value, '{}'::jsonb), '{modo}', '"sombra"'::jsonb, true) where key = 'corretor';
  end if;
  return jsonb_build_object('erros_14d', v_erros, 'reservas_14d', v_res, 'estourou', v_estourou, 'modo_antes', v_modo);
end $$;
revoke all on function public.fn_corretor_freio(integer) from public, anon, authenticated;
grant execute on function public.fn_corretor_freio(integer) to service_role;

create or replace function public.fn_corretor_freio_gatilho() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  perform fn_corretor_freio();
  return null;
end $$;
revoke all on function public.fn_corretor_freio_gatilho() from public, anon, authenticated;
drop trigger if exists trg_corretor_freio on public.corretor_decisoes;
create trigger trg_corretor_freio after update of estado on public.corretor_decisoes
  for each row when (new.estado = 'desfeita' and old.estado is distinct from 'desfeita')
  execute function public.fn_corretor_freio_gatilho();

-- ---------------------------------------------------------------------
-- 3) consolidar: caso de regressão + lição proposta
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_consolidar()
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  d corretor_decisoes; k bot_correcoes; g record;
  v_mid text; v_esperado jsonb; v_r jsonb; v_caso uuid; v_nota text; v_n int; v_titulo text; v_conteudo text; v_risco text;
  n_consol int := 0; n_caso int := 0; n_sem_caso int := 0; n_mexida int := 0; n_licoes int := 0;
begin
  for d in select * from corretor_decisoes
            where estado = 'aplicada' and motivo is distinct from 'mexida_por_pessoa'
            order by criada_em for update skip locked loop
    -- erro do Corretor: marca (a decisão fica 'aplicada', fora da consolidação) e tira a categoria do automático
    if fn_corretor_mexida_por_pessoa(d.id) then
      update corretor_decisoes set motivo = 'mexida_por_pessoa' where id = d.id;
      if d.categoria is not null then
        update settings set value = jsonb_set(coalesce(value, '{}'::jsonb), array['categorias', d.categoria], '"sombra"'::jsonb, true) where key = 'corretor';
      end if;
      n_mexida := n_mexida + 1;
      continue;
    end if;
    if d.consolidar_em is null or d.consolidar_em > now() then continue; end if;

    v_caso := null; v_nota := null;
    -- caso já existente desta correção (nada de duplicar)
    if d.caso_id is not null then
      v_caso := d.caso_id;
    elsif d.correcao_id is not null then
      select id into v_caso from bot_casos where observacao like '%correção ' || d.correcao_id::text || '%' limit 1;
    end if;
    if v_caso is null and d.correcao_id is not null then
      select * into k from bot_correcoes where id = d.correcao_id;
      if found and k.area = 'leitura_agendado' then
        -- o esperado é a leitura certa da marca: todas as reservas que a mesma marca lançou, como estão hoje
        select substring(whatsapp_source_message_id from '^(cw-\d+-agendado-)') into v_mid from reservations where id = d.reservation_id;
        select coalesce(jsonb_agg(jsonb_build_object(
                 'acao', 'criar', 'trip_date', t.trip_date, 'direction', t.direction, 'route_point_code', rp.code, 'quantity', r.quantity,
                 'type', 'passagem', 'pickup_neighborhood', r.pickup_neighborhood, 'pickup_detail', r.pickup_detail,
                 'dropoff_location', r.dropoff_location) order by t.trip_date, t.direction), '[]'::jsonb)
          into v_esperado
          from reservations r join trips t on t.id = r.trip_id left join route_points rp on rp.id = r.route_point_id
         where r.deleted_at is null and r.type = 'passagem' and r.status in ('confirmada', 'pendente', 'espera')
           and (r.id = d.reservation_id or (v_mid is not null and r.whatsapp_source_message_id like v_mid || '%'));
        v_r := rpc_caso_da_correcao(d.correcao_id, v_esperado);
        if coalesce((v_r ->> 'success')::boolean, false) then
          v_caso := (v_r ->> 'caso')::uuid;
        else
          v_nota := 'sem caso: ' || left(regexp_replace(coalesce(v_r ->> 'message', '?'), '\d{6,}', '***', 'g'), 200);
        end if;
      else
        v_nota := 'sem caso: só correção de leitura do Agendado vira caso';
      end if;
    elsif v_caso is null then
      v_nota := 'sem caso: decisão sem correção registrada';
    end if;

    update corretor_decisoes set estado = 'consolidada', caso_id = v_caso, nota = coalesce(v_nota, nota) where id = d.id;
    if v_caso is not null and d.correcao_id is not null then
      update bot_correcoes set caso_id = v_caso where id = d.correcao_id;
      n_caso := n_caso + 1;
    else
      n_sem_caso := n_sem_caso + 1;
    end if;
    n_consol := n_consol + 1;
  end loop;

  -- padrão repetido: 3+ consolidadas com a mesma causa + categoria + módulo em 14 dias = UMA lição 'proposta' (o dono decide)
  for g in select causa, categoria, coalesce(nullif(btrim(modulo), ''), 'geral') modulo, count(*) n
             from corretor_decisoes
            where estado = 'consolidada' and criada_em > now() - interval '14 days'
              and causa is not null and causa <> 'nao_e_erro' and categoria is not null
            group by 1, 2, 3 having count(*) >= 3 loop
    v_titulo := left('Corretor: ' || g.categoria || ' / ' || g.causa || ' / ' || regexp_replace(g.modulo, '\d{6,}', '***', 'g'), 120);
    continue when exists (select 1 from bot_learnings where kind = 'situacao' and lower(btrim(title)) = lower(btrim(v_titulo))
                           and status in ('ativa', 'proposta'));
    v_conteudo := left('Padrão repetido do Corretor: ' || g.n || ' correções de ' || g.categoria || ' com causa "' || g.causa
                       || '" no módulo "' || regexp_replace(g.modulo, '\d{6,}', '***', 'g')
                       || '" nos últimos 14 dias. Revisar a regra ou o conhecimento desse módulo; o Corretor não ativa nada sozinho.', 800);
    v_risco := fn_conhecimento_risco(fn_conhecimento_categoria('situacao'), v_titulo || ' ' || v_conteudo);
    insert into bot_learnings (kind, title, content, status, needs_review, evidence_count, origem, risco)
    values ('situacao', v_titulo, v_conteudo, 'proposta', true, g.n::int, 'arion', v_risco);
    n_licoes := n_licoes + 1;
  end loop;

  return jsonb_build_object('consolidadas', n_consol, 'com_caso', n_caso, 'sem_caso', n_sem_caso, 'mexidas_por_pessoa', n_mexida,
                            'licoes_propostas', n_licoes, 'freio', fn_corretor_freio());
end $$;
revoke all on function public.fn_corretor_consolidar() from public, anon, authenticated;
grant execute on function public.fn_corretor_consolidar() to service_role;

-- ---------------------------------------------------------------------
-- 4) relatório diário ao dono (§7): só contagens e ids curtos; dia sem movimento não manda
-- ---------------------------------------------------------------------
create or replace function public.fn_corretor_relatorio(p_dia date default null)
returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_dia date := coalesce(p_dia, (now() at time zone 'America/Fortaleza')::date - 1);
  v_ini timestamptz := v_dia::timestamp at time zone 'America/Fortaleza';
  v_fim timestamptz := (v_dia + 1)::timestamp at time zone 'America/Fortaleza';
  v_corr int; v_somb int; v_reg int; v_dono int; v_perg int; v_desf int; v_ids text; v_frio jsonb; v_fila int; v_cats text; v_cfg jsonb := fn_corretor_cfg();
  v_corpo text; v_erros int; v_res int; v_estourou boolean;
begin
  if exists (select 1 from app_notifications where kind = 'corretor' and meta ->> 'dia' = v_dia::text) then return 'ja_enviado'; end if;
  select count(*) filter (where estado in ('aplicada', 'consolidada') and acao = 'corrigir' and criada_em >= v_ini and criada_em < v_fim),
         count(*) filter (where estado = 'sombra' and criada_em >= v_ini and criada_em < v_fim),
         count(*) filter (where estado = 'registrada' and criada_em >= v_ini and criada_em < v_fim),
         count(*) filter (where estado = 'registrada' and criada_em >= v_ini and criada_em < v_fim
                            and (motivo like 'precisa_dono%' or motivo like 'cancelamento%' or motivo = 'divergencia_sem_prova')),
         count(*) filter (where estado = 'perguntada' and criada_em >= v_ini and criada_em < v_fim),
         count(*) filter (where estado = 'desfeita' and desfeita_em >= v_ini and desfeita_em < v_fim),
         string_agg(left(reservation_id::text, 8), ', ') filter (where estado = 'desfeita' and desfeita_em >= v_ini and desfeita_em < v_fim)
    into v_corr, v_somb, v_reg, v_dono, v_perg, v_desf, v_ids from corretor_decisoes;
  if v_corr + v_somb + v_reg + v_perg + v_desf = 0 then return 'sem_movimento'; end if;

  v_frio := fn_corretor_freio();
  v_erros := (v_frio ->> 'erros_14d')::int; v_res := (v_frio ->> 'reservas_14d')::int; v_estourou := (v_frio ->> 'estourou')::boolean;
  v_fila := (select count(*) from fn_corretor_pendentes());
  v_cats := (select string_agg(key, ', ' order by key) from jsonb_each_text(coalesce(v_cfg -> 'categorias', '{}'::jsonb)) where value = 'aplicar');
  v_corpo := format('Corretor (%s): %s corrigida(s) sozinho, %s em sombra, %s pergunta(s) ao cliente, %s só registrada(s) (%s para você), %s erro(s) desfeito(s)%s.',
                    to_char(v_dia, 'DD/MM'), v_corr, v_somb, v_perg, v_reg, v_dono, v_desf, case when v_ids is not null then ' (reservas ' || v_ids || ')' else '' end)
            || E'\n' || format('Orçamento de erro (14 dias): %s erro(s) em %s reservas, limite 1 por 1.000: %s.',
                    v_erros, v_res, case when v_estourou then 'ESTOURADO, Corretor em sombra' else 'dentro' end)
            || E'\n' || format('Modo: %s. Categorias em aplicar: %s. Fila agora: %s.', coalesce(v_cfg ->> 'modo', 'sombra'), coalesce(v_cats, 'nenhuma'), v_fila);
  insert into app_notifications (kind, title, body, meta)
  values ('corretor', 'Relatório do Corretor', v_corpo,
          jsonb_build_object('dia', v_dia, 'corrigidas', v_corr, 'sombra', v_somb, 'registradas', v_reg, 'perguntas', v_perg, 'desfeitas', v_desf,
                             'erros_14d', v_erros, 'reservas_14d', v_res, 'estourou', v_estourou));
  return 'enviado';
end $$;
revoke all on function public.fn_corretor_relatorio(date) from public, anon, authenticated;
grant execute on function public.fn_corretor_relatorio(date) to service_role;

-- crons em UTC (Fortaleza = UTC-3, sem horário de verão): 06:40 consolida, 07:40 relata (depois do relatório do autoaperfeiçoamento)
do $$
begin
  perform cron.unschedule('corretor-consolidar') where exists (select 1 from cron.job where jobname = 'corretor-consolidar');
  perform cron.schedule('corretor-consolidar', '40 9 * * *', 'select public.fn_corretor_consolidar();');
  perform cron.unschedule('corretor-relatorio') where exists (select 1 from cron.job where jobname = 'corretor-relatorio');
  perform cron.schedule('corretor-relatorio', '40 10 * * *', 'select public.fn_corretor_relatorio();');
end $$;
