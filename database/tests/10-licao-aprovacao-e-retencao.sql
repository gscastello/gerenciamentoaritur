-- Teste 10 (migração 176): lição de operação/situação só vale aprovada; retenção de 180 dias anonimiza.
-- Termina sempre em raise exception, para não gravar nada: o sucesso é a mensagem "OK".
do $$
declare v_id uuid; v_s text; r jsonb; v_adm uuid := (select id from users where role = 'admin' limit 1);
begin
  insert into bot_learnings (kind, title, content, status, needs_review)
  values ('situacao', 'zz teste 176', 'conteudo de teste da trava', 'ativa', true) returning id, status into v_id, v_s;
  assert v_s = 'proposta', 'nova nasce proposta';
  update bot_learnings set status = 'ativa', needs_review = false, reviewed_at = now(), reviewed_by = v_adm where id = v_id returning status into v_s;
  assert v_s = 'ativa', 'aprovada vale';
  update bot_learnings set evidence_count = 2 where id = v_id returning status into v_s;
  assert v_s = 'ativa', 'reforço não derruba';
  update bot_learnings set content = 'outro texto da licao', needs_review = true where id = v_id returning status into v_s;
  assert v_s = 'proposta', 'texto novo pede aprovação';
  insert into bot_learnings (kind, title, content, status, needs_review)
  values ('dito_pelo_cliente', 'zz teste 180', 'conteudo de teste da trava', 'ativa', true) returning status into v_s;
  assert v_s = 'proposta', 'dito pelo cliente também pede aprovação';
  insert into bot_casos (chatwoot_conversation_id, mensagem_id, marca_em, telefone, criado_em)
    values (990010, 990010, now() - interval '181 days', '98900000010', now() - interval '181 days');
  r := fn_bot_anonimizar_antigos();
  assert (r ->> 'casos')::int >= 1, 'anonimiza o caso velho';
  raise exception 'OK';
end $$;
