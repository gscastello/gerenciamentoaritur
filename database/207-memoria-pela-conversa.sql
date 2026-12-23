-- 207-memoria-pela-conversa.sql — Arion, Fase 4, passo 4.8 (#841; prompt mestre §7, §9 e §11)
-- Idempotente. NÃO aplicada em produção por este arquivo. Requer 193 a 206, aplicadas em ordem (a 203 antes desta: ela redefine
-- rpc_assistente_propor; reaplicar a 196 ou a 203 DEPOIS desta devolve as versões sem memória).
--
-- A memória administrativa (206) passa a ser pedida pela conversa: "lembre que...", "corrija isso", "esqueça isso".
--   * Consulta ("o que você sabe sobre...") executa direto, sem proposta (rpc_memoria_listar, só leitura, escopada ao ator).
--   * Gravar, corrigir e remover são PROPOSTAS persistidas (memoria_salvar, memoria_corrigir, memoria_remover), decididas por
--     rpc_assistente_decidir como todo o resto: execução única, replay, trava da proposta, validade de 10 min, versão
--     (a memória que mudou depois da proposta expira: MEMORIA_MUDOU), auditoria com operacao_id e ator verificado.
--   * O executor só chama rpc_memoria_salvar / rpc_memoria_estado da 206 com o ator da proposta: as travas de papel, risco crítico
--     só admin, privacidade, validade, escopo e limites são as de lá (e a rpc_assistente_propor confere o mesmo ao propor).
--   * Matriz fn_assistente_pode: memoria_* só admin e atendente. Financeiro e motorista não guardam nem corrigem nem removem.
--   * Nada disso entra no atendente de WhatsApp: nenhuma função de autorização, preço ou vaga lê arion_memoria.
-- rpc_assistente_decidir = corpo da 196 (última definição) + o passo 5b e três ramos; rpc_assistente_propor = corpo da 203 + as
-- conferências de memória. Nada mais mudou nelas.

-- ---------------------------------------------------------------------
-- 1) Matriz de papéis (única, no banco): os três tipos novos
-- ---------------------------------------------------------------------
create or replace function public.fn_assistente_pode(p_papel user_role, p_tipo text)
returns boolean
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case
    when p_papel is null then false
    when p_tipo in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente',
                    'ensinar', 'ensinar_lugar', 'resolver_pendencia', 'solicitar_excecao_preco',
                    'memoria_salvar', 'memoria_corrigir', 'memoria_remover')
      then p_papel in ('admin', 'atendente')
    when p_tipo = 'aprovar_excecao_preco' then p_papel = 'admin'
    else false
  end
$$;
revoke all on function public.fn_assistente_pode(user_role, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2) Os tipos novos na tabela de propostas e na de operações
-- ---------------------------------------------------------------------
do $$
declare v_c text;
begin
  for v_c in select c.conname from pg_constraint c
              where c.conrelid = 'public.assistente_propostas'::regclass and c.contype = 'c'
                and pg_get_constraintdef(c.oid) like '%resolver_pendencia%'
  loop
    execute format('alter table public.assistente_propostas drop constraint %I', v_c);
  end loop;
end $$;
alter table public.assistente_propostas add constraint assistente_propostas_tipo_check
  check (tipo in ('criar', 'mudar', 'cancelar', 'lancar_rascunho', 'descartar_rascunho', 'costume', 'instruir_cliente', 'ensinar',
                  'ensinar_lugar', 'resolver_pendencia', 'memoria_salvar', 'memoria_corrigir', 'memoria_remover'));

alter table public.bot_operacoes drop constraint if exists bot_operacoes_acao_check;
alter table public.bot_operacoes add constraint bot_operacoes_acao_check
  check (acao in ('criar', 'alterar', 'cancelar', 'espera', 'lancar_rascunho', 'descartar_rascunho', 'costume',
                  'instruir_cliente', 'ensinar', 'ensinar_lugar', 'resolver_pendencia', 'memoria_salvar', 'memoria_corrigir', 'memoria_remover'));

