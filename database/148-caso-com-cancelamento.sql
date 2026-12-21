-- 148-caso-com-cancelamento.sql — issue #628 (atendente fase 1, tarefa 2)
--
-- O caso (bot_casos.esperado) passa a dizer também o que o certo era quando NÃO é criar viagem. Cada item
-- tem `acao` (sem ela = `criar`, o formato antigo, que continua valendo):
--   {"acao":"criar", ...viagem como na 142}
--   {"acao":"cancelar","trip_date":"AAAA-MM-DD","direction":"ida|volta","quantity":1}   (quantity opcional)
--   {"acao":"alterar","trip_date":"AAAA-MM-DD","direction":"ida|volta","muda":{"campo":"valor"}}
--   {"acao":"perguntar","motivo":"<por que o certo é perguntar ao cliente e não gravar>"}
-- Só a validação de rpc_caso_da_correcao muda (o resto é igual à 142); bot_casos.esperado já é jsonb.
-- Regra pura equivalente: supabase/functions/_shared/casoAcaoPura.ts.
-- NÃO cria casos: o roteiro dos 4 cancelamentos está em database/148-casos-de-cancelamento.md.

create or replace function public.rpc_caso_da_correcao(
  p_correcao uuid,
  p_esperado jsonb,
  p_mensagem_id bigint default null,
  p_pendente_ok boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  k bot_correcoes%rowtype;
  v_mid bigint := p_mensagem_id;
  o record;
  v_item jsonb;
  v_caso uuid;
  v_acao text;
begin
  -- admin no app; o Claude roda pelo SQL do dono (postgres) ou pela chave de serviço
  if not (coalesce(fn_has_role(array['admin']::user_role[]), false)
          or session_user = 'postgres'
          or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    return jsonb_build_object('success', false, 'message', 'Só o admin transforma correção em caso do bot.');
  end if;

  select * into k from bot_correcoes where id = p_correcao;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Correção não encontrada.');
  end if;
  if k.area <> 'leitura_agendado' then
    return jsonb_build_object('success', false, 'message', 'Só correção de leitura do Agendado vira caso.');
  end if;

  if p_esperado is null or jsonb_typeof(p_esperado) <> 'array' then
    return jsonb_build_object('success', false, 'message', 'O esperado é uma lista de viagens (use [] para nenhuma).');
  end if;
  for v_item in select e from jsonb_array_elements(p_esperado) e loop
    v_acao := coalesce(v_item ->> 'acao', 'criar'); -- sem acao = criar (formato antigo)
    if jsonb_typeof(v_item) <> 'object' or v_acao not in ('criar', 'cancelar', 'alterar', 'perguntar') then
      return jsonb_build_object('success', false, 'message', 'Item do esperado fora do formato: ' || left(v_item::text, 200));
    end if;
    if v_acao = 'perguntar' then
      if length(btrim(coalesce(v_item ->> 'motivo', ''))) = 0 then
        return jsonb_build_object('success', false, 'message', 'Item perguntar precisa de motivo.');
      end if;
      continue;
    end if;
    if coalesce(v_item ->> 'trip_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or coalesce(v_item ->> 'direction', '') not in ('ida', 'volta')
       or (v_acao = 'criar' and (coalesce(v_item ->> 'quantity', '') !~ '^\d{1,2}$' or (v_item ->> 'quantity')::int not between 1 and 60))
       or (v_acao = 'cancelar' and v_item ->> 'quantity' is not null
           and (v_item ->> 'quantity' !~ '^\d{1,2}$' or (v_item ->> 'quantity')::int not between 1 and 60))
       or (v_acao = 'alterar' and (jsonb_typeof(v_item -> 'muda') <> 'object' or v_item -> 'muda' = '{}'::jsonb))
       or coalesce(v_item ->> 'type', 'passagem') not in ('passagem', 'encomenda')
       or (v_item ->> 'route_point_code' is not null
           and not exists (select 1 from route_points rp where rp.code = v_item ->> 'route_point_code')) then
      return jsonb_build_object('success', false, 'message', 'Viagem do esperado fora do formato: ' || left(v_item::text, 200));
    end if;
    perform (v_item ->> 'trip_date')::date; -- data que não existe (31/02) para aqui com erro
  end loop;

  if v_mid is null and k.reserva_id is not null then
    select substring(r.whatsapp_source_message_id from '^cw-(\d+)-agendado-')::bigint into v_mid
      from reservations r where r.id = k.reserva_id;
  end if;
  if v_mid is null and k.telefone is not null then
    select ob.chatwoot_message_id into v_mid
      from bot_observations ob
      join whatsapp_conversations w on w.id = ob.conversation_id
     where w.telefone_variantes && fn_variantes_telefone(k.telefone)
       and ob.author = 'equipe' and ob.chatwoot_message_id is not null
       and ob.content ~* 'agendad' and ob.content ~ '[☑✅✔]' and ob.content !~ '\?\s*$'
       and ob.created_at < k.created_at
     order by ob.created_at desc
     limit 1;
  end if;
  if v_mid is null then
    return jsonb_build_object('success', false, 'message', 'Não achei a marca "Agendado" desta correção: informe p_mensagem_id.');
  end if;

  select ob.chatwoot_conversation_id cw, ob.conversation_id cid, ob.created_at em, w.phone
    into o
    from bot_observations ob
    join whatsapp_conversations w on w.id = ob.conversation_id
   where ob.chatwoot_message_id = v_mid
   order by ob.created_at
   limit 1;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Mensagem ' || v_mid || ' não está nas conversas.');
  end if;

  insert into bot_casos (chatwoot_conversation_id, conversation_id, mensagem_id, marca_em, telefone, esperado,
                         verificado, ativo, pendente_ok, origem, observacao)
  values (o.cw, o.cid, v_mid, o.em, o.phone, p_esperado, true, true, coalesce(p_pendente_ok, false), 'correcao',
          'correção ' || k.id)
  on conflict (mensagem_id) do update
     set esperado = excluded.esperado,
         verificado = true,
         ativo = true,
         pendente_ok = excluded.pendente_ok,
         observacao = concat_ws(' · ', bot_casos.observacao, excluded.observacao)
  returning id into v_caso;

  return jsonb_build_object('success', true, 'caso', v_caso, 'mensagem_id', v_mid);
end;
$function$;

revoke all on function public.rpc_caso_da_correcao(uuid, jsonb, bigint, boolean) from public, anon;
grant execute on function public.rpc_caso_da_correcao(uuid, jsonb, bigint, boolean) to authenticated, service_role;
