-- 208-privacidade-das-propostas-de-memoria.sql — Arion, Fase 4 (#841; prompt mestre §7 e §11): o texto de uma memória removida
-- não pode continuar guardado na proposta que o pediu. Idempotente. NÃO aplicada em produção por este arquivo.
-- Requer 193 (proposta e gatilho de imutabilidade), 206 (memória) e 207 (propostas de memória), aplicadas em ordem.
--
-- Problema: a proposta é imutável e nunca se apaga (193), e o texto da memória fica em assistente_propostas.args (p_conteudo) e
-- em resumo (cartão: "Texto", "Atual"). Remover a memória (206) apagava o texto da memória, mas não o das propostas.
-- Solução: um apagamento CONTROLADO do texto, que mantém tudo o mais da proposta (tipo, ator, estado, ids, datas, resultado):
--   * fn_memoria_apagar_texto_das_propostas: security definer, só service_role. Troca args.p_conteudo por args.texto_apagado
--     {em, sha256 do que foi apagado} e o resumo por um texto fixo. Só propostas de memória JÁ DECIDIDAS (nunca 'aguardando').
--   * Gatilho de imutabilidade (193): uma exceção ESTREITA, só dentro dessa função (sinal local da transação) e só para esse
--     recorte: qualquer outra mudança, ou outra proposta, continua recusada.
--   * Quando roda: (a) rpc_memoria_estado, no ramo de remoção (é por ele que passam o executor da conversa e a tela): apaga o
--     texto das propostas ligadas à memória; (b) gatilho depois da decisão: proposta de memória recusada, expirada, substituída
--     ou falhada nunca gravou memória, e a de remoção apaga o próprio resumo (que traz o começo do texto removido).
--   * Propostas de memória antigas (já decididas nessas condições) são limpas ao aplicar esta migração.
-- O executor rpc_assistente_decidir (207) NÃO é redefinido: a remoção passa por rpc_memoria_estado e a decisão pelo gatilho.
-- Não coberto: o texto dito na conversa (assistente_conversas, 30 dias de retenção, 202).

-- ---------------------------------------------------------------------
-- 1) O apagamento
-- ---------------------------------------------------------------------
create or replace function public.fn_memoria_apagar_texto_das_propostas(p_proposta_id uuid default null, p_memoria_id uuid default null)
returns integer
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_n integer;
begin
  if p_proposta_id is null and p_memoria_id is null then
    return 0;
  end if;
  -- sinal local da transação que o gatilho 193 confere (além do recorte estreito); desligado logo depois
  perform set_config('app.apagar_texto_da_proposta', 'on', true);
  update assistente_propostas p
     set args = (p.args - 'p_conteudo') || jsonb_build_object('texto_apagado', jsonb_build_object(
           'em', now(), 'sha256', encode(sha256(convert_to(p.resumo || coalesce(p.args ->> 'p_conteudo', ''), 'UTF8')), 'hex'))),
         resumo = 'Texto da memória apagado.'
   where p.tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
     and p.estado <> 'aguardando'
     and not (p.args ? 'texto_apagado')
     and (p_proposta_id is null or p.id = p_proposta_id)
     and (p_memoria_id is null or p.alvo_id = p_memoria_id or p.resultado ->> 'memoria_id' = p_memoria_id::text);
  get diagnostics v_n = row_count;
  perform set_config('app.apagar_texto_da_proposta', '', true);
  return v_n;
end;
$$;
revoke all on function public.fn_memoria_apagar_texto_das_propostas(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_memoria_apagar_texto_das_propostas(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------
-- 2) Gatilho de imutabilidade (corpo da 193 + a exceção estreita)
-- ---------------------------------------------------------------------
create or replace function public.fn_proposta_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if old.estado <> 'aguardando' then
    -- única exceção: apagar o texto de proposta de memória já decidida (fn_memoria_apagar_texto_das_propostas). Só args e resumo
    -- mudam; args perde p_conteudo e ganha texto_apagado; o resto da linha é idêntico.
    if current_setting('app.apagar_texto_da_proposta', true) = 'on'
       and old.tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
       and (to_jsonb(new) - 'args' - 'resumo') is not distinct from (to_jsonb(old) - 'args' - 'resumo')
       and not (old.args ? 'texto_apagado')
       and jsonb_typeof(new.args -> 'texto_apagado') = 'object'
       and (new.args - 'texto_apagado') is not distinct from (old.args - 'p_conteudo')
       and new.resumo = 'Texto da memória apagado.' then
      return new;
    end if;
    raise exception 'Proposta encerrada (%) não muda.', old.estado using errcode = '23514';
  end if;
  if new.user_id is distinct from old.user_id or new.tipo is distinct from old.tipo or new.args is distinct from old.args
     or new.resumo is distinct from old.resumo or new.reserva_id is distinct from old.reserva_id
     or new.alvo_id is distinct from old.alvo_id or new.reserva_versao is distinct from old.reserva_versao
     or new.preco_oficial is distinct from old.preco_oficial or new.valor_solicitado is distinct from old.valor_solicitado
     or new.correlation_id is distinct from old.correlation_id or new.expira_em is distinct from old.expira_em
     or new.origem is distinct from old.origem or new.motor is distinct from old.motor
     or new.estado_original is distinct from old.estado_original or new.sessao is distinct from old.sessao
     or (old.excecao_preco_id is not null and new.excecao_preco_id is distinct from old.excecao_preco_id) then
    raise exception 'O conteúdo da proposta não muda depois de criado.' using errcode = '23514';
  end if;
  if new.estado in ('concluida', 'falhou') and new.operacao_id is null then
    raise exception 'Proposta % só encerra com a operação que a executou.', new.estado using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_proposta_confere_transicao() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3) Depois da decisão: o que nunca virou memória (ou é a remoção) perde o texto
