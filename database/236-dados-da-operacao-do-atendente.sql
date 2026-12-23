-- 236-dados-da-operacao-do-atendente.sql — Arion (#841): guardar os dados do pedido na operação do atendente para poder RETOMAR.
-- NÃO aplicada em produção. Idempotente. Requer 159, 193 (motor), 213 (padrão do cron).
--
-- Decisão do dono (23/12): bot_operacoes passa a guardar, na criação feita pelo atendente (Arion), nome, telefone normalizado,
-- endereços e demais campos do pedido, para o Assistente abrir uma proposta nova ("Confirmar" na tela) de uma operação que falhou.
--   * bot_operacoes.dados (jsonb, nulo nas linhas antigas) e dados_apagados_em. Só chaves da lista abaixo entram (o resto cai).
--   * O valor guardado é o que o SERVIDOR calculou na hora (informativo); a retomada recalcula pela tabela e nunca o usa.
--   * rpc_operacao_registrar: mesma assinatura (201 manda não mudar), ganha só d -> 'dados'. Só service_role executa.
--   * rpc_operacao_dados_para_retomada(user, operação): devolve os dados só se o usuário é admin/atendente ativo e a operação
--     é um 'criar' do atendente que falhou/ficou pela metade/foi interrompida. Só service_role executa (a leitura direta da
--     tabela segue só do admin, RLS da 159; atendente lê pela função).
--   * Retenção: fn_operacoes_apagar_dados_pessoais(p_dias = 90) zera só `dados`; o registro estrutural (chave, ação, estado,
--     pedido esperado, resultado, verificação) fica. pg_cron diário 03:55 (padrão 213). Nada é apagado de bot_operacoes.

alter table public.bot_operacoes add column if not exists dados jsonb;
alter table public.bot_operacoes add column if not exists dados_apagados_em timestamptz;
alter table public.bot_operacoes drop constraint if exists bot_operacoes_dados_objeto;
alter table public.bot_operacoes add constraint bot_operacoes_dados_objeto check (dados is null or jsonb_typeof(dados) = 'object');
-- sem grant novo: anon segue sem acesso à tabela (159); authenticated lê só pela RLS de admin (159)

create or replace function public.fn_operacao_dados_limpos(p_dados jsonb)
returns jsonb
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case when p_dados is null or jsonb_typeof(p_dados) <> 'object' then null
    else (select jsonb_object_agg(e.key, e.value) from jsonb_each(p_dados) e
           where e.key = any (array['v', 'nome', 'telefone', 'tipo', 'data', 'sentido', 'ponto', 'quantidade', 'bairro', 'rua',
                                    'referencia', 'embarque', 'desembarque', 'area_desembarque', 'pagamento', 'valor_unitario_oficial']::text[]))
  end;
$$;
revoke all on function public.fn_operacao_dados_limpos(jsonb) from public, anon, authenticated;

-- mesma assinatura da 159; só acrescenta `dados`
create or replace function public.rpc_operacao_registrar(
  p_chave text, p_conversation_id uuid, p_acao text, p_reservation_id uuid, p_estado text,
  p_dados jsonb default '{}'::jsonb, p_mensagem_id bigint default null)
returns public.bot_operacoes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  d jsonb := coalesce(p_dados, '{}'::jsonb);
  v_dados jsonb := public.fn_operacao_dados_limpos(d -> 'dados');
  v public.bot_operacoes;
begin
  select * into v from bot_operacoes where chave = p_chave for update;
  if found then
    if v.estado = 'concluida' then
      return v;
    end if;
    update bot_operacoes
       set estado = p_estado,
           reservation_id = coalesce(p_reservation_id, reservation_id),
           pedido = coalesce(d -> 'pedido', pedido),
           resultado = coalesce(d -> 'resultado', resultado),
           verificacao = coalesce(d -> 'verificacao', verificacao),
           erro = coalesce(d ->> 'erro', erro),
           dados = case when dados_apagados_em is null then coalesce(v_dados, dados) else dados end
     where id = v.id
     returning * into v;
    return v;
  end if;
  insert into bot_operacoes (chave, conversation_id, pedido_id, acao, reservation_id, estado, pedido, resultado, verificacao, erro, mensagem_id, dados)
  values (p_chave, p_conversation_id, nullif(d ->> 'pedido_id', '')::uuid, p_acao, p_reservation_id, p_estado,
          d -> 'pedido', d -> 'resultado', d -> 'verificacao', d ->> 'erro', p_mensagem_id, v_dados)
  on conflict (chave) do nothing
  returning * into v;
  if v.id is null then
    select * into v from bot_operacoes where chave = p_chave;
  end if;
  return v;
end;
$$;
revoke all on function public.rpc_operacao_registrar(text, uuid, text, uuid, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.rpc_operacao_registrar(text, uuid, text, uuid, text, jsonb, bigint) to service_role;

-- Leitura para retomar. {ok:false, motivo} ou {ok:true, operacao_id, chave, estado, reservation_id, dados|null}
create or replace function public.rpc_operacao_dados_para_retomada(p_user_id uuid, p_operacao_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v public.bot_operacoes;
begin
  if not exists (select 1 from users u where u.id = p_user_id and u.active and u.deleted_at is null and u.role in ('admin', 'atendente')) then
    return jsonb_build_object('ok', false, 'motivo', 'PAPEL');
  end if;
  select * into v from bot_operacoes where id = p_operacao_id;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'NAO_ACHOU'); end if;
  if v.motor <> 'arion' or v.acao <> 'criar' then return jsonb_build_object('ok', false, 'motivo', 'NAO_RETOMAVEL'); end if;
  if v.estado not in ('falhou', 'parcialmente_concluida', 'interrompida') then
    return jsonb_build_object('ok', false, 'motivo', 'ESTADO', 'estado', v.estado);
  end if;
  return jsonb_build_object('ok', true, 'operacao_id', v.id, 'chave', v.chave, 'estado', v.estado, 'reservation_id', v.reservation_id, 'dados', v.dados);
end;
$$;
revoke all on function public.rpc_operacao_dados_para_retomada(uuid, uuid) from public, anon, authenticated;
grant execute on function public.rpc_operacao_dados_para_retomada(uuid, uuid) to service_role;

-- Retenção: só a parte pessoal (dados) some; o registro estrutural fica
create or replace function public.fn_operacoes_apagar_dados_pessoais(p_dias int default 90)
returns integer
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_n integer;
begin
  update bot_operacoes
     set dados = null, dados_apagados_em = now()
   where dados is not null
     and criado_em < now() - make_interval(days => greatest(coalesce(p_dias, 90), 1));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_operacoes_apagar_dados_pessoais(int) from public, anon, authenticated, service_role;

do $$
begin
  perform cron.unschedule('operacoes-dados-retencao') where exists (select 1 from cron.job where jobname = 'operacoes-dados-retencao');
  perform cron.schedule('operacoes-dados-retencao', '55 3 * * *', $job$ select public.fn_operacoes_apagar_dados_pessoais(90) $job$);
end $$;
