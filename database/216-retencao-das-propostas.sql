-- 216-retencao-das-propostas.sql — Arion (#841; prompt mestre §11): retenção de 30 dias para o texto sensível de TODA proposta do
-- assistente já decidida, igual à de assistente_conversas (202). Idempotente. NÃO aplicada em produção por este arquivo.
-- Requer 193 (proposta e gatilho de imutabilidade), 207 e 208 (apagamento controlado das propostas de memória), 213 (padrão do cron).
--
-- Problema: a proposta é imutável e nunca se apaga (193), e args/resumo guardam nome, telefone, endereço e texto livre do passageiro
-- por tempo indeterminado, enquanto a conversa que originou a proposta já é purgada em 30 dias.
-- Solução: o MESMO mecanismo da 208, estendido:
--   * fn_proposta_args_sensiveis(): lista única das chaves de args com dado pessoal ou texto livre.
--   * fn_propostas_apagar_texto_antigo(p_dias): para propostas decididas (qualquer estado menos 'aguardando') com mais de p_dias
--     (padrão 30, desde decidida_em), troca as chaves sensíveis de args por args.texto_apagado {em, sha256 do que foi apagado} e o
--     resumo por um texto fixo. Mantém tipo, usuário, estado, datas, ids, resultado e as chaves estruturais (datas, quantidade,
--     preço, sentido, código do ponto, ids). Propostas de memória passam pela função da 208 (não se duplica a regra delas).
--   * Gatilho de imutabilidade (193/208): ganha uma segunda exceção estreita, só sob o mesmo sinal local da transação, só para
--     esse recorte (args = args antigo sem as chaves sensíveis + texto_apagado; resumo fixo; o resto da linha idêntico).
--   * pg_cron diário às 03:50 (fora do pico; a purga das conversas roda 03:40), padrão da 213. Só o dono do banco executa.
-- Proposta 'aguardando' nunca é tocada. Idempotente: proposta já limpa (texto_apagado) não é limpa de novo.

-- ---------------------------------------------------------------------
-- 1) Chaves sensíveis (nome, telefone, endereço, texto livre)
-- ---------------------------------------------------------------------
create or replace function public.fn_proposta_args_sensiveis()
returns text[]
language sql immutable set search_path to 'public', 'pg_temp' as $$
  select array[
    'p_customer_name', 'p_customer_phone', 'p_customer_phone_secondary', 'p_nome', 'p_contact',
    'p_street', 'p_reference_point', 'p_pickup_neighborhood', 'p_pickup_detail', 'p_neighborhood', 'p_bairro', 'p_cidade', 'p_detail',
    'p_dropoff_location', 'p_dropoff_area', 'p_dropoff_detail', 'p_details', 'p_extra_data',
    'p_conteudo', 'p_titulo', 'p_texto', 'p_proof'
  ]::text[];
$$;
revoke all on function public.fn_proposta_args_sensiveis() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2) Gatilho de imutabilidade (corpo da 208 + a segunda exceção estreita)
-- ---------------------------------------------------------------------
create or replace function public.fn_proposta_confere_transicao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if old.estado <> 'aguardando' then
    if current_setting('app.apagar_texto_da_proposta', true) = 'on'
       and (to_jsonb(new) - 'args' - 'resumo') is not distinct from (to_jsonb(old) - 'args' - 'resumo')
       and not (old.args ? 'texto_apagado')
       and jsonb_typeof(new.args -> 'texto_apagado') = 'object' then
      -- 208: texto de proposta de memória já decidida
      if old.tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
         and (new.args - 'texto_apagado') is not distinct from (old.args - 'p_conteudo')
         and new.resumo = 'Texto da memória apagado.' then
        return new;
      end if;
      -- 216: retenção de 30 dias, qualquer tipo (nunca 'aguardando', já recusado acima)
      if (new.args - 'texto_apagado') is not distinct from (old.args - public.fn_proposta_args_sensiveis())
         and new.resumo = 'Texto apagado pela retenção.' then
        return new;
      end if;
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
-- 3) O apagamento por idade
-- ---------------------------------------------------------------------
create or replace function public.fn_propostas_apagar_texto_antigo(p_dias int default 30)
returns integer
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_n integer := 0;
  v_m integer;
  v_corte timestamptz := now() - make_interval(days => greatest(coalesce(p_dias, 30), 1));
  v_id uuid;
begin
  -- memória: a função da 208 (mesmo mecanismo, texto fixo próprio)
  for v_id in
    select id from assistente_propostas
     where estado <> 'aguardando' and tipo in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
       and not (args ? 'texto_apagado') and coalesce(decidida_em, criada_em) < v_corte
  loop
    v_n := v_n + public.fn_memoria_apagar_texto_das_propostas(v_id, null);
  end loop;
  -- demais tipos
  perform set_config('app.apagar_texto_da_proposta', 'on', true);
  update assistente_propostas p
     set args = (p.args - public.fn_proposta_args_sensiveis()) || jsonb_build_object('texto_apagado', jsonb_build_object(
           'em', now(),
           'sha256', encode(sha256(convert_to(p.resumo || (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)::text
                                                             from jsonb_each(p.args) e where e.key = any (public.fn_proposta_args_sensiveis())), 'UTF8')), 'hex'))),
         resumo = 'Texto apagado pela retenção.'
   where p.estado <> 'aguardando'
     and p.tipo not in ('memoria_salvar', 'memoria_corrigir', 'memoria_remover')
     and not (p.args ? 'texto_apagado')
     and coalesce(p.decidida_em, p.criada_em) < v_corte;
  get diagnostics v_m = row_count;
  perform set_config('app.apagar_texto_da_proposta', '', true);
  return v_n + v_m;
end;
$$;
revoke all on function public.fn_propostas_apagar_texto_antigo(int) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4) Agendamento diário (padrão da 213)
-- ---------------------------------------------------------------------
do $$
begin
  perform cron.unschedule('assistente-propostas-retencao') where exists (select 1 from cron.job where jobname = 'assistente-propostas-retencao');
  perform cron.schedule('assistente-propostas-retencao', '50 3 * * *', $job$ select public.fn_propostas_apagar_texto_antigo(30) $job$);
end $$;
