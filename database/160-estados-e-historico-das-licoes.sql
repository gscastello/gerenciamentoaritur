-- 160-estados-e-historico-das-licoes.sql — Arion 2.0, fase 4 (P2, classe A)
--
-- Aditivo: o bot continua lendo SÓ status='ativa'. Estados explícitos, origem, teste/risco e histórico
-- (com reversão) das lições. Idempotente.
--   * bot_transicoes: entidade aceita 'licao' e 'correcao'; colunas por e dados. Continua imutável.
--   * bot_learnings: origem, status 'desatualizada', teste/testado_em/risco.
--   * gatilho: toda mudança de status/texto (e a criação) grava em bot_transicoes; reforço não.
--   * rpc_licao_reverter: só admin; restaura texto e status de antes da transição escolhida.
--   * rpc_ensinar_ao_bot: grava origem 'dono' (admin) ou 'equipe'.

alter table public.bot_transicoes drop constraint if exists bot_transicoes_entidade_check;
alter table public.bot_transicoes add constraint bot_transicoes_entidade_check
  check (entidade in ('pedido', 'operacao', 'licao', 'correcao'));
alter table public.bot_transicoes add column if not exists por uuid;
alter table public.bot_transicoes add column if not exists dados jsonb;

alter table public.bot_learnings add column if not exists origem text not null default 'aprendizado_ia';
alter table public.bot_learnings add column if not exists teste jsonb;
alter table public.bot_learnings add column if not exists testado_em timestamptz;
alter table public.bot_learnings add column if not exists risco text;
alter table public.bot_learnings drop constraint if exists bot_learnings_origem_check;
alter table public.bot_learnings add constraint bot_learnings_origem_check
  check (origem in ('aprendizado_ia', 'equipe', 'dono'));
alter table public.bot_learnings drop constraint if exists bot_learnings_risco_check;
alter table public.bot_learnings add constraint bot_learnings_risco_check
  check (risco is null or risco in ('baixo', 'critico'));
alter table public.bot_learnings drop constraint if exists bot_learnings_status_check;
alter table public.bot_learnings add constraint bot_learnings_status_check
  check (status in ('ativa', 'proposta', 'recusada', 'arquivada', 'desatualizada'));

-- gatilho de histórico (função de gatilho: ninguém executa por fora)
create or replace function public.fn_licao_registra_transicao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  insert into bot_transicoes (entidade, entidade_id, de, para, motivo, por, dados)
  values ('licao', new.id,
          case when tg_op = 'UPDATE' then old.status end,
          new.status,
          nullif(current_setting('app.licao_motivo', true), ''),
          auth.uid(),
          jsonb_build_object('content_antes', case when tg_op = 'UPDATE' then old.content end,
                             'content_depois', new.content));
  return null;
end;
$$;
revoke all on function public.fn_licao_registra_transicao() from public, anon, authenticated;

drop trigger if exists trg_licao_transicao_ins on public.bot_learnings;
create trigger trg_licao_transicao_ins after insert on public.bot_learnings
  for each row execute function public.fn_licao_registra_transicao();
drop trigger if exists trg_licao_transicao_upd on public.bot_learnings;
create trigger trg_licao_transicao_upd after update of status, content on public.bot_learnings
  for each row when (old.status is distinct from new.status or old.content is distinct from new.content)
  execute function public.fn_licao_registra_transicao();

create or replace function public.rpc_licao_reverter(p_licao uuid, p_transicao bigint)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  t public.bot_transicoes;
begin
  if auth.uid() is null or not fn_has_role(array['admin']::user_role[]) then
    raise exception 'Só o dono reverte uma lição.' using errcode = '42501';
  end if;
  select * into t from bot_transicoes where id = p_transicao and entidade = 'licao' and entidade_id = p_licao;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Transição não encontrada para essa lição.');
  end if;
  if t.de is null or t.dados ->> 'content_antes' is null then
    return jsonb_build_object('success', false, 'message', 'Essa transição é a criação: não há estado anterior.');
  end if;
  perform set_config('app.licao_motivo', 'reversao', true);
  update bot_learnings set content = t.dados ->> 'content_antes', status = t.de where id = p_licao;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Lição não encontrada.');
  end if;
  return jsonb_build_object('success', true, 'status', t.de);
