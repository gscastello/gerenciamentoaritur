-- 176-licao-com-aprovacao-e-retencao-180-dias.sql
-- Idempotente.
--   * Lição de operação/situação só vale aprovada pelo dono (reviewed_by preenchido e needs_review=false):
--     nova, ou com texto/tipo alterado sem aprovação, vira 'proposta'. Reversão (rpc_licao_reverter) passa.
--   * Retenção: 180 dias depois, telefone e texto lido em bot_correcoes, bot_casos e bot_avaliacoes são
--     anonimizados. Nada é apagado e reservas não são tocadas. Caso anonimizado sai da avaliação.

create or replace function public.fn_licao_exige_aprovacao()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.kind in ('operacao', 'situacao') and new.status = 'ativa'
     and (new.reviewed_by is null or new.needs_review)
     and coalesce(current_setting('app.licao_motivo', true), '') <> 'reversao'
  then
    -- if separado: em INSERT não existe OLD
    if tg_op = 'INSERT' then
      new.status := 'proposta';
      new.needs_review := true;
    elsif old.status <> 'ativa' or old.content is distinct from new.content or old.kind <> new.kind then
      new.status := 'proposta';
      new.needs_review := true;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_licao_exige_aprovacao() from public, anon, authenticated;

drop trigger if exists trg_licao_exige_aprovacao on public.bot_learnings;
create trigger trg_licao_exige_aprovacao before insert or update on public.bot_learnings
  for each row execute function public.fn_licao_exige_aprovacao();

create or replace function public.fn_bot_anonimizar_antigos(p_dias integer default 180)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_limite constant timestamptz := now() - make_interval(days => greatest(p_dias, 30));
  v_fone constant text := '(\+?55 ?)?\(?\d{2}\)? ?9? ?\d{4}[- ]?\d{4}';
  v_corr integer; v_casos integer; v_aval integer;
begin
  update bot_correcoes set
    telefone = null, trecho = null,
    o_que_errou = regexp_replace(o_que_errou, v_fone, '(número)', 'g'),
    o_certo = regexp_replace(o_certo, v_fone, '(número)', 'g')
  where created_at < v_limite and (telefone is not null or trecho is not null);
  get diagnostics v_corr = row_count;

  update bot_casos set telefone = 'anonimizado', observacao = null, ativo = false
  where criado_em < v_limite and telefone <> 'anonimizado';
  get diagnostics v_casos = row_count;

  update bot_avaliacoes set lido = null, diferencas = '[]'::jsonb
  where criado_em < v_limite and (lido is not null or diferencas <> '[]'::jsonb);
  get diagnostics v_aval = row_count;

  return jsonb_build_object('correcoes', v_corr, 'casos', v_casos, 'avaliacoes', v_aval);
end;
$$;
revoke all on function public.fn_bot_anonimizar_antigos(integer) from public, anon, authenticated;
grant execute on function public.fn_bot_anonimizar_antigos(integer) to service_role;

select cron.schedule('anonimizar-bot-180-dias', '40 4 * * *', $cron$ select public.fn_bot_anonimizar_antigos(); $cron$);
