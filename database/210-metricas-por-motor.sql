-- 210-metricas-por-motor.sql — Arion, Fase 5 (#841), passo 5.2: métricas do §8.3 por motor (só leitura, só admin)
--
-- rpc_arion_metricas(p_dias, p_actor): o contrato que assistente.ts (ferramenta `metricas`) e analisePura.ts esperam:
-- {success, dias, desde, ate, arion: {...}, assistente: {...}, nao_medido: [...]}. Todo número é uma Medida
-- {valor, amostra, fonte|motivo}: sem amostra o valor é null ("sem dados", nunca "0"); o que o banco não guarda sai como
-- "não medido" com o motivo (e também na lista `nao_medido`, para o painel e a conversa).
-- Regras (prompt mestre §8.3 e §11): motor Arion (WhatsApp) e motor Assistente (equipe) SEPARADOS e nunca somados, nem no custo;
-- só service_role, ator verificado por fn_ator_efetivo e admin (fn_arion_barrar, 209); janela de 1 a 90 dias (fora disso recusa);
-- sem telefone nem texto de passageiro (só contagens, tempos, tokens e custos). Depende da 209 (ajudantes de medida). Idempotente.
--
-- Fontes de cada motor:
--   Arion: whatsapp_messages (inbound), bot_operacoes motor='arion', audit_logs (transferências e reservas), bot_tarefas,
--          ia_custos + revisoes_reservas.custo (custo e tokens). O que o Arion gasta com IA só está nessas tabelas.
--   Assistente: assistente_conversas (30 dias de retenção), bot_operacoes motor='assistente', assistente_propostas,
--          assistente_uso (tokens e custo), audit_logs ligados a uma operação do Assistente.

create or replace function public.rpc_arion_metricas(p_dias int default 7, p_actor uuid default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  c_max constant int := 20;
  v_erro jsonb := public.fn_arion_barrar(p_actor);
  v_ini timestamptz;
  v_bot uuid;
  m record;      -- mensagens do Arion
  o record;      -- operações por motor
  t record;      -- transferências e tarefas
  c record;      -- custo e tokens do Arion
  l record;      -- latência por chamada
  u record;      -- uso do Assistente
  p record;      -- propostas do Assistente
  rv record;     -- reservas
  v_orig jsonb;
  v_ferr jsonb;
  v_arion jsonb;
  v_assist jsonb;
  v_nao jsonb;
begin
  if v_erro is not null then
    return v_erro;
  end if;
  if p_dias is null or p_dias < 1 or p_dias > 90 then
    return jsonb_build_object('success', false, 'codigo', 'JANELA_INVALIDA', 'message', 'A janela vai de 1 a 90 dias.');
  end if;
  v_ini := now() - make_interval(days => p_dias);
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);

  -- ---------- Arion ----------
  select count(*) n,
         count(*) filter (where processamento = 'concluida' and processado_em is not null) nt,
         (percentile_cont(0.5) within group (order by extract(epoch from processado_em - created_at))
            filter (where processamento = 'concluida' and processado_em is not null)) p50,
         (percentile_cont(0.9) within group (order by extract(epoch from processado_em - created_at))
            filter (where processamento = 'concluida' and processado_em is not null)) p90
    into m from whatsapp_messages where direction = 'inbound' and created_at >= v_ini;
  select count(*) n,
         count(*) filter (where estado = 'concluida') conc,
         count(*) filter (where estado = 'parcialmente_concluida') parc,
         count(*) filter (where estado = 'falhou') fal,
         count(*) filter (where estado = 'interrompida') inter,
         count(*) filter (where estado in ('concluida', 'falhou', 'parcialmente_concluida', 'interrompida')) enc
    into o from bot_operacoes where motor = 'arion' and criado_em >= v_ini;
  select (select count(*) from audit_logs where entity_table = 'whatsapp_conversations' and performed_at >= v_ini
             and after_data ->> 'attendance_mode' = 'humano') transf,
         (select count(*) from bot_tarefas where tipo = 'reconciliar_operacao' and criado_em >= v_ini) rec_n,
         (select count(*) from bot_tarefas where tipo = 'reconciliar_operacao' and criado_em >= v_ini and estado = 'concluida') rec_ok
    into t;
  select count(*) n, coalesce(sum(custo_usd), 0) custo,
         count(*) filter (where tokens_entrada is not null) n_tok,
         coalesce(sum(tokens_entrada), 0) t_ent, coalesce(sum(tokens_saida), 0) t_sai,
         coalesce(sum(tokens_cache_leitura), 0) t_cl, coalesce(sum(tokens_cache_escrita), 0) t_ce,
         count(distinct operacao_id) n_ops,
         coalesce(sum(custo_usd) filter (where operacao_id is not null), 0) custo_ops,
         count(*) filter (where ferramentas is not null) n_ferr
    into c from ia_custos where criado_em >= v_ini;
  select count(*) n, coalesce(sum(custo), 0) custo into rv from revisoes_reservas where revisado_em >= v_ini;
  select count(*) n, (percentile_cont(0.5) within group (order by latencia_ms)) p50, (percentile_cont(0.9) within group (order by latencia_ms)) p90
    into l from ia_custos where criado_em >= v_ini and latencia_ms is not null;
  select coalesce(jsonb_object_agg(origem, public.fn_arion_medida(custo, n, 'ia_custos')), '{}'::jsonb) into v_orig from (
    select origem, sum(custo_usd) custo, count(*) n from ia_custos where criado_em >= v_ini group by origem) x;
  select coalesce(jsonb_agg(jsonb_build_object('ferramenta', f, 'chamadas', n) order by n desc, f), '[]'::jsonb) into v_ferr from (
    select f, count(*) n from ia_custos, unnest(ferramentas) f where criado_em >= v_ini group by f order by 2 desc, 1 limit c_max) x;

  v_arion := jsonb_build_object(
    'motor', 'arion',
    'mensagens_recebidas', public.fn_arion_medida(m.n, m.n, 'whatsapp_messages'),
    'operacoes', jsonb_build_object(
      'iniciadas', public.fn_arion_medida(o.n, o.n, 'bot_operacoes'),
      'concluidas', public.fn_arion_medida(o.conc, o.n, 'bot_operacoes'),
      'parcialmente_concluidas', public.fn_arion_medida(o.parc, o.n, 'bot_operacoes'),
      'falhas', public.fn_arion_medida(o.fal, o.n, 'bot_operacoes'),
      'interrompidas', public.fn_arion_medida(o.inter, o.n, 'bot_operacoes')),
    'taxa_de_sucesso_pct', public.fn_arion_medida(round(100.0 * o.conc / nullif(o.enc, 0), 1), o.enc, 'bot_operacoes (concluídas ÷ encerradas)'),
    'transferencias_para_humano', public.fn_arion_medida(t.transf, t.transf, 'audit_logs'),
    'tempo_de_processamento_s', jsonb_build_object(
      'p50', public.fn_arion_medida(round(m.p50::numeric, 1), m.nt, 'whatsapp_messages'),
      'p90', public.fn_arion_medida(round(m.p90::numeric, 1), m.nt, 'whatsapp_messages')),
    'latencia_por_ferramenta', public.fn_arion_nao_medido('o banco guarda a latência por chamada de IA, não por ferramenta'),
    'latencia_por_chamada_ms', jsonb_build_object(
      'p50', public.fn_arion_medida(round(l.p50::numeric, 0), l.n, 'ia_custos'),
      'p90', public.fn_arion_medida(round(l.p90::numeric, 0), l.n, 'ia_custos')),
    'tokens', jsonb_build_object(
      'entrada', public.fn_arion_medida(c.t_ent, c.n_tok, 'ia_custos'),
      'saida', public.fn_arion_medida(c.t_sai, c.n_tok, 'ia_custos'),
      'cache_leitura', public.fn_arion_medida(c.t_cl, c.n_tok, 'ia_custos'),
      'cache_escrita', public.fn_arion_medida(c.t_ce, c.n_tok, 'ia_custos')),
    'custo_usd', public.fn_arion_medida(round(c.custo + rv.custo, 4), c.n + rv.n, 'ia_custos + revisoes_reservas'),
    'custo_por_origem_usd', v_orig || jsonb_build_object('revisor_das_reservas', public.fn_arion_medida(round(rv.custo, 4), rv.n, 'revisoes_reservas')),
    'custo_por_operacao_usd', public.fn_arion_medida(round(c.custo_ops / nullif(c.n_ops, 0), 4), c.n_ops, 'ia_custos (operacao_id preenchido)'),
    'uso_de_ferramentas', public.fn_arion_medida(jsonb_array_length(v_ferr), c.n_ferr, 'ia_custos.ferramentas'),
    'uso_de_ferramentas_itens', v_ferr,
    'recuperacao_de_falhas_pct', public.fn_arion_medida(round(100.0 * t.rec_ok / nullif(t.rec_n, 0), 1), t.rec_n, 'bot_tarefas (reconciliar_operacao)'));
  -- reservas pelo Arion: criadas, alteradas e canceladas (auditoria; a operação do Assistente separa o outro motor)
  select count(*) filter (where l2.action = 'create') criadas,
         count(*) filter (where l2.action in ('update', 'status_change') and not coalesce(l2.after_data ->> 'status' = 'cancelada' and l2.action = 'status_change', false)) alteradas,
         count(*) filter (where l2.action = 'status_change' and l2.after_data ->> 'status' = 'cancelada') canceladas
    into rv
    from audit_logs l2 left join bot_operacoes ob on ob.id = l2.operacao_id
   where l2.entity_table = 'reservations' and l2.performed_at >= v_ini
     and (ob.motor = 'arion' or (ob.id is null and v_bot is not null and l2.performed_by = v_bot));
  v_arion := v_arion || jsonb_build_object('reservas', jsonb_build_object(
      'criadas', public.fn_arion_medida(rv.criadas, rv.criadas, 'audit_logs'),
      'alteradas', public.fn_arion_medida(rv.alteradas, rv.alteradas, 'audit_logs'),
      'canceladas', public.fn_arion_medida(rv.canceladas, rv.canceladas, 'audit_logs')));

  -- ---------- Assistente ----------
  select count(*) n into m from assistente_conversas where papel = 'usuario' and criado_em >= v_ini;
  select count(*) n, count(*) filter (where estado = 'concluida') conc, count(*) filter (where estado = 'parcialmente_concluida') parc,
         count(*) filter (where estado = 'falhou') fal, count(*) filter (where estado = 'interrompida') inter
    into o from bot_operacoes where motor = 'assistente' and criado_em >= v_ini;
  select count(*) n, count(*) filter (where estado = 'concluida') conc, count(*) filter (where estado = 'falhou') fal,
         count(*) filter (where estado = 'recusada') rec, count(*) filter (where estado = 'expirada') exp,
         count(*) filter (where estado = 'aguardando') ag
    into p from assistente_propostas where motor = 'assistente' and criada_em >= v_ini;
  select count(*) n, coalesce(sum(custo_usd), 0) custo, coalesce(sum(entrada), 0) t_ent, coalesce(sum(saida), 0) t_sai,
         coalesce(sum(cache_leitura), 0) t_cl, coalesce(sum(cache_escrita), 0) t_ce,
         count(distinct correlation_id) n_cor,
         coalesce(sum(custo_usd) filter (where correlation_id is not null), 0) custo_cor
    into u from assistente_uso where created_at >= v_ini;
  select count(*) filter (where l2.action = 'create') criadas,
         count(*) filter (where l2.action in ('update', 'status_change') and not coalesce(l2.after_data ->> 'status' = 'cancelada' and l2.action = 'status_change', false)) alteradas,
         count(*) filter (where l2.action = 'status_change' and l2.after_data ->> 'status' = 'cancelada') canceladas
    into rv
    from audit_logs l2 join bot_operacoes ob on ob.id = l2.operacao_id
   where l2.entity_table = 'reservations' and l2.performed_at >= v_ini and ob.motor = 'assistente';

  v_assist := jsonb_build_object(
    'motor', 'assistente',
    'mensagens_recebidas', public.fn_arion_medida(m.n, m.n, 'assistente_conversas (guardadas por 30 dias)'),
    'operacoes', jsonb_build_object(
      'iniciadas', public.fn_arion_medida(o.n, o.n, 'bot_operacoes'),
      'concluidas', public.fn_arion_medida(o.conc, o.n, 'bot_operacoes'),
      'parcialmente_concluidas', public.fn_arion_medida(o.parc, o.n, 'bot_operacoes'),
      'falhas', public.fn_arion_medida(o.fal, o.n, 'bot_operacoes'),
      'interrompidas', public.fn_arion_medida(o.inter, o.n, 'bot_operacoes')),
    'propostas', jsonb_build_object(
      'criadas', public.fn_arion_medida(p.n, p.n, 'assistente_propostas'),
      'concluidas', public.fn_arion_medida(p.conc, p.n, 'assistente_propostas'),
      'falhas', public.fn_arion_medida(p.fal, p.n, 'assistente_propostas'),
      'recusadas', public.fn_arion_medida(p.rec, p.n, 'assistente_propostas'),
      'expiradas', public.fn_arion_medida(p.exp, p.n, 'assistente_propostas'),
      'aguardando', public.fn_arion_medida(p.ag, p.n, 'assistente_propostas')),
    'taxa_de_sucesso_pct', public.fn_arion_medida(round(100.0 * o.conc / nullif(o.conc + o.fal, 0), 1), o.conc + o.fal, 'bot_operacoes (concluídas ÷ concluídas + falhas)'),
    'transferencias_para_humano', public.fn_arion_nao_medido('o Assistente não transfere para humano: quem o usa já é da equipe'),
    'tempo_de_processamento_s', public.fn_arion_nao_medido('o banco não guarda o tempo de resposta do Assistente'),
    'latencia_por_ferramenta', public.fn_arion_nao_medido('o banco não guarda a latência do Assistente'),
    'tokens', jsonb_build_object(
      'entrada', public.fn_arion_medida(u.t_ent, u.n, 'assistente_uso'),
      'saida', public.fn_arion_medida(u.t_sai, u.n, 'assistente_uso'),
      'cache_leitura', public.fn_arion_medida(u.t_cl, u.n, 'assistente_uso'),
      'cache_escrita', public.fn_arion_medida(u.t_ce, u.n, 'assistente_uso')),
    'custo_usd', public.fn_arion_medida(round(u.custo, 4), u.n, 'assistente_uso'),
    'custo_por_operacao_usd', public.fn_arion_medida(round(u.custo_cor / nullif(u.n_cor, 0), 4), u.n_cor, 'assistente_uso (correlation_id preenchido)'),
    'uso_de_ferramentas', public.fn_arion_nao_medido('o banco não guarda quais ferramentas o Assistente usou'),
    'recuperacao_de_falhas_pct', public.fn_arion_nao_medido('o Assistente não tem rotina de recuperação de falhas'),
    'reservas', jsonb_build_object(
      'criadas', public.fn_arion_medida(rv.criadas, rv.criadas, 'audit_logs'),
      'alteradas', public.fn_arion_medida(rv.alteradas, rv.alteradas, 'audit_logs'),
      'canceladas', public.fn_arion_medida(rv.canceladas, rv.canceladas, 'audit_logs')));

  v_nao := jsonb_build_array(
    jsonb_build_object('motor', 'arion', 'metrica', 'latencia_por_ferramenta', 'motivo', v_arion #>> '{latencia_por_ferramenta,motivo}'),
    jsonb_build_object('motor', 'assistente', 'metrica', 'transferencias_para_humano', 'motivo', v_assist #>> '{transferencias_para_humano,motivo}'),
    jsonb_build_object('motor', 'assistente', 'metrica', 'tempo_de_processamento_s', 'motivo', v_assist #>> '{tempo_de_processamento_s,motivo}'),
    jsonb_build_object('motor', 'assistente', 'metrica', 'latencia_por_ferramenta', 'motivo', v_assist #>> '{latencia_por_ferramenta,motivo}'),
    jsonb_build_object('motor', 'assistente', 'metrica', 'uso_de_ferramentas', 'motivo', v_assist #>> '{uso_de_ferramentas,motivo}'),
    jsonb_build_object('motor', 'assistente', 'metrica', 'recuperacao_de_falhas_pct', 'motivo', v_assist #>> '{recuperacao_de_falhas_pct,motivo}'));

  return jsonb_build_object('success', true, 'dias', p_dias, 'desde', v_ini, 'ate', now(),
    'arion', v_arion, 'assistente', v_assist, 'nao_medido', v_nao,
    'nota', 'Arion e Assistente são medidos separados e nunca somados; o custo de um não entra no do outro.');
end;
$$;
revoke all on function public.rpc_arion_metricas(int, uuid) from public, anon, authenticated;
grant execute on function public.rpc_arion_metricas(int, uuid) to service_role;
