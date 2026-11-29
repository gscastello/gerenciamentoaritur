-- 142-casos-das-correcoes.sql — issue #546
--
-- O banco de casos do bot era circular: o caso automático (database/123, 03:00) grava como `esperado`
-- a reserva como ficou no dia seguinte, com `verificado = false`. Se ninguém consertou a reserva, o
-- erro do bot vira o esperado e a rodada dá "certo". A avaliação passa a provar só com casos
-- verificados (avaliacaoPura.resumoDaRodada), e cada correção de leitura registrada no Assistente
-- (`bot_correcoes`, área `leitura_agendado`) vira caso VERIFICADO com o esperado certo, por esta RPC.
--
-- O esperado vem preenchido à mão por quem corrige (o Claude na skill corrigir-bot, ou o admin), no
-- mesmo formato de `bot_casos.esperado` (fn_gerar_casos_bot), uma viagem por item:
--   [{"trip_date": "2026-11-28", "direction": "volta", "route_point_code": "pirapemas", "quantity": 1,
--     "type": "passagem", "pickup_neighborhood": null,
--     "pickup_detail": "<onde embarca, com a cidade>", "dropoff_location": "<onde desce, com a cidade>"}]
-- Obrigatórios: trip_date (AAAA-MM-DD), direction (ida|volta), quantity (1–60). route_point_code é um
-- `route_points.code` ou null; type é passagem|encomenda (padrão passagem). pickup_detail e
-- dropoff_location são opcionais, mas com eles a avaliação confere o LADO (São Luís × interior) do
-- embarque e do desembarque. `[]` = o certo era não lançar nada.
--
-- O caso é o da marca "Agendado ☑️" lida errado: `p_mensagem_id` (chatwoot_message_id da marca) ou,
-- sem ele, a marca que lançou a reserva da correção, ou a última marca da conversa do telefone antes
-- da correção. Se o caso automático da marca já existe, ele é SOBRESCRITO com o esperado certo.
-- Não muda reserva nem a correção (fechar a fila continua no passo 4 da skill).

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
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'trip_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or coalesce(v_item ->> 'direction', '') not in ('ida', 'volta')
       or coalesce(v_item ->> 'quantity', '') !~ '^\d{1,2}$'
       or (v_item ->> 'quantity')::int not between 1 and 60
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
