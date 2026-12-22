-- Teste 04b: no modo geral 'sombra' o banco recusa a gravação do Arion fora do piloto (migração 180).
do $$
declare v_conv uuid;
begin
  update settings set value = '{"mode":"sombra"}' where key = 'attendance_mode';
  insert into whatsapp_conversations (phone) values ('98900000033') returning id into v_conv;
  assert fn_bot_pode_agir(v_conv) is not null, 'modo geral sombra não é barrado por fn_bot_pode_agir';
  raise exception 'OK: modo sombra barrado pelo banco';
end $$;
