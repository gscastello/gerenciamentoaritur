-- 220-corretor-perguntar.sql — Corretor automático de reservas (#841), parte 4: a pergunta ao cliente
-- NÃO aplicada em produção. Projeto: docs/arion-evolucao/corretor-automatico.md (§3.3 item 8, §4.2). Requer a 217, a 218 e a 211.
--
--   * fn_corretor_perguntar(p_token, p_reservation_id, p_versao, p_pergunta_codigo, p_correlation_id): grava a decisão
--     acao='perguntar' (idempotente pela chave reserva+versão+código) e, fora da sombra, a tarefa 'comunicacao' aguardando liberação
--     (mesma chave 'corretor-aviso:<decisão>' do aviso: fn_corretor_aviso_resolver conta o desfecho). NÃO envia nada ao cliente.
--   * Recusa se a reserva já foi perguntada (JA_PERGUNTADO: uma pergunta por reserva, qualquer código), reserva mudada, encomenda,
--     reserva inativa, viagem que saiu, corretor desligado e a trava da conversa (equipe atendendo, conversa ativa, transferida).
--   * Sombra (modo <> 'aplicar' ou piloto fora): a decisão fica com estado 'sombra' e o código em achados.codigo_sombra, para NÃO
--     entrar em ja_perguntado (fn_corretor_fila lê achados.codigo) nem bloquear a pergunta real depois.
--   * settings.corretor ganha aviso_liberado e pergunta_liberada = false só onde a chave não existe (o que o dono já pôs fica).
-- Códigos de recusa: DADOS_INVALIDOS, DESLIGADO, RESERVA_NAO_ENCONTRADA, RESERVA_MUDOU, ENCOMENDA, RESERVA_INATIVA, VIAGEM_JA_SAIU,
--   JA_PERGUNTADO, EQUIPE_ATENDENDO, CONVERSA_ATIVA, TRANSFERIDA, SEM_CONVERSA. Aditiva e idempotente.

update public.settings
   set value = jsonb_build_object('aviso_liberado', false, 'pergunta_liberada', false) || value
 where key = 'corretor';

create or replace function public.fn_corretor_perguntar(
  p_token text, p_reservation_id uuid, p_versao timestamptz, p_pergunta_codigo text, p_correlation_id uuid default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_cfg jsonb := fn_corretor_cfg();
  v_codigos constant text[] := array['qual_viagem', 'onde_embarca', 'cidade', 'sem_sentido', 'sem_data', 'quantidade'];
  r reservations%rowtype; v_trip trips%rowtype; v_chave text; v_ex corretor_decisoes; v_id uuid; v_conv uuid;
  v_pode jsonb; v_sombra boolean := false;
begin
  if not public.fn_rotina_autorizada('corretor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  if p_versao is null or p_pergunta_codigo is null or p_pergunta_codigo <> all (v_codigos) then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'DADOS_INVALIDOS');
  end if;
  if not coalesce((v_cfg ->> 'ligado')::boolean, true) then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'DESLIGADO');
  end if;
  select * into r from reservations where id = p_reservation_id and deleted_at is null for update;
  if not found then return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'RESERVA_NAO_ENCONTRADA'); end if;

  v_chave := 'corretor:' || r.id || ':' || floor(extract(epoch from p_versao) * 1000000)::bigint
             || ':' || md5('perguntar' || p_pergunta_codigo);
  select * into v_ex from corretor_decisoes where chave = v_chave;
  if found and v_ex.estado = 'perguntada' then
    return jsonb_build_object('success', true, 'estado', 'perguntada', 'codigo', 'REPLAY', 'decisao_id', v_ex.id, 'replay', true);
  end if;
  if found then v_id := v_ex.id; end if;

  if r.updated_at is distinct from p_versao then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'RESERVA_MUDOU');
  end if;
  if r.type is distinct from 'passagem' then return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'ENCOMENDA'); end if;
  if r.status not in ('confirmada', 'pendente', 'espera') then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'RESERVA_INATIVA');
  end if;
  select * into v_trip from trips where id = r.trip_id;
  if not fn_corretor_viagem_aberta(v_trip.trip_date, v_trip.direction) then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'VIAGEM_JA_SAIU');
  end if;
  if exists (select 1 from corretor_decisoes d where d.reservation_id = r.id and d.acao = 'perguntar' and d.estado = 'perguntada') then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', 'JA_PERGUNTADO');
  end if;

  select w.id into v_conv from whatsapp_conversations w
   where w.deleted_at is null and w.telefone_variantes && fn_variantes_telefone((select phone from customers where id = r.customer_id))
   order by w.last_inbound_at desc nulls last limit 1;
  v_pode := fn_corretor_pode_agir(v_conv, r.id, '{}'::text[], null);
  if v_pode ->> 'acao' in ('esperar', 'registrar') then
    return jsonb_build_object('success', false, 'estado', 'recusada', 'codigo', v_pode ->> 'codigo', 'acao', v_pode ->> 'acao');
  end if;
  v_sombra := coalesce(v_cfg ->> 'modo', 'sombra') <> 'aplicar' or v_pode ->> 'acao' = 'sombra';

  if v_sombra then
    insert into corretor_decisoes (id, chave, reservation_id, customer_id, conversation_id, acao, estado, versao, achados, correlation_id)
    values (coalesce(v_id, gen_random_uuid()), v_chave, r.id, r.customer_id, v_conv, 'perguntar', 'sombra', p_versao,
            jsonb_build_object('codigo_sombra', p_pergunta_codigo), p_correlation_id)
    on conflict (chave) do nothing
    returning id into v_id;
    return jsonb_build_object('success', true, 'estado', 'sombra', 'codigo', 'SOMBRA', 'decisao_id', coalesce(v_id, (select id from corretor_decisoes where chave = v_chave)), 'replay', false);
  end if;

  insert into corretor_decisoes (id, chave, reservation_id, customer_id, conversation_id, acao, estado, versao, achados, aviso, correlation_id)
  values (coalesce(v_id, gen_random_uuid()), v_chave, r.id, r.customer_id, v_conv, 'perguntar', 'perguntada', p_versao,
          jsonb_build_object('codigo', p_pergunta_codigo), 'pendente', p_correlation_id)
  on conflict (chave) do update
    set estado = 'perguntada', achados = excluded.achados, aviso = 'pendente', criada_em = now(), correlation_id = excluded.correlation_id
  returning id into v_id;
  -- só a tarefa, aguardando liberação (nada é enviado daqui)
  insert into bot_tarefas (tipo, chave, descricao, responsavel, prioridade, estado, dados)
  values ('comunicacao', 'corretor-aviso:' || v_id, 'Perguntar ao cliente para confirmar a reserva (aguarda liberação do dono).', 'bot', 1,
          'aguardando_humano', jsonb_build_object('decisao_id', v_id, 'reservation_id', r.id, 'motivo', 'pergunta_do_corretor', 'codigo', p_pergunta_codigo))
  on conflict (tipo, chave) do nothing;
  return jsonb_build_object('success', true, 'estado', 'perguntada', 'codigo', 'PERGUNTADA', 'decisao_id', v_id, 'replay', false);
end $$;
revoke all on function public.fn_corretor_perguntar(text, uuid, timestamptz, text, uuid) from public;
grant execute on function public.fn_corretor_perguntar(text, uuid, timestamptz, text, uuid) to anon, authenticated, service_role;