-- ---------------------------------------------------------------------
create or replace function public.fn_proposta_de_memoria_apaga_texto()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if new.tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
     and (new.estado in ('recusada', 'expirada', 'substituida', 'falhou') or (new.estado = 'concluida' and new.tipo = 'memoria_remover')) then
    perform public.fn_memoria_apagar_texto_das_propostas(new.id, null);
  end if;
  return null;
end;
$$;
revoke all on function public.fn_proposta_de_memoria_apaga_texto() from public, anon, authenticated;
drop trigger if exists trg_proposta_memoria_apaga_texto on public.assistente_propostas;
create trigger trg_proposta_memoria_apaga_texto after update of estado on public.assistente_propostas
  for each row when (old.estado is distinct from new.estado) execute function public.fn_proposta_de_memoria_apaga_texto();

-- ---------------------------------------------------------------------
-- 4) rpc_memoria_estado (corpo da 206 + o apagamento no ramo de remoção)
-- ---------------------------------------------------------------------
create or replace function public.rpc_memoria_estado(p_actor uuid, p_id uuid, p_estado text)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_papel text := (select public.fn_papel_efetivo(p_actor)::text);
  v_m arion_memoria%rowtype;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'message', 'Quem pediu não foi identificado.');
  end if;
  if v_papel not in ('admin', 'atendente') or p_estado not in ('ativa', 'arquivada', 'removida') then
    return jsonb_build_object('success', false, 'codigo', 'PARAMETRO_INVALIDO', 'message', 'Pedido inválido.');
  end if;
  select * into v_m from arion_memoria where id = p_id and estado <> 'removida' for update;
  if not found or not ((v_m.escopo = 'pessoal' and v_m.responsavel = v_ator) or (v_m.escopo = 'global' and v_papel = 'admin')) then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_NAO_ENCONTRADA', 'message', 'Memória não encontrada.');
  end if;
  if p_estado = 'ativa' and v_m.risco = 'critico' and v_papel <> 'admin' then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_CRITICA_SO_ADMIN', 'message', 'Só o admin aprova memória de risco crítico.');
  end if;
  if p_estado = 'removida' then
    -- apaga o texto de verdade; a linha fica só como registro de quem removeu e quando
    update arion_memoria set estado = 'removida', conteudo = '[memória removida]', conteudo_anterior = null,
           atualizado_em = now(), atualizado_por = v_ator where id = p_id;
    -- e o das propostas já decididas que o pediram (208): a proposta é imutável, mas o texto não fica nela
    perform public.fn_memoria_apagar_texto_das_propostas(null, p_id);
  else
    update arion_memoria set estado = p_estado, atualizado_em = now(), atualizado_por = v_ator,
           aprovado_por = case when p_estado = 'ativa' and v_m.risco = 'critico' then v_ator else aprovado_por end
     where id = p_id;
  end if;
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by)
  values ('arion_memoria', p_id, case when p_estado = 'removida' then 'delete'::audit_action else 'status_change'::audit_action end,
          jsonb_build_object('estado', v_m.estado, 'categoria', v_m.categoria, 'risco', v_m.risco),
          jsonb_build_object('estado', p_estado), v_ator);
  return jsonb_build_object('success', true, 'id', p_id, 'estado', p_estado);
end;
$$;
revoke all on function public.rpc_memoria_estado(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rpc_memoria_estado(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 5) Propostas antigas: o que já foi decidido sem virar memória (ou foi removido) perde o texto agora
-- ---------------------------------------------------------------------
do $$
declare
  v_id uuid;
begin
  for v_id in select id from assistente_propostas
               where tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
                 and (estado in ('recusada', 'expirada', 'substituida', 'falhou') or (estado = 'concluida' and tipo = 'memoria_remover')) loop
    perform public.fn_memoria_apagar_texto_das_propostas(v_id, null);
  end loop;
  for v_id in select id from arion_memoria where estado = 'removida' loop
    perform public.fn_memoria_apagar_texto_das_propostas(null, v_id);
  end loop;
end $$;
