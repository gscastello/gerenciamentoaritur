-- 174: a fila do auditor levava 9 s (varria bot_observations por data) e estourava os 3 s do anon.
-- O "+ interval '0'" faz o Postgres buscar pelas mensagens da conversa. Idempotente.
do $$
declare d text := pg_get_functiondef('public.fn_auditor_fila'::regproc);
begin
  if position('order by o.created_at desc limit 30' in d) > 0 then
    execute replace(d, 'order by o.created_at desc limit 30', 'order by o.created_at + interval ''0'' desc limit 30');
  elsif position('order by o.created_at + interval' in d) = 0 then
    raise exception 'fn_auditor_fila mudou: conferir antes de aplicar';
  end if;
end $$;