end;
$$;
revoke all on function public.rpc_licao_reverter(uuid, bigint) from public, anon;
grant execute on function public.rpc_licao_reverter(uuid, bigint) to authenticated, service_role;

-- origem da lição (corpo vivo de 94/assistente_ensina_o_bot; só a coluna origem muda)
create or replace function public.rpc_ensinar_ao_bot(p_tipo text, p_titulo text, p_conteudo text, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_actor uuid := coalesce(auth.uid(), case when auth.role() = 'service_role' then p_actor end);
  v_papel text := fn_papel_de(v_actor);
  v_titulo text := btrim(coalesce(p_titulo, ''));
  v_conteudo text := btrim(coalesce(p_conteudo, ''));
  v_status text;
  v_id uuid;
begin
  if v_papel is null or v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'message', 'Só admin ou atendente ensina o bot.');
  end if;
  if p_tipo not in ('linguagem_cliente', 'estilo_atendente', 'fluxo_agendamento', 'situacao', 'operacao', 'fato', 'negocio') then
    return jsonb_build_object('success', false, 'message', 'Tipo de lição inválido.');
  end if;
  if length(v_titulo) < 3 or length(v_titulo) > 120 or length(v_conteudo) < 10 or length(v_conteudo) > 800 then
    return jsonb_build_object('success', false, 'message', 'Lição curta ou longa demais (título 3–120, texto 10–800 letras).');
  end if;
  if (v_titulo || ' ' || v_conteudo) ~* '(r\$|\mreais\M)' then
    return jsonb_build_object('success', false, 'message', 'Preço não vai em lição: o bot usa a tabela (Sistema → Bairros / Trechos / Locais).');
  end if;
  if regexp_replace(v_titulo || ' ' || v_conteudo, '\D', '', 'g') ~ '\d{8,}' then
    return jsonb_build_object('success', false, 'message', 'Lição não guarda telefone nem documento.');
  end if;

  v_status := case
    when v_papel = 'admin' then 'ativa'
    when p_tipo in ('fato', 'negocio') then 'proposta'
    when p_tipo = 'situacao' and v_conteudo ~ '\d' then 'proposta'
    else 'ativa'
  end;

  select id into v_id from bot_learnings
  where fn_normalizar_local(title) = fn_normalizar_local(v_titulo) and status in ('ativa', 'proposta')
  order by (status = 'ativa') desc, last_seen_at desc
  limit 1;

  if v_id is not null then
    update bot_learnings set
      kind = p_tipo, content = v_conteudo,
      status = case when v_papel = 'admin' then 'ativa' else status end,
      needs_review = (v_papel <> 'admin'),
      reviewed_at = case when v_papel = 'admin' then now() else reviewed_at end,
      reviewed_by = case when v_papel = 'admin' then v_actor else reviewed_by end,
      evidence_count = evidence_count + 1, last_seen_at = now(), updated_at = now()
    where id = v_id;
  else
    insert into bot_learnings (kind, title, content, status, needs_review, evidence_count, first_seen_at, last_seen_at, reviewed_at, reviewed_by, origem)
    values (p_tipo, v_titulo, v_conteudo, v_status, v_papel <> 'admin', 1, now(), now(),
            case when v_papel = 'admin' then now() end, case when v_papel = 'admin' then v_actor end,
            case when v_papel = 'admin' then 'dono' else 'equipe' end)
    returning id into v_id;
  end if;

  return jsonb_build_object('success', true, 'id', v_id,
    'status', (select status from bot_learnings where id = v_id),
    'message', case when (select status from bot_learnings where id = v_id) = 'ativa'
                    then 'O bot já usa essa lição.' else 'Lição guardada; vale depois que o dono aprovar.' end);
end
$$;
