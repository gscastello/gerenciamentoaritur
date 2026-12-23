-- 209-analises-do-arion.sql — Arion, Fase 5 (#841), passo 5.1: análises por tema pela conversa (só leitura, só admin)
--
-- rpc_arion_analise(p_tema, p_dias, p_actor): o contrato que supabase/functions/_shared/assistente.ts (ferramenta `analisar`) e
-- analisePura.ts esperam: {success, tema, dias, desde, ate, contagens, itens, ...}. Cada número de `contagens` é uma Medida
-- {valor, amostra, fonte|motivo}: sem amostra o valor é null (o texto vira "sem dados", nunca "0"). Contagem de eventos: amostra = o
-- próprio total; contagem dentro de uma população (operações, mensagens): amostra = o tamanho da população.
-- Regras (AGENTS §8, plano 5.1, prompt mestre §8.1 e §11):
--   * só service_role; o ator vem verificado (fn_ator_efetivo, como na 193/201) e tem de ser ADMIN: as análises do atendimento
--     são do administrador (a matriz fn_assistente_pode não tem nada de análise para os outros papéis);
--   * motor separado (arion x assistente) quando a fonte tem motor; nunca somado;
--   * SEM telefone: os textos livres (pergunta, motivo, achado) passam por fn_arion_limpar (corta números, e-mails, tamanho);
--     passageiro só pelo primeiro nome; nenhum campo chama-se telefone/phone;
--   * no máximo 20 itens por consulta; janela 1 a 90 dias, fora disso recusa (JANELA_INVALIDA), nunca ajusta calado;
--   * não inventa: o que o banco não guarda não aparece.
-- Não muda tabela nem dado. Idempotente.

-- Medida: valor nulo ou sem amostra vira {valor null, amostra 0}; o resto fica como veio. A chave "valor" nunca some (analisePura.ehMedida).
create or replace function public.fn_arion_medida(p_valor numeric, p_amostra numeric, p_fonte text default null)
returns jsonb
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case when p_valor is null or coalesce(p_amostra, 0) <= 0
              then jsonb_build_object('valor', null, 'amostra', 0)
              else jsonb_build_object('valor', p_valor, 'amostra', p_amostra) end
         || case when p_fonte is null then '{}'::jsonb else jsonb_build_object('fonte', p_fonte) end
$$;

-- O que não é medido diz o motivo (nunca zero, nunca estimativa).
create or replace function public.fn_arion_nao_medido(p_motivo text)
returns jsonb
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object('valor', null, 'amostra', 0, 'motivo', p_motivo)
$$;

-- Texto livre sem número de telefone nem e-mail, em uma linha e com tamanho limitado.
create or replace function public.fn_arion_limpar(p_texto text, p_max int default 120)
returns text
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select left(btrim(regexp_replace(
           regexp_replace(regexp_replace(coalesce(p_texto, ''), '[^[:space:]]+@[^[:space:]]+', '[e-mail]', 'g'),
                          '[0-9][0-9 ()+.-]{6,}[0-9]', '[número]', 'g'),
           '[[:space:]]+', ' ', 'g')), greatest(p_max, 1))
$$;

-- Atual x anterior (desempenho): variação percentual só com anterior positivo.
create or replace function public.fn_arion_par(p_atual numeric, p_anterior numeric, p_am_atual numeric, p_am_anterior numeric, p_fonte text default null)
returns jsonb
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select jsonb_build_object(
    'atual', public.fn_arion_medida(p_atual, p_am_atual, p_fonte),
    'anterior', public.fn_arion_medida(p_anterior, p_am_anterior, p_fonte),
    'variacao_pct', public.fn_arion_medida(
        case when coalesce(p_am_atual, 0) > 0 and coalesce(p_am_anterior, 0) > 0 and p_anterior <> 0
             then round(100.0 * (p_atual - p_anterior) / p_anterior, 1) end,
        p_am_anterior, p_fonte))
$$;

-- Quem pediu: identidade verificada e admin. Devolve o erro pronto ou null.
create or replace function public.fn_arion_barrar(p_actor uuid)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if public.fn_ator_efetivo(p_actor) is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'message', 'Quem pediu não foi identificado.');
  end if;
  if public.fn_papel_efetivo(p_actor) is distinct from 'admin'::user_role then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'message', 'Só o administrador vê as análises do atendimento.');
  end if;
  return null;
