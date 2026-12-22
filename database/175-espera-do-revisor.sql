-- 175: o revisor espera a conversa parar. 45 s se a viagem é hoje/amanhã ou a reserva mudou há menos de 2 h
-- (cliente corrigindo a confirmação); 10 min no resto. Idempotente.
do $$
declare d text := replace(pg_get_functiondef('public.fn_clientes_para_revisar'::regproc), chr(13), '');
begin
  if position('ultima_mexida' in d) > 0 then return; end if;
  if position('max(r.created_at) ultima_criada' in d) = 0 or position('f.ultima_criada, fn_assinatura' in d) = 0
     or position('now() - interval ''45 seconds''' in d) = 0 then
    raise exception 'fn_clientes_para_revisar mudou: conferir antes de aplicar';
  end if;
  d := replace(d, 'max(r.created_at) ultima_criada', 'max(r.created_at) ultima_criada, max(greatest(r.created_at, r.updated_at)) ultima_mexida');
  d := replace(d, 'f.ultima_criada, fn_assinatura', 'f.ultima_criada, f.ultima_mexida, fn_assinatura');
  d := replace(d, 'now() - interval ''45 seconds''', 'now() - case when a.proxima <= (now() at time zone ''America/Fortaleza'')::date + 1 or a.ultima_mexida > now() - interval ''2 hours'' then interval ''45 seconds'' else interval ''10 minutes'' end');
  execute d;
end $$;
