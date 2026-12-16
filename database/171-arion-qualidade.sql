-- 171-arion-qualidade.sql — Arion 2.0, fase 8: qualidade do atendimento SEM chamar IA (só leitura, só admin)
--
-- rpc_arion_qualidade(p_dias): por dia (fuso de São Luís) e total da janela, só com o que o banco já guarda:
--   revisor (revisoes_reservas.resultado), correções registradas (bot_correcoes), reservas criadas por operação do bot
--   (bot_operacoes) canceladas em até 24 h, divergência de verificação, custo por reserva criada
--   (ia_custos + revisoes_reservas.custo + assistente_uso) e tempo até a primeira saída em whatsapp_messages.
-- Sem sinal confiável (não medido): reserva mexida depois do "Agendado ☑️"; whatsapp_messages não diz se a saída é do
-- bot ou da equipe, então o tempo é "até a primeira saída (bot ou equipe)". Divisão por zero vira null, nunca 0%.
-- Papel como na 167 (coalesce: fn_has_role dá NULL para quem não está em users). Idempotente.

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
     where o.criado_em >= v_ini group by 1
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
