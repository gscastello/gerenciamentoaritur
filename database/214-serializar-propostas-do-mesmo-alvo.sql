-- 214 (#841): rpc_assistente_propor serializa propostas do mesmo alvo com pg_advisory_xact_lock.
-- Corpo da 207 (última definição) + só o lock; assinatura, EXECUTE só service_role e erros inalterados.
-- Achado da concorrência real (c2): duas substituições simultâneas deixavam 2 'aguardando' para o mesmo alvo.

create or replace function public.rpc_assistente_propor(
  p_actor uuid, p_origem text, p_sessao text, p_tipo text, p_args jsonb, p_resumo text,
  p_reserva_id uuid, p_alvo_id uuid, p_preco_oficial numeric, p_valor_solicitado numeric,
  p_correlation_id uuid, p_validade_min int default 10, p_substituir boolean default false,
  p_motor text default 'assistente', p_substitui_id uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator   uuid := public.fn_ator_efetivo(p_actor);
  v_papel  user_role := public.fn_papel_efetivo(p_actor);
  v_res    reservations;
  v_versao timestamptz;
  v_antes  jsonb;
  v_min    int := least(greatest(coalesce(p_validade_min, 10), 1), 60);
  v_id     uuid;
  v_expira timestamptz;
  v_corr   uuid := coalesce(p_correlation_id, gen_random_uuid());
  v_velha  assistente_propostas;
  v_cod    text;
  v_mem    jsonb;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem pediu não foi identificado.');
  end if;
  -- 214: serializa propostas do mesmo alvo (ator + tipo + reserva/alvo/passageiro); a 2ª espera a 1ª e então a enxerga
  perform pg_advisory_xact_lock(hashtextextended('assistente_propor:' || v_ator::text || ':' || coalesce(p_tipo, '') || ':'
    || coalesce(p_reserva_id::text, p_alvo_id::text, p_args ->> 'p_customer_phone', p_args ->> 'p_chave', ''), 0));
  -- p_substituir varre todas as aguardando do ator nesta origem: serializa também por ator + origem (sempre 2º lock: sem ciclo)
  if p_substituir then
    perform pg_advisory_xact_lock(hashtextextended('assistente_propor_origem:' || v_ator::text || ':' || coalesce(p_origem, ''), 0));
  end if;
  if p_substitui_id is not null then
    select * into v_velha from assistente_propostas where id = p_substitui_id and user_id = v_ator for update;
    if not found then
      return jsonb_build_object('success', false, 'codigo', 'SUBSTITUICAO_INVALIDA', 'mensagem', 'A proposta a corrigir não é sua ou não existe.');
    end if;
    if v_velha.estado <> 'aguardando' or v_velha.expira_em <= now() then
      return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_JA_DECIDIDA', 'mensagem', 'Essa proposta já foi decidida ou venceu.');
    end if;
  end if;
  if p_tipo is null or not public.fn_assistente_pode(v_papel, p_tipo) then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Esse papel não pode pedir essa ação.');
  end if;
  if p_origem is null or p_origem not in ('web', 'voz')
     or coalesce(p_motor, 'assistente') not in ('assistente', 'arion')
     or p_args is null or jsonb_typeof(p_args) <> 'object'
     or length(btrim(coalesce(p_resumo, ''))) = 0
     or coalesce(p_preco_oficial, 0) < 0 or coalesce(p_valor_solicitado, 0) < 0
     or p_tipo not in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente',
                       'ensinar', 'ensinar_lugar', 'resolver_pendencia', 'memoria_salvar', 'memoria_corrigir', 'memoria_remover') then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'A proposta veio incompleta.');
  end if;
  if p_tipo in ('mudar', 'cancelar') and p_reserva_id is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Falta a reserva.');
  end if;
  if p_tipo in ('lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente', 'resolver_pendencia', 'memoria_corrigir', 'memoria_remover') and p_alvo_id is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Falta o alvo da ação.');
  end if;
  if p_tipo = 'mudar' and jsonb_typeof(p_args -> 'move') is distinct from 'object' and jsonb_typeof(p_args -> 'edit') is distinct from 'object' then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Não há nada a mudar.');
  end if;
  -- mudar não apaga preço: unit_price presente em p_details e nulo é recusado
  if p_tipo = 'mudar' and (p_args #> '{edit,p_details}') ? 'unit_price' and nullif(p_args #>> '{edit,p_details,unit_price}', '') is null then
    return jsonb_build_object('success', false, 'codigo', 'DADOS_INVALIDOS', 'mensagem', 'Mudar a reserva não apaga o valor.');
  end if;

  -- memória: o servidor confere ao propor (o cartão nunca mostra o que seria recusado) e de novo ao executar
  if p_tipo in ('memoria_salvar', 'memoria_corrigir') then
    v_cod := public.fn_memoria_conferir(btrim(coalesce(p_args ->> 'p_conteudo', '')), p_args ->> 'p_categoria', nullif(p_args ->> 'p_expira_em', '')::timestamptz);
    if v_cod is null and coalesce(p_args ->> 'p_escopo', 'pessoal') not in ('pessoal', 'global') then v_cod := 'PARAMETRO_INVALIDO'; end if;
    if v_cod is null and coalesce(p_args ->> 'p_escopo', 'pessoal') = 'global' and v_papel <> 'admin' then v_cod := 'MEMORIA_GLOBAL_SO_ADMIN'; end if;
    if v_cod is null and v_papel <> 'admin'
       and public.fn_conhecimento_risco(p_args ->> 'p_categoria', btrim(p_args ->> 'p_conteudo')) = 'critico' then v_cod := 'MEMORIA_CRITICA_SO_ADMIN'; end if;
    if v_cod is not null then
      return jsonb_build_object('success', false, 'codigo', v_cod, 'mensagem', public.fn_memoria_mensagem(v_cod));
    end if;
  end if;
  if p_tipo in ('memoria_corrigir', 'memoria_remover') then
    v_mem := public.rpc_memoria_obter(p_actor, p_alvo_id);
    if coalesce((v_mem ->> 'success')::boolean, false) is not true then
      return jsonb_build_object('success', false, 'codigo', 'MEMORIA_NAO_ENCONTRADA', 'mensagem', 'Memória não encontrada.');
    end if;
  end if;

  if p_reserva_id is not null then
    select * into v_res from reservations where id = p_reserva_id and deleted_at is null;
    if not found then
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_NAO_ENCONTRADA', 'mensagem', 'Reserva não encontrada.');
    end if;
    if p_tipo in ('mudar', 'cancelar') and v_res.status = 'cancelada' then
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_CANCELADA', 'mensagem', 'A reserva já está cancelada.');
    end if;
    v_versao := v_res.updated_at;
    v_antes := public.fn_reserva_para_proposta(p_reserva_id);
  end if;

  -- a correção vale no lugar da proposta indicada, na mesma transação da criação (só a validada acima)
  if p_substitui_id is not null then
    update assistente_propostas
       set estado = 'substituida', motivo = 'SUBSTITUIDA', decidida_por = v_ator, decidida_em = now()
     where id = p_substitui_id and estado = 'aguardando';
  end if;

  if p_substituir then
    update assistente_propostas
       set estado = 'substituida', motivo = 'SUBSTITUIDA', decidida_por = v_ator, decidida_em = now()
     where user_id = v_ator and origem = p_origem and estado = 'aguardando';
  end if;

  v_expira := now() + make_interval(mins => v_min);
  insert into assistente_propostas (user_id, origem, sessao, motor, tipo, args, resumo, reserva_id, alvo_id, reserva_versao,
                                    estado_original, preco_oficial, valor_solicitado, correlation_id, expira_em)
  values (v_ator, p_origem, left(p_sessao, 200), coalesce(p_motor, 'assistente'), p_tipo, p_args, btrim(p_resumo), p_reserva_id,
          p_alvo_id, v_versao, v_antes, p_preco_oficial, p_valor_solicitado, v_corr, v_expira)
  returning id into v_id;
  return jsonb_build_object('success', true, 'proposta_id', v_id, 'expira_em', v_expira, 'correlation_id', v_corr);
end;
$$;
revoke all on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)
  from public, anon, authenticated;
grant execute on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)
  to service_role;

revoke all on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)
  from public, anon, authenticated;
grant execute on function public.rpc_assistente_propor(uuid, text, text, text, jsonb, text, uuid, uuid, numeric, numeric, uuid, int, boolean, text, uuid)
  to service_role;
