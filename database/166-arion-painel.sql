-- 166-arion-painel.sql — Arion 2.0, fase 6: visão geral do Arion no Sistema (só leitura, só admin)
--
-- Aditivo: nenhuma tabela nova de dados, nenhum comportamento do bot muda.
--   * rpc_arion_painel(p_dias): pedidos, operações, mensagens (estado e latência p50/p90), última recebida e
--     concluída e transferências para humano, tudo na janela. Sem texto de cliente: só contagens e datas.
--   * índice em whatsapp_messages(created_at): os filtros por janela não tinham índice (a tabela cresce ~500/dia).
-- Papel como em rpc_custo_da_ia (144): sem admin devolve success false. coalesce: fn_has_role dá NULL para quem não está em users.
-- Idempotente.

create index if not exists idx_whatsapp_messages_created_at on public.whatsapp_messages (created_at desc);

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
        from (select estado, count(*) n from bot_operacoes where criado_em >= v_ini group by estado) s), '{}'::jsonb),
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
