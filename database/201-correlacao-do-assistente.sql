-- 201-correlacao-do-assistente.sql — Arion, Fase 2 (#841), passo 2.3: correlação ponta a ponta do Assistente
--
-- A proposta (193) e a operação (bot_operacoes) já levam correlation_id; o audit_logs chega a ele pela operacao_id (195).
-- Faltava o gasto de IA: assistente_uso ganha correlation_id (nulo: linhas antigas e pedidos sem proposta), e
-- rpc_assistente_historico devolve ao próprio usuário, por correlation_id, proposta + operação + resultado + gasto, para o
-- histórico visual da Fase 3.
-- Decisão: rpc_operacao_registrar (159, usada pelo Arion) NÃO ganha p_correlation_id. Mudar a assinatura criaria uma segunda
-- função com o mesmo nome (a chamada por nome do PostgREST fica ambígua) e o Arion não tem correlação no contrato (Registro em
-- operacaoRegistro.ts). A correlação das operações do Assistente já é gravada pelo executor (196).
-- Aditiva e idempotente.

alter table public.assistente_uso add column if not exists correlation_id uuid;
create index if not exists idx_assistente_uso_correlacao on public.assistente_uso (correlation_id) where correlation_id is not null;

-- Só service_role (as Edge Functions já verificaram o JWT ou a chave de voz). Só o PRÓPRIO usuário: o filtro é user_id = ator
-- verificado (fn_ator_efetivo, como na 196); admin também só vê o seu. Privacidade (seção 11): sem telefone, nome ou args; o
-- resumo é o texto do cartão (193: sem telefone); o resultado sai por lista fechada de campos (sem a reserva); o audit_logs
-- entra só como contagem. Limite: 1 a 50 propostas (padrão 20), logo no máximo 50 grupos.
create or replace function public.rpc_assistente_historico(p_actor uuid, p_limite int default 20)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_lim  int  := least(greatest(coalesce(p_limite, 20), 1), 50);
  v_grupos jsonb;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'mensagem', 'Quem pediu não foi identificado.');
  end if;
  with ps as (
    select * from assistente_propostas where user_id = v_ator order by criada_em desc, id limit v_lim
  ), itens as (
    select p.correlation_id, p.criada_em,
           jsonb_build_object(
             'proposta_id', p.id, 'tipo', p.tipo, 'estado', p.estado, 'origem', p.origem, 'resumo', p.resumo,
             'motivo', left(p.motivo, 200), 'criada_em', p.criada_em, 'decidida_em', p.decidida_em,
             'resultado', jsonb_strip_nulls(jsonb_build_object(
                'success', p.resultado -> 'success', 'codigo', p.resultado -> 'codigo', 'replay', p.resultado -> 'replay')),
             'operacao', case when o.id is null then null else jsonb_build_object(
                'id', o.id, 'acao', o.acao, 'estado', o.estado, 'criado_em', o.criado_em,
                'alteracoes_auditadas', (select count(*) from audit_logs a where a.operacao_id = o.id)) end
           ) as proposta
      from ps p left join bot_operacoes o on o.id = p.operacao_id and o.proposta_id = p.id
  ), grupos as (
    select i.correlation_id, max(i.criada_em) as ultima, jsonb_agg(i.proposta order by i.criada_em) as propostas
      from itens i group by i.correlation_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'correlation_id', g.correlation_id, 'ultima_em', g.ultima, 'propostas', g.propostas,
           'uso', (select jsonb_build_object('pedidos', count(*), 'entrada', coalesce(sum(u.entrada), 0),
                                              'saida', coalesce(sum(u.saida), 0), 'custo_usd', coalesce(sum(u.custo_usd), 0))
                     from assistente_uso u where u.user_id = v_ator and u.correlation_id = g.correlation_id)
         ) order by g.ultima desc), '[]'::jsonb)
    into v_grupos from grupos g;
  return jsonb_build_object('success', true, 'limite', v_lim, 'grupos', v_grupos);
end;
$$;
revoke all on function public.rpc_assistente_historico(uuid, int) from public, anon, authenticated;
grant execute on function public.rpc_assistente_historico(uuid, int) to service_role;
