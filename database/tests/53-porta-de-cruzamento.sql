-- Teste 53: porta de cruzamento da cidade da Volta (237, #841). Falha contra a 236 (nada existe) e passa na 237.
-- Dados sintéticos (telefones 989000053xx, viagens em 2099, "Rua Sintetica Porta"); o raise final desfaz tudo.
-- Os casos entre CASOS-INICIO e CASOS-FIM são lidos também pelo teste Deno do espelho (portaDeCruzamentoPura.test.ts):
-- mudar um lado sem o outro quebra o outro teste.
do $$
declare
  v_casos jsonb := regexp_replace($casos$
-- CASOS-INICIO
[
 {"nome":"rua 23x0 na outra cidade e costume contra (caso 4ae9f03a)","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":23,"cantanhede":0},"costume":{"pirapemas":4,"cantanhede":0}},"prova":{"cliente_disse":false},"veredito":"discorda","bot_pode_gravar":false},
 {"nome":"cliente disse, mas a evidência contra é forte: confirma antes","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":23,"cantanhede":0}},"prova":{"cliente_disse":true},"veredito":"discorda","bot_pode_gravar":false},
 {"nome":"cliente disse com evidência contra fraca: grava","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":3,"cantanhede":0}},"prova":{"cliente_disse":true},"veredito":"discorda","bot_pode_gravar":true},
 {"nome":"lugar concorda 3x0","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":0,"cantanhede":3}},"prova":{},"veredito":"concorda","bot_pode_gravar":true},
 {"nome":"lugar com um voto só é fraco","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":0,"cantanhede":1}},"prova":{},"veredito":"sem_evidencia","bot_pode_gravar":false},
 {"nome":"nada: sem evidência","escolhida":"pirapemas","evid":{},"prova":{},"veredito":"sem_evidencia","bot_pode_gravar":false},
 {"nome":"nada, mas o cliente disse","escolhida":"pirapemas","evid":{},"prova":{"cliente_disse":true},"veredito":"sem_evidencia","bot_pode_gravar":true},
 {"nome":"lugar 5x2 é ambíguo","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":2,"cantanhede":5}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"lugar ambíguo pendendo para a escolhida + costume concorda","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":2,"cantanhede":5},"costume":{"pirapemas":0,"cantanhede":2}},"prova":{},"veredito":"concorda","bot_pode_gravar":true},
 {"nome":"lugar ambíguo pendendo para a outra + costume concorda","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":5,"cantanhede":2},"costume":{"pirapemas":0,"cantanhede":2}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"lugar discorda e costume concorda vira ambíguo","escolhida":"cantanhede","evid":{"lugares":{"pirapemas":6,"cantanhede":0},"costume":{"pirapemas":0,"cantanhede":3}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"costume do cadastro contra","escolhida":"cantanhede","evid":{"cadastro":"pirapemas"},"prova":{},"veredito":"discorda","bot_pode_gravar":false},
 {"nome":"costume do cadastro vence o histórico","escolhida":"cantanhede","evid":{"cadastro":"cantanhede","costume":{"pirapemas":5,"cantanhede":0}},"prova":{},"veredito":"concorda","bot_pode_gravar":true},
 {"nome":"rua dividida 9x10 (caso fe51dc9e)","escolhida":"pirapemas","evid":{"lugares":{"pirapemas":9,"cantanhede":10}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"costume 1x1 é ambíguo","escolhida":"pirapemas","evid":{"costume":{"pirapemas":1,"cantanhede":1}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"lugar 1x1 é ambíguo","escolhida":"pirapemas","evid":{"lugares":{"pirapemas":1,"cantanhede":1}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"lugar 0x1 é ambíguo","escolhida":"pirapemas","evid":{"lugares":{"pirapemas":0,"cantanhede":1}},"prova":{},"veredito":"ambiguo","bot_pode_gravar":false},
 {"nome":"lugar 9x3 concorda","escolhida":"pirapemas","evid":{"lugares":{"pirapemas":9,"cantanhede":3}},"prova":{},"veredito":"concorda","bot_pode_gravar":true},
 {"nome":"costume 3x1 concorda","escolhida":"pirapemas","evid":{"costume":{"pirapemas":3,"cantanhede":1}},"prova":{},"veredito":"concorda","bot_pode_gravar":true},
 {"nome":"cidade fora da regra","escolhida":"busca","evid":{"lugares":{"pirapemas":5}},"prova":{"cliente_disse":true},"veredito":"sem_evidencia","bot_pode_gravar":false}
]
-- CASOS-FIM
$casos$, '--[^\n]*', '', 'g')::jsonb;
  -- funções que escrevem em reservations/reservation_passengers. Função nova que escreve obriga a atualizar a lista E a
  -- conferir que ela passa pela porta (todas passam: a porta é o gatilho da tabela). Espelhada em portaCaminhos.json.
  v_escritoras text[] := array[
-- ESCRITORAS-INICIO
'fn_registrar_presenca',
'fn_sync_reservation_quantity',
'rpc_baixa_por_comprovante',
'rpc_cancel_reservation',
'rpc_confirm_reservation',
'rpc_create_reservation',
'rpc_edit_reservation',
'rpc_juntar_cadastros',
'rpc_move_reservation',
'rpc_reorder_dropoff',
'rpc_reorder_pickup',
'rpc_restore_reservation',
'rpc_set_dropoff',
'rpc_set_passengers_status',
'rpc_set_pickup_transport',
'rpc_set_pickup_transport_many',
'rpc_set_reservation_extra'
-- ESCRITORAS-FIM
  ];
  -- funções que chamam uma escritora (um nível): são as RPCs que os motores usam (rpc_bot_*, Assistente, corretor…)
  v_chamadoras text[] := array[
-- CHAMADORAS-INICIO
'fn_corretor_corrigir',
'fn_corretor_desfazer_core',
'rpc_assistente_decidir',
'rpc_bot_alterar_reserva',
'rpc_bot_cancelar_reserva',
'rpc_bot_criar_reserva'
-- CHAMADORAS-FIM
  ];
  c jsonb; v jsonb; v_lista text[];
  v_admin uuid := (select id from users where role = 'admin' and active and deleted_at is null order by created_at limit 1);
  v_bot uuid; v_veic uuid := (select id from vehicles where is_default and active and deleted_at is null limit 1);
  v_trip uuid; v_ida uuid; v_pira uuid; v_cant uuid; v_ida_pt uuid;
  v_cx uuid; v_cn uuid; v_c3 uuid; v_conv uuid; v_msg_in uuid; v_msg_out uuid; v_r uuid; v_r2 uuid; v_d porta_cruzamento_decisoes;
  v_err text; v_det text; v_n int;
  v_rua text := 'Rua Sintetica Porta Cruzamento';
begin
  -- 1) a regra pura: todos os casos
  for c in select * from jsonb_array_elements(v_casos) loop
    v := fn_veredito_da_cidade(c -> 'evid', c ->> 'escolhida', c -> 'prova');
    assert v ->> 'veredito' = c ->> 'veredito' and (v ->> 'bot_pode_gravar')::boolean = (c ->> 'bot_pode_gravar')::boolean,
      '1: caso "' || (c ->> 'nome') || '": ' || v::text;
  end loop;
  assert (select provolatile from pg_proc where oid = 'public.fn_veredito_da_cidade(jsonb,text,jsonb)'::regprocedure) = 'i', '1: pura (immutable)';

  -- 2) contrato: o gatilho existe, ligado, BEFORE, por linha, nas colunas certas
  assert exists (select 1 from pg_trigger where tgrelid = 'public.reservations'::regclass and tgname = 'trg_1_porta_de_cruzamento'
                   and tgenabled = 'O' and (tgtype & 1) = 1 and (tgtype & 2) = 2 and (tgtype & 4) = 4 and (tgtype & 16) = 16), '2: gatilho BEFORE INSERT/UPDATE ligado';
  select array_agg(a.attname::text order by a.attname) into v_lista
  from pg_trigger t join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any(t.tgattr::int2[])
  where t.tgrelid = 'public.reservations'::regclass and t.tgname = 'trg_1_porta_de_cruzamento';
  assert v_lista @> array['extra_data', 'pickup_detail', 'reference_point', 'route_point_id', 'status', 'street', 'trip_id'], '2: colunas: ' || coalesce(v_lista::text, 'nenhuma');
  -- nenhuma função desliga gatilho
  select array_agg(p.proname::text) into v_lista from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosrc ~* '(session_replication_role|disable\s+trigger|replication_role)';
  assert v_lista is null, '2: função que desliga gatilho: ' || coalesce(v_lista::text, '');
  -- a lista de funções que escrevem em reservas é a fixa
  select array_agg(distinct p.proname::text order by p.proname::text) into v_lista from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?(reservations|reservation_passengers)\M';
  assert v_lista = (select array_agg(x order by x) from unnest(v_escritoras) x), '2: funções que escrevem em reservas mudaram: ' || v_lista::text;
  select array_agg(distinct p.proname::text order by p.proname::text) into v_lista from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname <> all (v_escritoras)
    and p.prosrc ~* ('\m(' || array_to_string(v_escritoras, '|') || ')\s*\(');
  assert v_lista = (select array_agg(x order by x) from unnest(v_chamadoras) x), '2: funções que chamam as escritoras mudaram: ' || v_lista::text;

  -- 3) permissões
  assert not has_table_privilege('anon', 'public.porta_cruzamento_decisoes', 'select')
     and not has_table_privilege('authenticated', 'public.porta_cruzamento_decisoes', 'insert')
     and not has_table_privilege('service_role', 'public.porta_cruzamento_decisoes', 'insert')
     and (select relrowsecurity from pg_class where oid = 'public.porta_cruzamento_decisoes'::regclass), '3: tabela sem grant e com RLS';
  assert not has_function_privilege('anon', 'public.fn_evidencias_da_cidade(text,uuid,uuid,timestamptz)', 'execute')
     and not has_function_privilege('authenticated', 'public.fn_prova_do_cliente(uuid,jsonb,text)', 'execute')
     and not has_function_privilege('anon', 'public.fn_veredito_da_cidade(jsonb,text,jsonb)', 'execute'), '3: funções sem anon';
  assert (select value ->> 'modo' from settings where key = 'porta_cruzamento') = 'sombra', '3: começa em sombra';

  -- 4) dados sintéticos
  v_bot := (select id from users where name = 'Bot WhatsApp' order by created_at limit 1);
  if v_bot is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-53bot@example.invalid') returning id into v_bot;
    insert into users (id, name, role) values (v_bot, 'Bot WhatsApp', 'atendente') on conflict (id) do update set name = 'Bot WhatsApp', role = 'atendente';
  end if;
  if v_admin is null then
    insert into auth.users (id, email) values (gen_random_uuid(), 'teste-53adm@example.invalid') returning id into v_admin;
    insert into users (id, name, role) values (v_admin, 'Teste Sintetico Admin', 'admin') on conflict (id) do update set role = 'admin';
  end if;
  v_pira := (select id from route_points where direction = 'volta' and code = 'pirapemas' and deleted_at is null);
  v_cant := (select id from route_points where direction = 'volta' and code = 'cantanhede' and deleted_at is null);
  v_ida_pt := (select id from route_points where direction = 'ida' and deleted_at is null order by display_order limit 1);
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-01', 'volta', v_veic, 60, 'agendada', now()) returning id into v_trip;
  insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at)
    values ('2099-07-01', 'ida', v_veic, 60, 'agendada', now()) returning id into v_ida;
  insert into customers (name, phone, created_by) values ('Teste Sintetico Porta X', '98900005301', v_admin) returning id into v_cx;
  insert into customers (name, phone, created_by) values ('Teste Sintetico Porta N', '98900005302', v_admin) returning id into v_cn;
  insert into customers (name, phone, created_by) values ('Teste Sintetico Porta Nova', '98900005303', v_admin) returning id into v_c3;
  update settings set value = '{"modo":"sombra","categorias":{"cidade_volta":"sombra"}}' where key = 'porta_cruzamento';

  -- 3 votos assentados (pessoa) em Pirapemas; 2 do bot em Cantanhede que NÃO votam
  for i in 1..3 loop
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by)
      values (v_trip, v_cx, v_pira, 'passagem', 'confirmada', 1, v_rua, v_admin) returning id into v_r2;
  end loop;
  for i in 1..2 loop
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
      values (v_trip, v_cx, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}');
  end loop;

  -- 5) SOMBRA: o bot grava Cantanhede contra a rua; a porta registra "discorda / barraria" e NÃO barra
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}') returning id into v_r;
  select * into v_d from porta_cruzamento_decisoes where reservation_id = v_r order by id desc limit 1;
  assert v_d.veredito = 'discorda' and v_d.barraria and v_d.modo = 'sombra' and v_d.ator_tipo = 'bot' and v_d.escolhida = 'cantanhede',
    '5: sombra registra discorda: ' || row_to_json(v_d)::text;
  assert (v_d.evidencias #>> '{lugares,pirapemas}')::int = 3 and (v_d.evidencias #>> '{lugares,cantanhede}')::int = 0,
    '5: só voto assentado conta (os 2 do bot ficam fora): ' || v_d.evidencias::text;
  assert exists (select 1 from reservations where id = v_r and deleted_at is null), '5: a reserva foi gravada';
  -- a própria reserva fora da conta: uma das 3 de Pirapemas, alterada, vê só as outras 2
  select id into v_r2 from reservations where customer_id = v_cx and route_point_id = v_pira order by created_at limit 1;
  update reservations set reference_point = 'xyzsintetico', updated_by = v_admin where id = v_r2;
  select * into v_d from porta_cruzamento_decisoes where reservation_id = v_r2 and operacao = 'UPDATE';
  assert (v_d.evidencias #>> '{lugares,pirapemas}')::int = 2 and v_d.veredito = 'concorda' and not v_d.barraria,
    '5: deixa-um-fora: ' || row_to_json(v_d)::text;
  -- a pessoa também fica registrada (barraria sem o aceite)
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_admin) returning id into v_r2;
  select * into v_d from porta_cruzamento_decisoes where reservation_id = v_r2;
  assert v_d.ator_tipo = 'pessoa' and v_d.veredito = 'discorda' and v_d.barraria, '5: pessoa: ' || row_to_json(v_d)::text;
  -- Ida e mudança só de extra_data não passam pela conta
  select count(*) into v_n from porta_cruzamento_decisoes;
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, created_by)
    values (v_ida, v_cn, v_ida_pt, 'passagem', 'confirmada', 1, v_admin);
  update reservations set extra_data = extra_data || '{"nota":"x"}' where id = v_r;
  assert (select count(*) from porta_cruzamento_decisoes) = v_n, '5: Ida e só extra_data não geram decisão';

  -- 6) APLICAR (modo e categoria): o bot não grava contra a evidência
  update settings set value = '{"modo":"aplicar","categorias":{"cidade_volta":"aplicar"}}' where key = 'porta_cruzamento';
  v_err := null;
  begin
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
      values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}');
  exception when others then get stacked diagnostics v_err = message_text, v_det = pg_exception_detail;
  end;
  assert v_err like 'PORTA_CRUZAMENTO%' and (v_det::jsonb ->> 'quem') = 'bot' and (v_det::jsonb -> 'opcoes') ? 'pirapemas'
     and (v_det::jsonb ->> 'veredito') = 'ambiguo', '6: bot barrado (rua 3x1 contra, costume 1x0 a favor = ambíguo) com as opções: ' || coalesce(v_err, 'passou') || ' ' || coalesce(v_det, '');
  -- alteração do bot que muda o endereço de uma reserva contra a evidência também para
  v_err := null;
  begin update reservations set reference_point = 'na praca', updated_by = v_bot where id = v_r;
  exception when others then v_err := sqlerrm; end;
  assert v_err like 'PORTA_CRUZAMENTO%', '6: alteração do bot barrada: ' || coalesce(v_err, 'passou');
  -- concorda passa
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cx, v_pira, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}') returning id into v_r2;
  assert exists (select 1 from porta_cruzamento_decisoes where reservation_id = v_r2 and veredito = 'concorda' and modo = 'aplicar'), '6: concorda grava';
  -- sem evidência (cliente novo, lugar desconhecido): o bot pergunta (barra); a pessoa grava sem aviso
  v_err := null;
  begin
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
      values (v_trip, v_c3, v_cant, 'passagem', 'confirmada', 1, 'Travessa Inexistente Sintetica', v_bot, '{"origem":"agendado_equipe"}');
  exception when others then v_err := sqlerrm; end;
  assert v_err like 'PORTA_CRUZAMENTO%', '6: sem evidência o bot pergunta: ' || coalesce(v_err, 'passou');
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by)
    values (v_trip, v_c3, v_cant, 'passagem', 'confirmada', 1, 'Travessa Inexistente Sintetica', v_admin);

  -- 7) a pessoa: discorda barra sem o aceite; com cruzamento_aceito grava
  v_err := null;
  begin
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by)
      values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_admin);
  exception when others then get stacked diagnostics v_err = message_text, v_det = pg_exception_detail;
  end;
  assert v_err like 'PORTA_CRUZAMENTO%' and (v_det::jsonb ->> 'quem') = 'pessoa', '7: pessoa sem aceite: ' || coalesce(v_err, 'passou');
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_admin, '{"cruzamento_aceito":true}') returning id into v_r2;
  select * into v_d from porta_cruzamento_decisoes where reservation_id = v_r2;
  assert v_d.aceito and not v_d.barraria and v_d.veredito = 'ambiguo', '7: pessoa com aceite: ' || row_to_json(v_d)::text;
  -- o bot não se libera com o aceite (só pessoa)
  v_err := null;
  begin
    insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
      values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe","cruzamento_aceito":true}');
  exception when others then v_err := sqlerrm; end;
  assert v_err like 'PORTA_CRUZAMENTO%', '7: aceite não vale para o bot: ' || coalesce(v_err, 'passou');

  -- 8) "cliente disse": só com citação literal numa mensagem DO CLIENTE (inbound) do mesmo telefone
  insert into whatsapp_conversations (phone) values ('98900005302') returning id into v_conv;
  insert into whatsapp_messages (conversation_id, direction, content) values (v_conv, 'inbound', '{"content":"eu fico em Cantanhede, na rua sintetica"}') returning id into v_msg_in;
  insert into whatsapp_messages (conversation_id, direction, content) values (v_conv, 'outbound', '{"content":"seu embarque é em Cantanhede?"}') returning id into v_msg_out;
  assert (fn_prova_do_cliente(v_cn, jsonb_build_object('msg', v_msg_in, 'trecho', 'fico em Cantanhede'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: citação válida';
  assert not (fn_prova_do_cliente(v_cn, jsonb_build_object('msg', v_msg_out, 'trecho', 'em Cantanhede'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: fala do bot não vale';
  assert not (fn_prova_do_cliente(v_cn, jsonb_build_object('msg', v_msg_in, 'trecho', 'moro em Cantanhede'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: trecho que não está na mensagem';
  assert not (fn_prova_do_cliente(v_cn, jsonb_build_object('msg', v_msg_in, 'trecho', 'na rua sintetica'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: trecho sem a cidade';
  assert not (fn_prova_do_cliente(v_cx, jsonb_build_object('msg', v_msg_in, 'trecho', 'fico em Cantanhede'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: mensagem de outro cliente';
  assert not (fn_prova_do_cliente(v_cn, jsonb_build_object('msg', 'nao-e-uuid', 'trecho', 'Cantanhede'), 'cantanhede') ->> 'cliente_disse')::boolean, '8: id inválido';
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot,
            jsonb_build_object('origem', 'agendado_equipe', 'cruzamento_prova', jsonb_build_object('msg', v_msg_in, 'trecho', 'fico em Cantanhede')))
    returning id into v_r2;
  select * into v_d from porta_cruzamento_decisoes where reservation_id = v_r2;
  assert v_d.cliente_disse and not v_d.barraria, '8: bot com citação grava (evidência contra fraca): ' || row_to_json(v_d)::text;

  -- 9) freio por categoria e configuração ausente: nada barra
  update settings set value = '{"modo":"aplicar","categorias":{"cidade_volta":"sombra"}}' where key = 'porta_cruzamento';
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}') returning id into v_r2;
  assert (select barraria and modo = 'aplicar' from porta_cruzamento_decisoes where reservation_id = v_r2), '9: categoria em sombra não barra';
  update settings set value = '{"modo":"sombra","categorias":{"cidade_volta":"aplicar"}}' where key = 'porta_cruzamento';
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}');
  update settings set value = '{"modo":"aplicar","categorias":{"cidade_volta":"desligada"}}' where key = 'porta_cruzamento';
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}') returning id into v_r2;
  assert not exists (select 1 from porta_cruzamento_decisoes where reservation_id = v_r2), '9: categoria desligada não registra';
  delete from settings where key = 'porta_cruzamento';
  insert into reservations (trip_id, customer_id, route_point_id, type, status, quantity, street, created_by, extra_data)
    values (v_trip, v_cn, v_cant, 'passagem', 'confirmada', 1, v_rua, v_bot, '{"origem":"agendado_equipe"}') returning id into v_r2;
  assert (select modo = 'sombra' and barraria from porta_cruzamento_decisoes where reservation_id = v_r2), '9: sem configuração = sombra';

  raise exception 'OK: porta de cruzamento (regra pura, evidência assentada, citação conferida, sombra registra sem barrar, aplicar barra o bot, pessoa com aceite, freio)';
end $$;
