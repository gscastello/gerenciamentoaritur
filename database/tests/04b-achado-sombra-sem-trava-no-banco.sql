-- Teste 04b: ACHADO (defesa em profundidade, NÃO corrigido aqui: é produção).
-- O modo geral hoje em produção é 'sombra' (settings.attendance_mode = {"mode":"sombra"}), mas
-- fn_effective_attendance_mode só trata 'manual' como humano, então fn_bot_pode_agir devolve NULL (pode agir) em sombra.
-- A recusa em sombra vive só no TS (a 156 diz isso). Este teste FALHA hoje com 'ACHADO: ...'; passa se o banco passar a recusar.
do $$
declare v_conv uuid;
begin
  update settings set value = '{"mode":"sombra"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000033') returning id into v_conv;
  assert fn_bot_pode_agir(v_conv) is not null, 'ACHADO: modo geral sombra não é barrado por fn_bot_pode_agir (a trava no banco deixa gravar)';
  raise exception 'OK: modo sombra barrado pelo banco';
end $$;
