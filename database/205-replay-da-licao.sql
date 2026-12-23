-- 205-replay-da-licao.sql — Arion, Fase 4 (#841; plano 4.3, riscos deixados pela 204 e lacuna do 4.4)
-- Idempotente. NÃO aplicada em produção por este arquivo. Roda DEPOIS da 204.
--
--   * Conflito de política não é reprovação: o teste offline registra `exige_dono` (texto fala de cancelamento, desconto,
--     gratuidade, pagamento) e `aprovado` reflete só falha real de teste (dado pessoal, valor/hora/dia sem fonte, duplicata).
--     Portão da lição crítica (inalterado, agora alcançável): aprovação do dono (rpc_licao_decidir) + teste offline sem
--     falha real + replay 'aprovado' do MESMO texto (md5). Nenhuma lição concede permissão; R$/dígitos seguem barrados
--     por validarLicao.
--   * fn_licao_exige_aprovacao: o replay do mesmo texto (md5) sobrevive à regravação do `teste` inteiro.
--   * fn_licao_registrar_replay: aceita `codigo` (64 hex, obrigatório) e `motivo` (opcional) do relatório do replay; `rep` de 0 a 5
--     (sem caso diferente não há repetição, o relatório sai com rep 0). Só 'aprovado' libera; nunca ativa lição.
--     LIMITE: o banco só confere o FORMATO do codigo; quem o calcula (lição + casos + versão do código) é o simulador.
--   * rpc_licao_decidir: 'nao_feito' (texto) conta como sem replay (LICAO_SEM_REPLAY, não "desatualizado").

-- 1. Portão (mesmo nome e gatilho)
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

  -- o replay vale para o TEXTO (md5): o teste offline regravado (bot-aprender 'testar', retestes) não apaga um replay do
  -- mesmo texto. Texto novo = hash diferente = replay não volta; sobra o 'nao_feito' do teste offline.
  if tg_op = 'UPDATE' and new.teste is not null and jsonb_typeof(new.teste -> 'replay') is distinct from 'object'
     and jsonb_typeof(old.teste -> 'replay') = 'object' and old.teste -> 'replay' ->> 'hash' = md5(new.content) then
    new.teste := new.teste || jsonb_build_object('replay', old.teste -> 'replay');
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

-- ---------------------------------------------------------------------
-- 3. Registrar replay (veredito + codigo + motivo), preso ao texto. Nunca ativa a lição.
-- ---------------------------------------------------------------------
create or replace function public.fn_licao_registrar_replay(p_licao uuid, p_replay jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_c text;
begin
  if p_replay is null or jsonb_typeof(p_replay) <> 'object' then
    return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Replay inválido.');
  end if;
  foreach v_c in array array['veredito', 'base_sha', 'rodada', 'casos', 'erros_base', 'erros_nova', 'rep', 'em', 'codigo'] loop
    if not (p_replay ? v_c) or p_replay -> v_c = 'null'::jsonb then
      return jsonb_build_object('success', false, 'codigo', 'REPLAY_INVALIDO', 'message', 'Falta o campo ' || v_c || '.');
    end if;
  end loop;
  if p_replay ->> 'veredito' not in ('aprovado', 'erro_novo', 'sem_efeito_no_simulador', 'incompleto')
     or jsonb_typeof(p_replay -> 'casos') <> 'number' or jsonb_typeof(p_replay -> 'erros_base') <> 'number'
     or jsonb_typeof(p_replay -> 'erros_nova') <> 'number' or jsonb_typeof(p_replay -> 'rep') <> 'number'
     or (p_replay ->> 'casos')::numeric < 0 or (p_replay ->> 'erros_base')::numeric < 0 or (p_replay ->> 'erros_nova')::numeric < 0
     or (p_replay ->> 'rep')::numeric not between 0 and 5
     or jsonb_typeof(p_replay -> 'codigo') <> 'string' or (p_replay ->> 'codigo') !~ '^[0-9a-f]{64}$'
     or (p_replay ? 'motivo' and jsonb_typeof(p_replay -> 'motivo') not in ('string', 'null')) then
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

-- 2. Decidir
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
      if jsonb_typeof(l.teste -> 'replay') is distinct from 'object' then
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
