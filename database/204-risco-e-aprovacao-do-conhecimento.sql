-- 204-risco-e-aprovacao-do-conhecimento.sql — Arion, Fase 4 (#841; prompt mestre §6.2 a §6.5)
-- Idempotente. NÃO aplicada em produção por este arquivo.
--
--   * fn_conhecimento_categoria / fn_conhecimento_risco: vocabulário único de risco (espelho de
--     supabase/functions/_shared/conhecimentoPuro.ts; o teste de deriva lê este arquivo). O código CONFERE o risco; a IA só
--     escolhe a categoria. A lista só SOBE o risco, nunca libera.
--   * PORTÃO NO BANCO (fn_licao_exige_aprovacao, gatilho da 176): lição de risco crítico só fica 'ativa' com aprovação do
--     dono (reviewed_by, needs_review=false), teste offline aprovado e replay aprovado DO MESMO TEXTO. Vale para os dois
--     caminhos que leem lições ativas (rpc_caderno_do_atendente e settings.bot_licoes_trava): ambos só veem ativas legítimas.
--     INSERT/UPDATE de serviço sem os requisitos rebaixa para 'proposta'; UPDATE de uma pessoa é RECUSADO
--     (LICAO_CRITICA_SEM_TESTE), para a tela nunca mostrar "aprovada" quando o banco manteve 'proposta'. Reversão passa
--     (restaura estado já aprovado). Lições antigas já ativas não são tocadas (o gatilho só age em mudança de status, texto ou tipo).
--   * rpc_ensinar_ao_bot: mesma assinatura (corpo vivo da 160). Grava risco; crítica nasce 'proposta'; ensino diferente de
--     lição revisada ou ativa crítica NÃO sobrescreve: vira proposed_content (sugestão de atualização) e responde 'conflito'.
--   * rpc_licao_previa: o que o ensino vai causar (categoria, risco, parecidas, conflito) antes de confirmar.
--   * rpc_licao_decidir (só admin): aprovar | recusar | arquivar pelo banco.
--   * fn_licao_registrar_replay: grava SÓ teste.replay (nunca ativa); só service_role/dono do banco.
--   * rpc_instruir_sobre_cliente: mesma assinatura (corpo vivo da 95). Instrução crítica só por admin.
--   Nenhuma lição concede permissão: nenhuma função de autorização lê bot_learnings (provado em database/tests/23).

-- ---------------------------------------------------------------------
-- 1. Vocabulário de categoria e risco
-- ---------------------------------------------------------------------
create or replace function public.fn_conhecimento_categoria(p_kind text)
returns text language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case
    when p_kind in ('fato', 'negocio') then 'fato'
    when p_kind in ('operacao', 'situacao') then 'regra_operacional'
    when p_kind in ('linguagem_cliente', 'dito_pelo_cliente') then 'linguagem'
    when p_kind in ('estilo_atendente', 'fluxo_agendamento') then 'preferencia_atendimento'
    else 'regra_operacional'  -- tipo desconhecido: o mais cauteloso
  end;
$$;

create or replace function public.fn_conhecimento_risco(p_categoria text, p_texto text)
returns text language plpgsql immutable set search_path to 'public', 'pg_temp' as $$
declare
  v_termos constant text[] := array[
    'preco', 'tarifa', 'valor', 'custo', 'custa', 'cobr', 'pagament', 'pagar', 'pago', 'pix', 'taxa',
    'desconto', 'gratis', 'gratuit', 'de graca', 'estorn', 'reembols', 'financ', 'caixa', 'fechament',
    'extrato', 'comprovante', 'reais',
    'capacidade', 'vaga', 'lotac', 'lotad', 'assento', 'poltrona', 'overbooking', 'disponib', 'indisponib',
    'horario', 'hora', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado', 'domingo',
    'cancel',
    'permiss', 'permit', 'autoriz', 'liber', 'acesso', 'papel', 'perfil', 'admin', 'senha', 'token'];
  v_re_hora constant text := '(^|[^0-9])([01]?[0-9]|2[0-3])(h([0-5][0-9])?|:[0-5][0-9])($|[^a-z0-9])';
  v_re_dinheiro constant text := 'r\$|(^|[^0-9])[0-9]+,[0-9]{2}($|[^0-9])';
  v_t text := translate(lower(coalesce(p_texto, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc');
begin
  if p_categoria in ('fato', 'regra_operacional') then
    return 'critico';
  end if;
  if v_t ~ ('(^|[^a-z0-9])(' || array_to_string(v_termos, '|') || ')') or v_t ~ v_re_hora or v_t ~ v_re_dinheiro then
    return 'critico';
  end if;
  return 'baixo';
end;
$$;
revoke all on function public.fn_conhecimento_categoria(text) from public, anon, authenticated;
revoke all on function public.fn_conhecimento_risco(text, text) from public, anon, authenticated;
grant execute on function public.fn_conhecimento_categoria(text) to service_role;
grant execute on function public.fn_conhecimento_risco(text, text) to service_role;

-- Ensinar este texto sobre uma lição que já existe seria sobrescrever calado? (revisada, ou ativa e crítica de um dos lados)
create or replace function public.fn_licao_seria_conflito(p_id uuid, p_conteudo text, p_risco text)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select exists (
    select 1 from bot_learnings l
     where l.id = p_id
       and fn_normalizar_local(l.content) <> fn_normalizar_local(p_conteudo)
       and ((l.reviewed_by is not null and not l.needs_review)
            or (l.status = 'ativa'
                and (p_risco = 'critico'
                     or fn_conhecimento_risco(fn_conhecimento_categoria(l.kind), l.title || ' ' || l.content) = 'critico'))));
$$;
revoke all on function public.fn_licao_seria_conflito(uuid, text, text) from public, anon, authenticated;
grant execute on function public.fn_licao_seria_conflito(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 2. Portão de ativação (mesmo nome e gatilho da 176)
-- ---------------------------------------------------------------------
create or replace function public.fn_licao_exige_aprovacao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_reversao boolean := coalesce(current_setting('app.licao_motivo', true), '') = 'reversao';
  v_novo_risco text := fn_conhecimento_risco(fn_conhecimento_categoria(new.kind), new.title || ' ' || new.content);
  v_muda boolean;
  v_faltas text[] := '{}';
begin
  -- risco é conferido pelo código; um 'critico' já gravado só cai se o texto ou o tipo mudou
  if tg_op = 'UPDATE' and new.risco = 'critico' and old.content = new.content and old.kind = new.kind then
    null;
  else
    new.risco := v_novo_risco;
  end if;

  -- o teste de OUTRO texto não vale: texto novo sem teste novo apaga o teste (e o replay) antigo
  if tg_op = 'UPDATE' and not v_reversao and new.content is distinct from old.content and new.teste is not distinct from old.teste then
    new.teste := null;
    new.testado_em := null;
  end if;

  v_muda := tg_op = 'INSERT' or old.status is distinct from new.status
            or old.content is distinct from new.content or old.kind is distinct from new.kind;
  if new.status = 'ativa' and new.risco = 'critico' and v_muda and not v_reversao then
    if new.reviewed_by is null or new.needs_review then v_faltas := array_append(v_faltas, 'aprovação do dono'::text); end if;
    if coalesce(new.teste ->> 'aprovado', '') <> 'true' then v_faltas := array_append(v_faltas, 'teste offline aprovado'::text); end if;
    if coalesce(new.teste -> 'replay' ->> 'veredito', '') <> 'aprovado'
       or coalesce(new.teste -> 'replay' ->> 'hash', '') <> md5(new.content) then
      v_faltas := array_append(v_faltas, 'replay aprovado deste texto'::text);
    end if;
    if cardinality(v_faltas) > 0 then
      if tg_op = 'UPDATE' and auth.uid() is not null then
        raise exception 'LICAO_CRITICA_SEM_TESTE: lição crítica só fica ativa com %', array_to_string(v_faltas, ', ')
          using errcode = 'P0001';
      end if;
      new.status := 'proposta';
      new.needs_review := true;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_licao_exige_aprovacao() from public, anon, authenticated;

drop trigger if exists trg_licao_exige_aprovacao on public.bot_learnings;
create trigger trg_licao_exige_aprovacao before insert or update on public.bot_learnings
  for each row execute function public.fn_licao_exige_aprovacao();

-- ---------------------------------------------------------------------
-- 3. Replay: grava SÓ o veredito, preso ao texto (md5). Nunca ativa a lição.
-- ---------------------------------------------------------------------
create or replace function public.fn_licao_registrar_replay(p_licao uuid, p_replay jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_c text;
begin
  if p_replay is null or jsonb_typeof(p_replay) <> 'object' then
    return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Replay inválido.');
  end if;
  foreach v_c in array array['veredito', 'base_sha', 'rodada', 'casos', 'erros_base', 'erros_nova', 'rep', 'em'] loop
    if not (p_replay ? v_c) or p_replay -> v_c = 'null'::jsonb then
      return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Falta o campo ' || v_c || '.');
    end if;
  end loop;
  if p_replay ->> 'veredito' not in ('aprovado', 'erro_novo', 'sem_efeito_no_simulador', 'incompleto')
     or jsonb_typeof(p_replay -> 'casos') <> 'number' or jsonb_typeof(p_replay -> 'erros_base') <> 'number'
     or jsonb_typeof(p_replay -> 'erros_nova') <> 'number' or jsonb_typeof(p_replay -> 'rep') <> 'number'
     or (p_replay ->> 'casos')::numeric < 0 or (p_replay ->> 'erros_base')::numeric < 0 or (p_replay ->> 'erros_nova')::numeric < 0
     or (p_replay ->> 'rep')::numeric not between 1 and 5 then
    return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Replay com valor inválido.');
  end if;
  if p_replay ->> 'veredito' = 'aprovado'
     and ((p_replay ->> 'casos')::numeric = 0 or (p_replay ->> 'erros_nova')::numeric > (p_replay ->> 'erros_base')::numeric) then
    return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Aprovado exige casos e nenhum erro novo.');
  end if;
  update bot_learnings
     set teste = coalesce(teste, '{}'::jsonb)
                 || jsonb_build_object('replay', (p_replay - 'hash') || jsonb_build_object('hash', md5(content)))
   where id = p_licao;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'LICAO_NAO_ENCONTRADA', 'message', 'Lição não encontrada.');
  end if;
  return jsonb_build_object('success', true, 'veredito', p_replay ->> 'veredito');
end;
$$;
revoke all on function public.fn_licao_registrar_replay(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_licao_registrar_replay(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 4. Prévia do ensino (categoria, risco, parecidas, conflito) — só leitura
-- ---------------------------------------------------------------------
create or replace function public.rpc_licao_previa(p_actor uuid, p_tipo text, p_titulo text, p_conteudo text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'extensions', 'pg_temp' as $$
declare
  v_actor uuid := fn_ator_efetivo(p_actor);
  v_papel text := fn_papel_de(v_actor);
  v_titulo text := btrim(coalesce(p_titulo, ''));
  v_conteudo text := btrim(coalesce(p_conteudo, ''));
  v_cat text;
  v_risco text;
  v_igual public.bot_learnings;
begin
  if v_papel is null or v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'message', 'Só admin ou atendente ensina o bot.');
  end if;
  if p_tipo not in ('linguagem_cliente', 'estilo_atendente', 'fluxo_agendamento', 'situacao', 'operacao', 'fato', 'negocio') then
    return jsonb_build_object('success', false, 'message', 'Tipo de lição inválido.');
  end if;
  v_cat := fn_conhecimento_categoria(p_tipo);
  v_risco := fn_conhecimento_risco(v_cat, v_titulo || ' ' || v_conteudo);
  select * into v_igual from bot_learnings
   where fn_normalizar_local(title) = fn_normalizar_local(v_titulo) and status in ('ativa', 'proposta')
   order by (status = 'ativa') desc, last_seen_at desc limit 1;
  return jsonb_build_object('success', true, 'categoria', v_cat, 'risco', v_risco,
    'exige_aprovacao', v_risco = 'critico',
    'mesmo_titulo', case when v_igual.id is null then null
                         else jsonb_build_object('id', v_igual.id, 'status', v_igual.status,
                                                 'conflito', fn_licao_seria_conflito(v_igual.id, v_conteudo, v_risco)) end,
    'conflitos', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'status', l.status))
                             from (select id, title, status from bot_learnings
                                    where status in ('ativa', 'proposta') and kind = p_tipo
                                      and (v_igual.id is null or id <> v_igual.id)
                                      and extensions.similarity(content, v_conteudo) >= 0.5
                                    order by extensions.similarity(content, v_conteudo) desc limit 5) l), '[]'::jsonb));
end;
$$;
revoke all on function public.rpc_licao_previa(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.rpc_licao_previa(uuid, text, text, text) to service_role;

-- ---------------------------------------------------------------------
-- 5. Ensinar (corpo vivo da 160 + risco, portão e conflito sem sobrescrever)
-- ---------------------------------------------------------------------
create or replace function public.rpc_ensinar_ao_bot(p_tipo text, p_titulo text, p_conteudo text, p_actor uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'extensions', 'pg_temp' as $$
declare
  v_actor uuid := coalesce(auth.uid(), case when auth.role() = 'service_role' then p_actor end);
  v_papel text := fn_papel_de(v_actor);
  v_titulo text := btrim(coalesce(p_titulo, ''));
  v_conteudo text := btrim(coalesce(p_conteudo, ''));
  v_risco text;
  v_status text;
  v_id uuid;
  v_conflito boolean := false;
  v_parecidas jsonb;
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

  v_risco := fn_conhecimento_risco(fn_conhecimento_categoria(p_tipo), v_titulo || ' ' || v_conteudo);
  -- crítica nunca nasce ativa: vale depois da aprovação do dono, do teste e do replay (portão da 204)
  v_status := case when v_risco = 'critico' then 'proposta' else 'ativa' end;

  select id into v_id from bot_learnings
  where fn_normalizar_local(title) = fn_normalizar_local(v_titulo) and status in ('ativa', 'proposta')
  order by (status = 'ativa') desc, last_seen_at desc
  limit 1;

  if v_id is not null then
    v_conflito := fn_licao_seria_conflito(v_id, v_conteudo, v_risco);
    if v_conflito then
      -- não sobrescreve calado: deixa a sugestão para o dono aceitar ou manter
      update bot_learnings set proposed_content = v_conteudo, proposed_at = now(),
        evidence_count = evidence_count + 1, last_seen_at = now(), updated_at = now()
      where id = v_id;
    elsif (select fn_normalizar_local(content) from bot_learnings where id = v_id) = fn_normalizar_local(v_conteudo) then
      -- mesmo texto: só reforça (nunca rebaixa uma lição ativa); admin ainda promove proposta de risco baixo, como antes
      update bot_learnings set
        status = case when v_papel = 'admin' and v_risco = 'baixo' then 'ativa' else status end,
        needs_review = case when v_papel = 'admin' and v_risco = 'baixo' then false else needs_review end,
        reviewed_at = case when v_papel = 'admin' and v_risco = 'baixo' then now() else reviewed_at end,
        reviewed_by = case when v_papel = 'admin' and v_risco = 'baixo' then v_actor else reviewed_by end,
        evidence_count = evidence_count + 1, last_seen_at = now(), updated_at = now()
      where id = v_id;
    else
      update bot_learnings set
        kind = p_tipo, content = v_conteudo,
        status = case when v_risco = 'critico' then 'proposta' when v_papel = 'admin' then 'ativa' else status end,
        needs_review = (v_papel <> 'admin' or v_risco = 'critico'),
        reviewed_at = case when v_papel = 'admin' and v_risco <> 'critico' then now() else reviewed_at end,
        reviewed_by = case when v_papel = 'admin' and v_risco <> 'critico' then v_actor else reviewed_by end,
        evidence_count = evidence_count + 1, last_seen_at = now(), updated_at = now()
      where id = v_id;
    end if;
  else
    insert into bot_learnings (kind, title, content, status, needs_review, evidence_count, first_seen_at, last_seen_at, reviewed_at, reviewed_by, origem)
    values (p_tipo, v_titulo, v_conteudo, v_status, v_papel <> 'admin' or v_risco = 'critico', 1, now(), now(),
            case when v_papel = 'admin' and v_risco <> 'critico' then now() end,
            case when v_papel = 'admin' and v_risco <> 'critico' then v_actor end,
            case when v_papel = 'admin' then 'dono' else 'equipe' end)
    returning id into v_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title)), '[]'::jsonb) into v_parecidas
    from (select id, title from bot_learnings
           where status in ('ativa', 'proposta') and kind = p_tipo and id <> v_id
             and extensions.similarity(content, v_conteudo) >= 0.5
           order by extensions.similarity(content, v_conteudo) desc limit 5) l;

  return jsonb_build_object('success', true, 'id', v_id,
    'status', (select status from bot_learnings where id = v_id),
    'risco', v_risco, 'conflito', v_conflito, 'conflitos', v_parecidas,
    'message', case
      when v_conflito then 'Já existe uma lição revisada ou ativa com esse título; deixei a sua versão como sugestão de atualização para o dono decidir.'
      when v_risco = 'critico' then 'Lição crítica guardada como proposta: só vale depois da aprovação do dono, do teste e do replay.'
      when (select status from bot_learnings where id = v_id) = 'ativa' then 'O bot já usa essa lição.'
      else 'Lição guardada; vale depois que o dono aprovar.' end);
end
$$;
revoke all on function public.rpc_ensinar_ao_bot(text, text, text, uuid) from public, anon;
grant execute on function public.rpc_ensinar_ao_bot(text, text, text, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 6. Decidir (só admin): a tela chama isto em vez de atualizar status direto
-- ---------------------------------------------------------------------
create or replace function public.rpc_licao_decidir(p_licao uuid, p_decisao text, p_motivo text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  l public.bot_learnings;
  v_risco text;
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    raise exception 'Só o dono decide uma lição.' using errcode = '42501';
  end if;
  if p_decisao not in ('aprovar', 'recusar', 'arquivar') then
    return jsonb_build_object('success', false, 'codigo', 'DECISAO_INVALIDA', 'message', 'Decisão inválida.');
  end if;
  select * into l from bot_learnings where id = p_licao for update;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'LICAO_NAO_ENCONTRADA', 'message', 'Lição não encontrada.');
  end if;
  -- o texto do motivo nunca pode ser 'reversao' (isso pularia o portão)
  perform set_config('app.licao_motivo', 'decisao:' || p_decisao || coalesce(' ' || left(p_motivo, 200), ''), true);

  if p_decisao = 'aprovar' then
    if l.status = 'ativa' then
      return jsonb_build_object('success', false, 'codigo', 'LICAO_JA_ATIVA', 'message', 'A lição já está ativa.');
    end if;
    if l.status not in ('proposta', 'desatualizada') then
      return jsonb_build_object('success', false, 'codigo', 'LICAO_NAO_APROVAVEL', 'message', 'Só proposta ou lição desatualizada pode ser aprovada.');
    end if;
    v_risco := case when l.risco = 'critico' then 'critico'
                    else fn_conhecimento_risco(fn_conhecimento_categoria(l.kind), l.title || ' ' || l.content) end;
    if v_risco = 'critico' then
      if coalesce(l.teste ->> 'aprovado', '') <> 'true' then
        return jsonb_build_object('success', false, 'codigo', 'LICAO_SEM_TESTE', 'risco', v_risco,
          'message', 'Lição crítica precisa do teste offline aprovado antes de valer.');
      end if;
      if l.teste -> 'replay' is null then
        return jsonb_build_object('success', false, 'codigo', 'LICAO_SEM_REPLAY', 'risco', v_risco,
          'message', 'Lição crítica precisa do replay no simulador antes de valer.');
      end if;
      if coalesce(l.teste -> 'replay' ->> 'hash', '') <> md5(l.content) then
        return jsonb_build_object('success', false, 'codigo', 'LICAO_REPLAY_DESATUALIZADO', 'risco', v_risco,
          'message', 'O replay é de outro texto: refaça o replay desta versão.');
      end if;
      if coalesce(l.teste -> 'replay' ->> 'veredito', '') <> 'aprovado' then
        return jsonb_build_object('success', false, 'codigo', 'LICAO_REPLAY_REPROVADO', 'risco', v_risco,
          'veredito', l.teste -> 'replay' ->> 'veredito',
          'message', 'O replay não aprovou esta lição (' || coalesce(l.teste -> 'replay' ->> 'veredito', '?') || ').');
      end if;
    end if;
    update bot_learnings set status = 'ativa', needs_review = false, reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
     where id = p_licao;
    return jsonb_build_object('success', true, 'status', 'ativa', 'risco', v_risco);
  end if;

  if p_decisao = 'recusar' then
    if l.status not in ('proposta', 'ativa', 'desatualizada') then
      return jsonb_build_object('success', false, 'codigo', 'LICAO_NAO_RECUSAVEL', 'message', 'Essa lição não está em análise.');
    end if;
    update bot_learnings set status = 'recusada', needs_review = false, reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
     where id = p_licao;
    return jsonb_build_object('success', true, 'status', 'recusada');
  end if;

  if l.status = 'arquivada' then
    return jsonb_build_object('success', false, 'codigo', 'LICAO_JA_ARQUIVADA', 'message', 'A lição já está arquivada.');
  end if;
  update bot_learnings set status = 'arquivada', reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now() where id = p_licao;
  return jsonb_build_object('success', true, 'status', 'arquivada');
end;
$$;
revoke all on function public.rpc_licao_decidir(uuid, text, text) from public, anon;
grant execute on function public.rpc_licao_decidir(uuid, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 7. Instrução sobre cliente (corpo vivo da 95): crítica só por admin
-- ---------------------------------------------------------------------
create or replace function public.rpc_instruir_sobre_cliente(
  p_customer_id uuid,
  p_texto text,
  p_substituir boolean default false,
  p_actor uuid default null
)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_actor uuid := coalesce(auth.uid(), case when auth.role() = 'service_role' then p_actor end);
  v_papel text := fn_papel_de(v_actor);
  v_texto text := btrim(regexp_replace(coalesce(p_texto, ''), '\s+', ' ', 'g'));
  v_atual text;
  v_novo text;
begin
  if v_papel is null or v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'message', 'Só admin ou atendente dá instruções sobre o passageiro.');
  end if;
  if length(v_texto) < 5 or length(v_texto) > 500 then
    return jsonb_build_object('success', false, 'message', 'Instrução curta ou longa demais (5–500 letras).');
  end if;
  if regexp_replace(v_texto, '\D', '', 'g') ~ '\d{8,}' then
    return jsonb_build_object('success', false, 'message', 'A instrução não guarda telefone nem documento.');
  end if;
  if v_papel <> 'admin' and fn_conhecimento_risco('instrucao_cliente', v_texto) = 'critico' then
    return jsonb_build_object('success', false, 'codigo', 'INSTRUCAO_CRITICA_SO_ADMIN',
      'message', 'Instrução sobre preço, cobrança, horário, vaga, cancelamento ou permissão só o admin registra.');
  end if;
  select bot_instructions into v_atual from customers where id = p_customer_id and deleted_at is null;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Cliente não encontrado.');
  end if;
  v_novo := case when p_substituir or coalesce(btrim(v_atual), '') = '' then '• ' || v_texto
                 else v_atual || E'\n• ' || v_texto end;
  v_novo := right(v_novo, 2000);
  update customers set bot_instructions = v_novo, updated_at = now(), updated_by = v_actor where id = p_customer_id;
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by)
  values ('customers', p_customer_id, 'update', jsonb_build_object('bot_instructions', v_atual), jsonb_build_object('bot_instructions', v_novo), v_actor);
  return jsonb_build_object('success', true, 'instrucoes', v_novo, 'message', 'Instrução guardada: o bot e o assistente seguem nos próximos agendamentos.');
end
$$;
revoke all on function public.rpc_instruir_sobre_cliente(uuid, text, boolean, uuid) from public, anon;
grant execute on function public.rpc_instruir_sobre_cliente(uuid, text, boolean, uuid) to authenticated, service_role;