-- ---------------------------------------------------------------------
-- 3) Auxiliares da memória (só service_role)
-- ---------------------------------------------------------------------
-- Uma memória pelo id, com o mesmo recorte de visibilidade da listagem (a própria pessoal; a global só o admin). p_travar = for update.
create or replace function public.rpc_memoria_obter(p_actor uuid, p_id uuid, p_travar boolean default false)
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
  if v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'message', 'Seu papel não consulta a memória.');
  end if;
  if coalesce(p_travar, false) then
    select * into v_m from arion_memoria where id = p_id and estado <> 'removida' for update;
  else
    select * into v_m from arion_memoria where id = p_id and estado <> 'removida';
  end if;
  if not found or not ((v_m.escopo = 'pessoal' and v_m.responsavel = v_ator) or (v_m.escopo = 'global' and v_papel = 'admin')) then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_NAO_ENCONTRADA', 'message', 'Memória não encontrada.');
  end if;
  return jsonb_build_object('success', true, 'item', jsonb_build_object('id', v_m.id, 'conteudo', v_m.conteudo, 'categoria', v_m.categoria,
    'escopo', v_m.escopo, 'estado', v_m.estado, 'risco', v_m.risco, 'relevancia', v_m.relevancia, 'expira_em', v_m.expira_em,
    'atualizado_em', v_m.atualizado_em));