end;
$$;

revoke all on function public.fn_arion_medida(numeric, numeric, text) from public, anon, authenticated;
revoke all on function public.fn_arion_nao_medido(text) from public, anon, authenticated;
revoke all on function public.fn_arion_limpar(text, int) from public, anon, authenticated;
revoke all on function public.fn_arion_par(numeric, numeric, numeric, numeric, text) from public, anon, authenticated;
revoke all on function public.fn_arion_barrar(uuid) from public, anon, authenticated;
grant execute on function public.fn_arion_medida(numeric, numeric, text) to service_role;
grant execute on function public.fn_arion_nao_medido(text) to service_role;
grant execute on function public.fn_arion_limpar(text, int) to service_role;
grant execute on function public.fn_arion_par(numeric, numeric, numeric, numeric, text) to service_role;
grant execute on function public.fn_arion_barrar(uuid) to service_role;

create or replace function public.rpc_arion_analise(p_tema text, p_dias int default 7, p_actor uuid default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  c_max constant int := 20;
  v_erro jsonb := public.fn_arion_barrar(p_actor);
  v_ini timestamptz;
  v_ant timestamptz;
  v_bot uuid;
  v_cont jsonb;
  v_itens jsonb := '[]'::jsonb;
  v_nota text;
  r record;
  r2 record;
  r3 record;
begin
  if v_erro is not null then
    return v_erro;
  end if;
  if p_dias is null or p_dias < 1 or p_dias > 90 then
    return jsonb_build_object('success', false, 'codigo', 'JANELA_INVALIDA', 'message', 'A janela vai de 1 a 90 dias.');
  end if;
  if p_tema is null or p_tema <> all (array['desempenho', 'transferencias', 'sem_resposta', 'erros_repetidos', 'reservas_pendentes',
       'alteracoes', 'cancelamentos', 'operacoes_falhas', 'sem_confirmacao', 'inconsistencias', 'operacoes_pendentes']) then
    return jsonb_build_object('success', false, 'codigo', 'TEMA_INVALIDO', 'message', 'Tema de análise desconhecido.');
  end if;
  v_ini := now() - make_interval(days => p_dias);
  v_ant := v_ini - make_interval(days => p_dias);
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);

  if p_tema = 'desempenho' then
    -- atendimento do Arion (WhatsApp) nesta janela e na anterior, do mesmo tamanho, para a tendência
    select count(*) filter (where created_at >= v_ini) m_at, count(*) filter (where created_at < v_ini) m_an,
           count(*) filter (where created_at >= v_ini and processamento = 'concluida') c_at,
           count(*) filter (where created_at < v_ini and processamento = 'concluida') c_an,
           count(*) filter (where created_at >= v_ini and processamento = 'falhou') f_at,
           count(*) filter (where created_at < v_ini and processamento = 'falhou') f_an,
           (percentile_cont(0.5) within group (order by extract(epoch from processado_em - created_at))
              filter (where created_at >= v_ini and processamento = 'concluida' and processado_em is not null)) t_at,
           (percentile_cont(0.5) within group (order by extract(epoch from processado_em - created_at))
              filter (where created_at < v_ini and processamento = 'concluida' and processado_em is not null)) t_an,
           count(*) filter (where created_at >= v_ini and processamento = 'concluida' and processado_em is not null) nt_at,
           count(*) filter (where created_at < v_ini and processamento = 'concluida' and processado_em is not null) nt_an
      into r from whatsapp_messages where direction = 'inbound' and created_at >= v_ant;
    select count(*) filter (where criado_em >= v_ini) o_at, count(*) filter (where criado_em < v_ini) o_an,
           count(*) filter (where criado_em >= v_ini and estado = 'concluida') oc_at,
           count(*) filter (where criado_em < v_ini and estado = 'concluida') oc_an,
           count(*) filter (where criado_em >= v_ini and estado in ('concluida', 'falhou', 'parcialmente_concluida', 'interrompida')) oe_at,
           count(*) filter (where criado_em < v_ini and estado in ('concluida', 'falhou', 'parcialmente_concluida', 'interrompida')) oe_an
      into r2 from bot_operacoes where motor = 'arion' and criado_em >= v_ant;
    select count(*) filter (where performed_at >= v_ini) t_at, count(*) filter (where performed_at < v_ini) t_an
      into r3 from audit_logs
     where entity_table = 'whatsapp_conversations' and performed_at >= v_ant and after_data ->> 'attendance_mode' = 'humano';
    v_cont := jsonb_build_object(
      'motor', 'arion',
      'mensagens_recebidas', public.fn_arion_par(r.m_at, r.m_an, r.m_at, r.m_an, 'whatsapp_messages'),
      'taxa_mensagens_concluidas_pct', public.fn_arion_par(
          round(100.0 * r.c_at / nullif(r.c_at + r.f_at, 0), 1), round(100.0 * r.c_an / nullif(r.c_an + r.f_an, 0), 1),
          r.c_at + r.f_at, r.c_an + r.f_an, 'whatsapp_messages'),
      'tempo_de_processamento_p50_s', public.fn_arion_par(round(r.t_at::numeric, 1), round(r.t_an::numeric, 1), r.nt_at, r.nt_an, 'whatsapp_messages'),
      'operacoes', public.fn_arion_par(r2.o_at, r2.o_an, r2.o_at, r2.o_an, 'bot_operacoes'),
      'taxa_sucesso_operacoes_pct', public.fn_arion_par(
          round(100.0 * r2.oc_at / nullif(r2.oe_at, 0), 1), round(100.0 * r2.oc_an / nullif(r2.oe_an, 0), 1), r2.oe_at, r2.oe_an, 'bot_operacoes'),
      'transferencias_para_humano', public.fn_arion_par(r3.t_at, r3.t_an, r3.t_at, r3.t_an, 'audit_logs'));
    v_nota := 'Janela atual comparada com a anterior do mesmo tamanho; só o motor Arion (WhatsApp). O Assistente tem as métricas próprias.';

  elsif p_tema = 'transferencias' then
    select count(*) n into r from audit_logs
     where entity_table = 'whatsapp_conversations' and performed_at >= v_ini and after_data ->> 'attendance_mode' = 'humano';
    select count(*) n into r2 from bot_unanswered where created_at >= v_ini;
    select count(*) n into r3 from bot_tarefas where estado = 'aguardando_humano';
    v_cont := jsonb_build_object(
      'transferencias_para_humano', public.fn_arion_medida(r.n, r.n, 'audit_logs'),
      'perguntas_sem_resposta', public.fn_arion_medida(r2.n, r2.n, 'bot_unanswered'),
      'tarefas_aguardando_humano', public.fn_arion_medida(r3.n, r3.n, 'bot_tarefas'));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.n desc, x.motivo), '[]'::jsonb) into v_itens from (
      select * from (
        select 'transferencia'::text fonte, 'sem motivo registrado'::text motivo, r.n::bigint n where r.n > 0
        union all
        select 'pergunta_sem_resposta', coalesce(nullif(public.fn_arion_limpar(reason, 80), ''), 'sem motivo registrado'), count(*)
          from bot_unanswered where created_at >= v_ini group by 2
        union all
        select 'tarefa_aguardando_humano', tipo, count(*) from bot_tarefas where estado = 'aguardando_humano' group by 2) u
       order by n desc, motivo limit c_max) x;
    v_nota := 'O banco não guarda o motivo de cada transferência: o que aparece vem das perguntas sem resposta e das tarefas.';

  elsif p_tema = 'sem_resposta' then
    select count(*) n, count(*) filter (where resolved_at is null) abertas, count(*) filter (where resolved_at is not null) resolvidas
      into r from bot_unanswered where created_at >= v_ini;
    select count(*) n into r2 from (
      select lower(public.fn_arion_limpar(question, 120)) q from bot_unanswered where created_at >= v_ini group by 1 having count(*) >= 3) g;
    v_cont := jsonb_build_object(
      'perguntas_sem_resposta', public.fn_arion_medida(r.n, r.n, 'bot_unanswered'),
      'abertas', public.fn_arion_medida(r.abertas, r.n, 'bot_unanswered'),
      'resolvidas', public.fn_arion_medida(r.resolvidas, r.n, 'bot_unanswered'),
      'perguntas_repetidas_3_ou_mais', public.fn_arion_medida(r2.n, r.n, 'bot_unanswered'));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.n desc, x.pergunta), '[]'::jsonb) into v_itens from (
      select lower(public.fn_arion_limpar(question, 120)) pergunta, count(*) n, count(*) filter (where resolved_at is null) abertas,
             max(created_at) ultima
        from bot_unanswered where created_at >= v_ini group by 1 order by 2 desc, 1 limit c_max) x;

  elsif p_tema = 'erros_repetidos' then
    select count(*) filter (where motor = 'arion') ops_arion, count(*) filter (where motor = 'assistente') ops_assist,
           count(*) filter (where motor = 'arion' and (estado in ('falhou', 'parcialmente_concluida') or verificacao ->> 'ok' = 'false')) err_arion,
           count(*) filter (where motor = 'assistente' and (estado in ('falhou', 'parcialmente_concluida') or verificacao ->> 'ok' = 'false')) err_assist
      into r from bot_operacoes where criado_em >= v_ini;
    select count(*) n into r2 from bot_correcoes where created_at >= v_ini;
    v_cont := jsonb_build_object(
      'arion', jsonb_build_object('operacoes_com_erro', public.fn_arion_medida(r.err_arion, r.ops_arion, 'bot_operacoes')),
      'assistente', jsonb_build_object('operacoes_com_erro', public.fn_arion_medida(r.err_assist, r.ops_assist, 'bot_operacoes')),
      'correcoes_registradas', public.fn_arion_medida(r2.n, r2.n, 'bot_correcoes'));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.n desc, x.origem, x.detalhe), '[]'::jsonb) into v_itens from (
      select * from (
        select 'correcao'::text origem, null::text motor, coalesce(area, 'outro') || coalesce(' / ' || modulo, '') detalhe, null::text estado,
               count(*) n, max(created_at) ultima
          from bot_correcoes where created_at >= v_ini group by area, modulo
        union all
        select 'operacao', motor, acao || coalesce(' (erro ' || codigo || ')', ''), estado, count(*), max(criado_em)
          from (select motor, acao, estado, criado_em, case when erro ~ '^[A-Za-z0-9_.:-]{1,40}$' then erro end codigo
                  from bot_operacoes
                 where criado_em >= v_ini and (estado in ('falhou', 'parcialmente_concluida') or verificacao ->> 'ok' = 'false')) e
         group by motor, acao, estado, codigo) u
       where n >= 2 order by n desc, origem, detalhe limit c_max) x;
    v_nota := 'Só entram os erros que se repetiram (2 vezes ou mais).';

  elsif p_tema in ('reservas_pendentes', 'inconsistencias') then
    select count(*) filter (where status = 'pendente') pend,
           count(*) n_ativas,
           count(*) filter (where created_at >= v_ini and status in ('pendente', 'confirmada') and type = 'passagem' and route_point_id is null
                              and coalesce(btrim(pickup_neighborhood), '') = '' and coalesce(btrim(street), '') = ''
                              and coalesce(btrim(pickup_detail), '') = '') sem_ponto
      into r from reservations where deleted_at is null and status in ('pendente', 'confirmada');
    select count(*) filter (where resultado = 'erro') erro, count(*) filter (where resultado = 'duvida') duvida, count(*) n
      into r2 from auditoria_reservas where auditada_em >= v_ini;
    if p_tema = 'reservas_pendentes' then
      select count(*) n into r3 from customers c join reservations v on v.customer_id = c.id
       where v.deleted_at is null and v.status in ('pendente', 'confirmada') and v.created_at >= v_ini and coalesce(btrim(c.phone), '') = '';
      v_cont := jsonb_build_object(
        'reservas_pendentes_agora', public.fn_arion_medida(r.pend, r.n_ativas, 'reservations'),
        'incompletas_sem_ponto_na_janela', public.fn_arion_medida(r.sem_ponto, r.n_ativas, 'reservations'),
        'sem_contato_na_janela', public.fn_arion_medida(r3.n, r.n_ativas, 'customers'),
        'auditoria_com_erro_ou_duvida', public.fn_arion_medida(r2.erro + r2.duvida, r2.n, 'auditoria_reservas'));
      select coalesce(jsonb_agg(to_jsonb(x) order by x.criada_em desc, x.reserva_id), '[]'::jsonb) into v_itens from (
        select v.id reserva_id, v.type::text tipo, v.status::text status, split_part(btrim(c.name), ' ', 1) passageiro,
               public.fn_arion_limpar(v.pending_reason, 100) motivo, v.created_at criada_em,
               case when v.status = 'pendente' then 'pendente' else 'sem ponto de embarque' end problema
          from reservations v join customers c on c.id = v.customer_id
         where v.deleted_at is null and v.status in ('pendente', 'confirmada')
           and (v.status = 'pendente'
                or (v.created_at >= v_ini and v.type = 'passagem' and v.route_point_id is null and coalesce(btrim(v.pickup_neighborhood), '') = ''
                    and coalesce(btrim(v.street), '') = '' and coalesce(btrim(v.pickup_detail), '') = ''))
         order by v.created_at desc, v.id limit c_max) x;
      v_nota := 'Pendentes: estado de agora. Incompletas e sem contato: reservas criadas na janela.';
    else
      select count(*) filter (where estado = 'parcialmente_concluida' or verificacao ->> 'ok' = 'false') div_arion, count(*) n_arion
        into r3 from bot_operacoes where motor = 'arion' and criado_em >= v_ini;
      select count(*) filter (where estado = 'parcialmente_concluida' or verificacao ->> 'ok' = 'false') div_assist, count(*) n_assist
        into r from bot_operacoes where motor = 'assistente' and criado_em >= v_ini;
      v_cont := jsonb_build_object(
        'auditoria_de_reservas', jsonb_build_object(
          'erro', public.fn_arion_medida(r2.erro, r2.n, 'auditoria_reservas'),
          'duvida', public.fn_arion_medida(r2.duvida, r2.n, 'auditoria_reservas')),
        'arion', jsonb_build_object('operacoes_divergentes', public.fn_arion_medida(r3.div_arion, r3.n_arion, 'bot_operacoes')),
        'assistente', jsonb_build_object('operacoes_divergentes', public.fn_arion_medida(r.div_assist, r.n_assist, 'bot_operacoes')));
      select coalesce(jsonb_agg(to_jsonb(x) order by x.quando desc, x.id), '[]'::jsonb) into v_itens from (
        select * from (
          select 'auditoria'::text fonte, null::text motor, a.reservation_id::text id, a.resultado estado,
                 public.fn_arion_limpar(a.achado, 120) detalhe, a.auditada_em quando
            from auditoria_reservas a where a.auditada_em >= v_ini and a.resultado in ('erro', 'duvida')
          union all
          select 'operacao', o.motor, o.id::text, o.estado, o.acao, o.criado_em
            from bot_operacoes o
           where o.criado_em >= v_ini and (o.estado = 'parcialmente_concluida' or o.verificacao ->> 'ok' = 'false')) u
         order by quando desc, id limit c_max) x;
    end if;

  elsif p_tema in ('alteracoes', 'cancelamentos') then
    with a as (
      select l.id, l.entity_id, l.performed_at, l.action::text acao, l.before_data, l.after_data,
             case when o.motor = 'assistente' then 'assistente'
                  when o.motor = 'arion' or (v_bot is not null and l.performed_by = v_bot) then 'arion'
                  when l.performed_by is null then 'nao_identificado'
                  else 'equipe' end quem,
             coalesce(l.action = 'status_change' and l.after_data ->> 'status' = 'cancelada', false) cancelou
        from audit_logs l left join bot_operacoes o on o.id = l.operacao_id
       where l.entity_table = 'reservations' and l.performed_at >= v_ini and l.action in ('update', 'status_change')
    )
    select count(*) filter (where cancelou = (p_tema = 'cancelamentos')) total,
           count(*) filter (where cancelou = (p_tema = 'cancelamentos') and quem = 'arion') arion,
           count(*) filter (where cancelou = (p_tema = 'cancelamentos') and quem = 'assistente') assistente,
           count(*) filter (where cancelou = (p_tema = 'cancelamentos') and quem = 'equipe') equipe,
           count(*) filter (where cancelou = (p_tema = 'cancelamentos') and quem = 'nao_identificado') nao_identificado
      into r from a;
    v_cont := jsonb_build_object(
      'total', public.fn_arion_medida(r.total, r.total, 'audit_logs'),
      'por_quem', jsonb_build_object(
        'arion', public.fn_arion_medida(r.arion, r.total, 'audit_logs'),
        'assistente', public.fn_arion_medida(r.assistente, r.total, 'audit_logs'),
        'equipe', public.fn_arion_medida(r.equipe, r.total, 'audit_logs'),
        'nao_identificado', public.fn_arion_medida(r.nao_identificado, r.total, 'audit_logs')));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.quando desc, x.reserva_id), '[]'::jsonb) into v_itens from (
      select l.entity_id reserva_id, l.performed_at quando, l.action::text tipo,
             case when o.motor = 'assistente' then 'assistente'
                  when o.motor = 'arion' or (v_bot is not null and l.performed_by = v_bot) then 'arion'
                  when l.performed_by is null then 'nao_identificado'
                  else 'equipe' end quem,
             case when p_tema = 'cancelamentos'
                  then to_jsonb(round((extract(epoch from l.performed_at - rs.created_at) / 3600)::numeric, 1))
                  else coalesce((select to_jsonb(array_agg(k order by k)) from jsonb_object_keys(l.after_data) k
                                  where k in ('trip_id', 'route_point_id', 'quantity', 'status', 'pickup_neighborhood', 'pickup_detail', 'street',
                                              'reference_point', 'dropoff_location', 'unit_price', 'total_price', 'payment_method')
                                    and l.before_data -> k is distinct from l.after_data -> k), '[]'::jsonb) end
               as detalhe
        from audit_logs l left join bot_operacoes o on o.id = l.operacao_id left join reservations rs on rs.id = l.entity_id
       where l.entity_table = 'reservations' and l.performed_at >= v_ini and l.action in ('update', 'status_change')
         and coalesce(l.action = 'status_change' and l.after_data ->> 'status' = 'cancelada', false) = (p_tema = 'cancelamentos')
       order by l.performed_at desc, l.entity_id limit c_max) x;
    v_nota := case when p_tema = 'cancelamentos' then 'detalhe = horas entre a criação e o cancelamento.'
                   else 'detalhe = campos que mudaram (sem os valores).' end;

  elsif p_tema = 'operacoes_falhas' then
    select count(*) filter (where motor = 'arion') a_n,
           count(*) filter (where motor = 'arion' and estado = 'falhou') a_f,
           count(*) filter (where motor = 'arion' and estado = 'parcialmente_concluida') a_p,
           count(*) filter (where motor = 'arion' and estado = 'interrompida') a_i,
           count(*) filter (where motor = 'assistente') s_n,
           count(*) filter (where motor = 'assistente' and estado = 'falhou') s_f,
           count(*) filter (where motor = 'assistente' and estado = 'parcialmente_concluida') s_p,
           count(*) filter (where motor = 'assistente' and estado = 'interrompida') s_i
      into r from bot_operacoes where criado_em >= v_ini;
    select count(*) filter (where estado = 'falhou') f, count(*) filter (where estado in ('concluida', 'falhou')) n
      into r2 from assistente_propostas where motor = 'assistente' and criada_em >= v_ini;
    v_cont := jsonb_build_object(
      'arion', jsonb_build_object(
        'falhou', public.fn_arion_medida(r.a_f, r.a_n, 'bot_operacoes'),
        'parcialmente_concluida', public.fn_arion_medida(r.a_p, r.a_n, 'bot_operacoes'),
        'interrompida', public.fn_arion_medida(r.a_i, r.a_n, 'bot_operacoes')),
      'assistente', jsonb_build_object(
        'falhou', public.fn_arion_medida(r.s_f, r.s_n, 'bot_operacoes'),
        'parcialmente_concluida', public.fn_arion_medida(r.s_p, r.s_n, 'bot_operacoes'),
        'interrompida', public.fn_arion_medida(r.s_i, r.s_n, 'bot_operacoes'),
        'propostas_que_falharam', public.fn_arion_medida(r2.f, r2.n, 'assistente_propostas')));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.quando desc, x.id), '[]'::jsonb) into v_itens from (
      select * from (
        select 'operacao'::text origem, o.motor, o.acao detalhe, o.estado, case when o.erro ~ '^[A-Za-z0-9_.:-]{1,40}$' then o.erro end codigo,
               o.criado_em quando, o.id::text id
          from bot_operacoes o where o.criado_em >= v_ini and o.estado in ('falhou', 'parcialmente_concluida', 'interrompida')
        union all
        select 'proposta', p.motor, p.tipo, p.estado, public.fn_arion_limpar(p.motivo, 80), p.criada_em, p.id::text
          from assistente_propostas p where p.motor = 'assistente' and p.criada_em >= v_ini and p.estado = 'falhou') u
       order by quando desc, id limit c_max) x;

  elsif p_tema = 'sem_confirmacao' then
    select count(*) filter (where estado not in ('concluida', 'cancelada')) abertas, count(*) n,
           count(*) filter (where estado = 'falhou') falhou, count(*) filter (where estado = 'aguardando_humano') humano
      into r from bot_tarefas where tipo = 'comunicacao' and criado_em >= v_ini;
    v_cont := jsonb_build_object(
      'confirmacoes_nao_entregues', public.fn_arion_medida(r.abertas, r.n, 'bot_tarefas'),
      'falharam', public.fn_arion_medida(r.falhou, r.n, 'bot_tarefas'),
      'aguardando_humano', public.fn_arion_medida(r.humano, r.n, 'bot_tarefas'));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.criada_em desc, x.tarefa_id), '[]'::jsonb) into v_itens from (
      select id tarefa_id, estado, tentativas, prazo, criado_em criada_em, gravidade
        from bot_tarefas where tipo = 'comunicacao' and criado_em >= v_ini and estado not in ('concluida', 'cancelada')
       order by criado_em desc, id limit c_max) x;
    v_nota := 'Operação gravada e mensagem ao passageiro que não saiu (tarefa de comunicação aberta).';

  else  -- operacoes_pendentes (estado de agora; propostas que falharam nas últimas 24 h)
    select count(*) filter (where motor = 'arion' and estado = 'em_execucao' and atualizado_em < now() - interval '10 minutes') a_par,
           count(*) filter (where motor = 'arion' and estado = 'interrompida' and criado_em >= v_ini) a_int,
           count(*) filter (where motor = 'assistente' and estado = 'em_execucao' and atualizado_em < now() - interval '10 minutes') s_par,
           count(*) filter (where motor = 'assistente' and estado = 'interrompida' and criado_em >= v_ini) s_int,
           count(*) filter (where motor = 'arion' and criado_em >= v_ini) a_n,
           count(*) filter (where motor = 'assistente' and criado_em >= v_ini) s_n
      into r from bot_operacoes;
    select count(*) filter (where estado = 'aguardando_humano') humano, count(*) filter (where estado = 'falhou') falhou
      into r2 from bot_tarefas;
    select count(*) n into r3 from assistente_propostas where motor = 'assistente' and estado = 'falhou' and criada_em >= now() - interval '24 hours';
    v_cont := jsonb_build_object(
      'arion', jsonb_build_object(
        'em_execucao_parada_mais_de_10_min', public.fn_arion_medida(r.a_par, greatest(r.a_n, r.a_par), 'bot_operacoes'),
        'interrompidas_na_janela', public.fn_arion_medida(r.a_int, r.a_n, 'bot_operacoes')),
      'assistente', jsonb_build_object(
        'em_execucao_parada_mais_de_10_min', public.fn_arion_medida(r.s_par, greatest(r.s_n, r.s_par), 'bot_operacoes'),
        'interrompidas_na_janela', public.fn_arion_medida(r.s_int, r.s_n, 'bot_operacoes'),
        'propostas_que_falharam_em_24h', public.fn_arion_medida(r3.n, r3.n, 'assistente_propostas')),
      'tarefas_aguardando_humano', public.fn_arion_medida(r2.humano, r2.humano, 'bot_tarefas'),
      'tarefas_que_falharam', public.fn_arion_medida(r2.falhou, r2.falhou, 'bot_tarefas'));
    select coalesce(jsonb_agg(to_jsonb(x) order by x.desde desc, x.id), '[]'::jsonb) into v_itens from (
      select * from (
        select 'operacao'::text tipo, o.motor, o.estado, o.atualizado_em desde, o.id::text id,
               case o.estado when 'em_execucao' then 'conferir_reserva_e_reconciliar' else 'conferir_reserva_e_refazer_ou_avisar' end proximo_passo
          from bot_operacoes o
         where (o.estado = 'em_execucao' and o.atualizado_em < now() - interval '10 minutes')
            or (o.estado = 'interrompida' and o.criado_em >= v_ini)
        union all
        select 'tarefa', 'arion', t.estado, t.atualizado_em, t.id::text,
               case t.estado when 'aguardando_humano' then 'equipe_decide' else 'tentar_de_novo_ou_escalar' end
          from bot_tarefas t where t.estado in ('aguardando_humano', 'falhou')
        union all
        select 'proposta', 'assistente', p.estado, p.criada_em, p.id::text, 'rever_proposta_e_pedir_de_novo'
          from assistente_propostas p where p.motor = 'assistente' and p.estado = 'falhou' and p.criada_em >= now() - interval '24 hours') u
       order by desde desc, id limit c_max) x;
    v_nota := 'proximo_passo é um código fechado: a conversa decide o texto, nada é executado sozinho.';
  end if;

  return jsonb_build_object('success', true, 'tema', p_tema, 'dias', p_dias, 'desde', v_ini, 'ate', now(),
                            'contagens', v_cont, 'itens', v_itens, 'limite_itens', c_max)
         || case when v_nota is null then '{}'::jsonb else jsonb_build_object('nota', v_nota) end;
end;
$$;
revoke all on function public.rpc_arion_analise(text, int, uuid) from public, anon, authenticated;
grant execute on function public.rpc_arion_analise(text, int, uuid) to service_role;