end;
$$;
revoke all on function public.rpc_memoria_obter(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.rpc_memoria_obter(uuid, uuid, boolean) to service_role;

-- success:false de uma RPC da memória vira exceção "CODIGO: mensagem" (o executor lê o código do começo da mensagem).
create or replace function public.fn_memoria_exige_sucesso(p_r jsonb)
returns void
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if coalesce((p_r ->> 'success')::boolean, false) is not true then
    raise exception '%: %', coalesce(p_r ->> 'codigo', 'FALHOU'), coalesce(p_r ->> 'message', p_r ->> 'mensagem', 'A memória não foi alterada.') using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function public.fn_memoria_exige_sucesso(jsonb) from public, anon, authenticated;
grant execute on function public.fn_memoria_exige_sucesso(jsonb) to service_role;

-- ---------------------------------------------------------------------
-- 4) rpc_assistente_propor (corpo da 203 + conferências da memória)
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- 5) rpc_assistente_decidir (corpo da 196, última definição + memória)
-- ---------------------------------------------------------------------
create or replace function public.rpc_assistente_decidir(
  p_proposta_id uuid, p_decisao text, p_actor uuid, p_preco_conferido numeric default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator   uuid;
  v_papel  user_role;
  p        assistente_propostas;
  v_res    reservations;
  v_op     bot_operacoes;
  v_exc    excecoes_de_preco;
  v_draft  reservation_drafts;
  v_preco  numeric;
  v_a      jsonb;
  v_mv     jsonb;
  v_ed     jsonb;
  v_extra  jsonb;
  v_r      jsonb;
  v_ret    jsonb;
  v_res_id uuid;
  v_cli    uuid;
  v_msg    text;
  v_texto  text;
  v_ok     boolean := true;
  v_state  text;
  v_dup    uuid;
  v_cust   uuid;
  v_pago   jsonb;
  v_unit   numeric;
  v_valor  numeric;
  v_codigo text;
  v_mem    jsonb;
  v_memo   jsonb;
begin
  if p_decisao is null or p_decisao not in ('confirmar', 'recusar') then
    return jsonb_build_object('success', false, 'codigo', 'DECISAO_INVALIDA', 'mensagem', 'Decisão inválida.');
  end if;

  -- 1) quem é, de quem é a proposta (trava a linha: duas confirmações simultâneas se enfileiram aqui)
  v_ator := public.fn_ator_efetivo(p_actor);
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem decidiu não foi identificado.');
  end if;
  select * into p from assistente_propostas where id = p_proposta_id for update;
  if not found then
    return jsonb_build_object('success', false, 'codigo', 'NAO_ENCONTRADA', 'mensagem', 'Proposta não encontrada.');
  end if;
  if p.user_id <> v_ator then
    return jsonb_build_object('success', false, 'codigo', 'PROPOSTA_DE_OUTRO', 'mensagem', 'Essa proposta é de outra pessoa.');
  end if;

  -- 2) já executada: devolve o resultado de antes, sem executar de novo
  if p.estado in ('concluida', 'falhou') then
    return coalesce(p.resultado, jsonb_build_object('success', p.estado = 'concluida', 'codigo', upper(p.estado)))
           || jsonb_build_object('replay', true);
  end if;

  -- 3) outro estado final, ou vencida
  if p.estado <> 'aguardando' then
    if p.estado = 'recusada' and p_decisao = 'recusar' then
      return jsonb_build_object('success', true, 'codigo', 'RECUSADA', 'replay', true);
    end if;
    return jsonb_build_object('success', false, 'codigo', upper(p.estado), 'mensagem', 'A proposta não está mais valendo.');
  end if;
  if now() > p.expira_em then
    update assistente_propostas set estado = 'expirada', motivo = 'EXPIRADA', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', false, 'codigo', 'EXPIRADA', 'mensagem', 'A proposta expirou.');
  end if;

  -- 4) recusa; depois a matriz de papéis (sem permissão a proposta continua aguardando)
  if p_decisao = 'recusar' then
    update assistente_propostas set estado = 'recusada', motivo = 'RECUSADA', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', true, 'codigo', 'RECUSADA', 'replay', false);
  end if;
  v_papel := public.fn_papel_efetivo(p_actor);
  if not public.fn_assistente_pode(v_papel, p.tipo) then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'mensagem', 'Esse papel não pode confirmar essa ação.');
  end if;

  -- 5) a reserva continua como estava quando a proposta foi feita?
  if p.reserva_id is not null then
    select * into v_res from reservations where id = p.reserva_id and deleted_at is null for update;
    if not found or v_res.updated_at is distinct from p.reserva_versao
       or (p.tipo in ('mudar', 'cancelar') and v_res.status = 'cancelada') then
      update assistente_propostas set estado = 'expirada', motivo = 'RESERVA_MUDOU', decidida_por = v_ator, decidida_em = now() where id = p.id;
      return jsonb_build_object('success', false, 'codigo', 'RESERVA_MUDOU', 'mensagem', 'A reserva mudou depois da proposta.');
    end if;
  end if;

  -- 5b) memória: a que vai ser corrigida ou removida continua como estava na proposta? (trava a linha)
  if p.tipo in ('memoria_corrigir', 'memoria_remover') then
    v_mem := public.rpc_memoria_obter(p.user_id, p.alvo_id, true);
    if coalesce((v_mem ->> 'success')::boolean, false) is not true
       or (p.args ->> 'p_versao')::timestamptz is distinct from (v_mem #>> '{item,atualizado_em}')::timestamptz then
      update assistente_propostas set estado = 'expirada', motivo = 'MEMORIA_MUDOU', decidida_por = v_ator, decidida_em = now() where id = p.id;
      return jsonb_build_object('success', false, 'codigo', 'MEMORIA_MUDOU', 'mensagem', 'A memória mudou depois da proposta.');
    end if;
  end if;

  -- 6) preço: só o oficial, ou um valor diferente com exceção APROVADA para esta proposta com os mesmos valores
  v_preco := public.fn_proposta_preco(p.tipo, p.args);
  -- proposta com preço só executa conferida contra a tabela (a Edge Function sempre manda o oficial; nulo = sem preço na tabela)
  if v_preco is not null and p.preco_oficial is not null and p_preco_conferido is null then
    return jsonb_build_object('success', false, 'codigo', 'PRECO_NAO_CONFERIDO', 'mensagem', 'O preço da tabela não foi conferido.');
  end if;
  if v_preco is not null and v_preco is distinct from p.preco_oficial then
    select * into v_exc from excecoes_de_preco where id = p.excecao_preco_id;
    if not found or v_exc.proposta_id is distinct from p.id or v_exc.estado <> 'aprovada' or v_exc.valor_solicitado <> v_preco
       or v_exc.valor_oficial is distinct from p.preco_oficial then
      return jsonb_build_object('success', false, 'codigo', 'PRECO_SEM_AUTORIZACAO',
                                'mensagem', 'O valor é diferente da tabela e não tem exceção aprovada.');
    end if;
  end if;
  if p_preco_conferido is not null and p_preco_conferido is distinct from p.preco_oficial then
    update assistente_propostas set estado = 'expirada', motivo = 'PRECO_MUDOU', decidida_por = v_ator, decidida_em = now() where id = p.id;
    return jsonb_build_object('success', false, 'codigo', 'PRECO_MUDOU', 'mensagem', 'O preço da tabela mudou.');
  end if;

  -- 7) a operação (quem pediu, quem confirmou, motor, correlation_id) e o marcador que a auditoria lê
  insert into bot_operacoes (chave, acao, reservation_id, estado, pedido, motor, proposta_id, pedido_por, confirmado_por, correlation_id)
  values ('proposta:' || p.id, case p.tipo when 'mudar' then 'alterar' else p.tipo end, p.reserva_id, 'autorizada',
          jsonb_build_object('tipo', p.tipo, 'proposta_id', p.id), 'assistente', p.id, p.user_id, v_ator, p.correlation_id)
  returning * into v_op;
  update bot_operacoes set estado = 'em_execucao' where id = v_op.id;
  perform set_config('app.operacao_id', v_op.id::text, true);

  -- 8) execução: qualquer falha desfaz o sub-bloco inteiro e cai no handler
  v_a := p.args;
  begin
    case p.tipo
      when 'criar', 'lancar_rascunho' then
        if p.tipo = 'lancar_rascunho' then
          select * into v_draft from reservation_drafts where id = p.alvo_id for update;
          if not found or v_draft.status <> 'pronta' then
            raise exception 'Essa reserva pronta já foi lançada ou descartada.' using errcode = 'P0001';
          end if;
          -- os args têm de ser os do rascunho (mesma data, sentido e telefone, quando o rascunho tem telefone)
          if v_draft.trip_date is distinct from (v_a ->> 'p_trip_date')::date
             or v_draft.direction is distinct from (v_a ->> 'p_direction')::trip_direction
             or (v_draft.phone is not null
                 and v_draft.phone <> all (public.fn_variantes_telefone(public.fn_normalizar_telefone(v_a ->> 'p_customer_phone')))) then
            raise exception 'Os dados da proposta não são os do rascunho.' using errcode = 'P0001';
          end if;
        end if;
        v_extra := coalesce(v_a -> 'p_extra_data', '{}'::jsonb) || jsonb_build_object('origem', 'assistente');
        -- sem preço na tabela: nunca R$ 0; marca "valor" para a equipe confirmar (só passagem)
        if (v_a ->> 'p_unit_price') is null and coalesce(v_a ->> 'p_type', 'passagem') = 'passagem' then
          if jsonb_typeof(v_extra -> 'a_confirmar') is distinct from 'array' then
            v_extra := v_extra || jsonb_build_object('a_confirmar', '[]'::jsonb);
          end if;
          if not (v_extra -> 'a_confirmar') ? 'valor' then
            v_extra := jsonb_set(v_extra, '{a_confirmar}', (v_extra -> 'a_confirmar') || '["valor"]'::jsonb);
          end if;
        end if;
        -- passagem repetida: a RPC só barra a duplicata de origem 'agente'/sem chave, e aqui a chave é 'assistente-<id>'; então a conferência é
        -- deste executor (mesmo contato, na mesma viagem e sentido, com e sem o nono dígito) e vale salvo extra_data.permitir_duplicada = 'true' (153)
        if coalesce(v_a ->> 'p_type', 'passagem') = 'passagem' and coalesce(v_extra ->> 'permitir_duplicada', '') <> 'true' then
          perform 1 from trips where trip_date = (v_a ->> 'p_trip_date')::date and direction = (v_a ->> 'p_direction')::trip_direction
                                 and deleted_at is null for update;  -- duas confirmações do mesmo passageiro se enfileiram aqui
          v_cust := case when btrim(coalesce(v_a ->> 'p_customer_phone', '')) <> '' then public.fn_cliente_por_telefone(v_a ->> 'p_customer_phone') end;
          select r.id into v_dup
            from reservations r
            join trips t on t.id = r.trip_id
            join customers c on c.id = r.customer_id
           where t.trip_date = (v_a ->> 'p_trip_date')::date and t.direction = (v_a ->> 'p_direction')::trip_direction and t.deleted_at is null
             and r.type = 'passagem' and r.deleted_at is null and r.status in ('confirmada', 'embarcado', 'pendente', 'espera')
             and ((v_cust is not null and r.customer_id = v_cust)
                  or (btrim(coalesce(v_a ->> 'p_customer_phone', '')) = '' and btrim(coalesce(v_a ->> 'p_customer_name', '')) <> ''
                      and lower(btrim(c.name)) = lower(btrim(v_a ->> 'p_customer_name'))))
           order by r.created_at desc limit 1;
          if v_dup is not null then
            raise exception 'RESERVA_DUPLICADA: esse passageiro já tem passagem nessa viagem.' using errcode = 'P0001';
          end if;
        end if;
        v_r := rpc_create_reservation(
          p_trip_date => (v_a ->> 'p_trip_date')::date,
          p_direction => (v_a ->> 'p_direction')::trip_direction,
          p_customer_name => v_a ->> 'p_customer_name',
          p_customer_phone => v_a ->> 'p_customer_phone',
          p_type => coalesce(v_a ->> 'p_type', 'passagem')::reservation_type,
          p_route_point_code => v_a ->> 'p_route_point_code',
          p_quantity => coalesce((v_a ->> 'p_quantity')::int, 1),
          p_unit_price => (v_a ->> 'p_unit_price')::numeric,
          p_payment_method => coalesce(v_a ->> 'p_payment_method', 'dinheiro')::payment_method,
          p_pickup_neighborhood => v_a ->> 'p_pickup_neighborhood',
          p_pickup_detail => v_a ->> 'p_pickup_detail',
          p_street => v_a ->> 'p_street',
          p_reference_point => v_a ->> 'p_reference_point',
          p_dropoff_location => v_a ->> 'p_dropoff_location',
          p_status => 'confirmada',
          p_extra_data => v_extra,
          p_whatsapp_source_message_id => 'assistente-' || p.id,
          p_created_by => p.user_id,
          p_dropoff_area => v_a ->> 'p_dropoff_area',
          p_dropoff_detail => v_a ->> 'p_dropoff_detail',
          p_customer_phone_secondary => v_a ->> 'p_customer_phone_secondary');
        perform public.fn_assistente_exige_sucesso(v_r);
        v_res_id := (v_r ->> 'reservation_id')::uuid;
        if p.tipo = 'lancar_rascunho' then
          -- o gatilho da 122 só fecha o rascunho quando telefone/cliente batem; aqui fecha sempre (repetir não cria 2ª reserva)
          update reservation_drafts set status = 'lancada', reservation_id = v_res_id, resolved_by = p.user_id, resolved_at = now()
           where id = p.alvo_id and status = 'pronta';
        end if;
        v_texto := 'Reserva lançada na Agenda.';

      when 'mudar' then
        v_mv := nullif(v_a -> 'move', 'null'::jsonb);
        v_ed := nullif(v_a -> 'edit', 'null'::jsonb);
        if v_mv is not null then
          if exists (select 1 from trips t
                      where t.trip_date = (v_mv ->> 'p_new_trip_date')::date
                        and t.direction = (v_mv ->> 'p_new_direction')::trip_direction
                        and t.deleted_at is null and t.status = 'cancelada') then
            raise exception 'VIAGEM_CANCELADA: essa viagem foi cancelada e não recebe reservas.' using errcode = 'P0001';
          end if;
          if v_mv ->> 'p_new_route_point_code' is not null
             and not exists (select 1 from route_points rp
                              where rp.direction = (v_mv ->> 'p_new_direction')::trip_direction
                                and rp.code = v_mv ->> 'p_new_route_point_code' and rp.deleted_at is null) then
            raise exception 'Ponto de embarque inexistente nesse sentido.' using errcode = 'P0001';
          end if;
          v_r := rpc_move_reservation(p.reserva_id, (v_mv ->> 'p_new_trip_date')::date,
                                      (v_mv ->> 'p_new_direction')::trip_direction, v_mv ->> 'p_new_route_point_code', p.user_id);
          perform public.fn_assistente_exige_sucesso(v_r);
        end if;
        if v_ed is not null then
          if (v_ed -> 'p_details') ? 'unit_price' and nullif(v_ed #>> '{p_details,unit_price}', '') is null then
            raise exception 'Mudar a reserva não apaga o valor.' using errcode = 'P0001';
          end if;
          -- marcar pago sem valor: a RPC gravaria amount = 0. O valor é o total da reserva (com o preço e a quantidade desta mesma
          -- edição); sem preço não há o que gravar e a proposta falha. Se já existe pagamento, a RPC não usa o valor.
          v_pago := nullif(v_ed -> 'p_paid', 'null'::jsonb);
          if v_pago is not null and coalesce((v_pago ->> 'paid')::boolean, false) and nullif(v_pago ->> 'amount', '') is null
             and not exists (select 1 from payments where reservation_id = p.reserva_id and deleted_at is null) then
            v_unit := coalesce(nullif(v_ed #>> '{p_details,unit_price}', '')::numeric, v_res.unit_price);
            v_valor := case when v_unit is not null then v_unit * coalesce((v_ed ->> 'p_quantity')::int, v_res.quantity) else v_res.total_price end;
            if v_valor is null then
              raise exception 'PAGAMENTO_SEM_VALOR: a reserva não tem valor; não dá para marcar como paga sem um valor.' using errcode = 'P0001';
            end if;
            v_pago := v_pago || jsonb_build_object('amount', v_valor);
          end if;
          -- a versão de 10 parâmetros, com casts explícitos (há duas versões de rpc_edit_reservation, como na 154)
          v_r := rpc_edit_reservation(
            p.reserva_id, nullif(v_ed -> 'p_details', 'null'::jsonb), (v_ed ->> 'p_quantity')::int,
            nullif(v_ed -> 'p_contact', 'null'::jsonb), null::jsonb, v_pago,
            nullif(v_ed -> 'p_proof', 'null'::jsonb), nullif(v_ed -> 'p_extra_data', 'null'::jsonb),
            null::reservation_status, p.user_id);
          perform public.fn_assistente_exige_sucesso(v_r);
        end if;
        if v_mv is null and v_ed is null then
          raise exception 'Não há nada a mudar.' using errcode = 'P0001';
        end if;
        v_res_id := p.reserva_id;
        v_texto := 'Reserva atualizada.';

      when 'cancelar' then
        v_r := rpc_cancel_reservation(p.reserva_id, p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_res_id := p.reserva_id;
        v_texto := 'Reserva cancelada (fica no histórico).';

      when 'descartar_rascunho' then
        select * into v_draft from reservation_drafts where id = p.alvo_id for update;
        if not found or v_draft.status <> 'pronta' then
          raise exception 'Essa reserva pronta já foi lançada ou descartada.' using errcode = 'P0001';
        end if;
        update reservation_drafts set status = 'descartada', resolved_by = p.user_id, resolved_at = now() where id = p.alvo_id;
        v_texto := 'Reserva pronta descartada.';

      when 'costume' then
        v_cli := coalesce((v_a ->> 'p_customer_id')::uuid, p.alvo_id);
        v_r := rpc_definir_endereco_de_costume(
          v_cli, (v_a ->> 'p_direction')::trip_direction, v_a ->> 'p_route_point_code', v_a ->> 'p_neighborhood',
          v_a ->> 'p_detail', v_a ->> 'p_dropoff_location', v_a ->> 'p_dropoff_area');
        perform public.fn_assistente_exige_sucesso(v_r);
        -- a RPC grava updated_by = auth.uid() (nulo com service_role): fica o ator real
        update customer_habitual_addresses set updated_by = p.user_id
         where customer_id = v_cli and direction = (v_a ->> 'p_direction')::trip_direction and deleted_at is null;
        v_texto := 'Endereço de costume guardado: vale nos próximos agendamentos.';

      when 'instruir_cliente' then
        v_r := rpc_instruir_sobre_cliente(coalesce((v_a ->> 'p_customer_id')::uuid, p.alvo_id), v_a ->> 'p_texto',
                                          coalesce((v_a ->> 'p_substituir')::boolean, false), p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'Instrução guardada.');

      when 'ensinar' then
        v_r := rpc_ensinar_ao_bot(v_a ->> 'p_tipo', v_a ->> 'p_titulo', v_a ->> 'p_conteudo', p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'O bot aprendeu.');

      when 'ensinar_lugar' then
        v_r := rpc_ensinar_lugar(v_a ->> 'p_cidade', v_a ->> 'p_nome', v_a ->> 'p_bairro', p.user_id);
        perform public.fn_assistente_exige_sucesso(v_r);
        v_texto := coalesce(v_r ->> 'message', 'O bot aprendeu.');

      when 'resolver_pendencia' then
        update support_tickets set status = 'resolvida', resolved_at = now(), resolved_by = p.user_id
         where id = p.alvo_id and status = 'aberta';
        if not found then
          raise exception 'Pendência não encontrada ou já resolvida.' using errcode = 'P0001';
        end if;
        v_texto := 'Pendência resolvida.';

      when 'memoria_salvar' then
        v_r := rpc_memoria_salvar(p.user_id, v_a ->> 'p_conteudo', v_a ->> 'p_categoria', null, coalesce(v_a ->> 'p_escopo', 'pessoal'),
                                  coalesce((v_a ->> 'p_relevancia')::int, 3), nullif(v_a ->> 'p_expira_em', '')::timestamptz, 'conversa');
        perform public.fn_memoria_exige_sucesso(v_r);
        v_memo := jsonb_build_object('memoria_id', v_r ->> 'id', 'estado', v_r ->> 'estado');
        v_texto := case when v_r ->> 'estado' = 'revisao' then 'Memória guardada; por ser de risco crítico, espera a aprovação do admin.' else 'Memória guardada.' end;

      when 'memoria_corrigir' then
        v_r := rpc_memoria_salvar(p.user_id, v_a ->> 'p_conteudo', v_a ->> 'p_categoria', p.alvo_id, v_mem #>> '{item,escopo}',
                                  coalesce((v_a ->> 'p_relevancia')::int, 3), nullif(v_a ->> 'p_expira_em', '')::timestamptz, 'conversa');
        perform public.fn_memoria_exige_sucesso(v_r);
        v_memo := jsonb_build_object('memoria_id', p.alvo_id, 'estado', v_r ->> 'estado');
        v_texto := case when v_r ->> 'estado' = 'revisao' then 'Memória corrigida; por ser de risco crítico, espera a aprovação do admin.' else 'Memória corrigida.' end;

      when 'memoria_remover' then
        v_r := rpc_memoria_estado(p.user_id, p.alvo_id, 'removida');
        perform public.fn_memoria_exige_sucesso(v_r);
        v_memo := jsonb_build_object('memoria_id', p.alvo_id, 'estado', 'removida');
        v_texto := 'Memória removida (o texto foi apagado).';

      else
        raise exception 'Tipo de proposta desconhecido.' using errcode = 'P0001';
    end case;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    -- deadlock e falha de serialização não são falha da proposta: sobem, a transação inteira desfaz e a chamada pode repetir
    if v_state in ('40P01', '40001') then
      raise;
    end if;
    v_ok := false;
    v_res_id := null;
  end;

  -- 9) o resultado, gravado fora do sub-bloco (a falha não desfaz o registro dela)
  perform set_config('app.operacao_id', '', true);
  if v_ok then
    v_res_id := coalesce(v_res_id, p.reserva_id);
    v_ret := jsonb_build_object('success', true, 'codigo', 'CONCLUIDA', 'mensagem', v_texto, 'operacao_id', v_op.id,
                                'reserva_id', v_res_id, 'replay', false, 'antes', p.estado_original,
                                'depois', case when v_res_id is not null then public.fn_reserva_para_proposta(v_res_id) end) || coalesce(v_memo, '{}'::jsonb);
    update bot_operacoes set estado = 'concluida', reservation_id = coalesce(v_res_id, reservation_id), resultado = v_ret
     where id = v_op.id;
    update assistente_propostas
       set estado = 'concluida', resultado = v_ret, operacao_id = v_op.id, decidida_por = v_ator, decidida_em = now(), motivo = null
     where id = p.id;
  else
    -- erro curto e sem número comprido (telefone, documento)
    v_msg := left(regexp_replace(coalesce(v_msg, 'A operação falhou.'), '\d{8,}', '***', 'g'), 300);
    v_codigo := coalesce((regexp_match(v_msg, '^(RESERVA_DUPLICADA|PAGAMENTO_SEM_VALOR|MEMORIA_[A-Z_]+|LIMITE_DE_MEMORIAS|DADOS_PESSOAIS|CONTEUDO_INVALIDO|CATEGORIA_INVALIDA|VALIDADE_INVALIDA|TEMPORARIA_SEM_VALIDADE|SEM_PERMISSAO|SEM_IDENTIDADE|PARAMETRO_INVALIDO):'))[1], 'FALHOU');
    v_ret := jsonb_build_object('success', false, 'codigo', v_codigo, 'mensagem', v_msg, 'operacao_id', v_op.id,
                                'reserva_id', p.reserva_id, 'replay', false);
    update bot_operacoes set estado = 'falhou', erro = v_msg, resultado = v_ret where id = v_op.id;
    update assistente_propostas
       set estado = 'falhou', resultado = v_ret, operacao_id = v_op.id, decidida_por = v_ator, decidida_em = now(), motivo = left(v_msg, 400)
     where id = p.id;
  end if;
  return v_ret;
end;
$$;
revoke all on function public.rpc_assistente_decidir(uuid, text, uuid, numeric) from public, anon, authenticated;
grant execute on function public.rpc_assistente_decidir(uuid, text, uuid, numeric) to service_role;
