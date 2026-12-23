-- 232-auditor-categoria-estruturada.sql — auditor (#841): categoria e gravidade estruturadas no achado
-- NÃO aplicada em produção. Requer a 173 e a 230.
--
--   * Problema: a 230 decide se o achado vira tarefa por regex no texto livre do auditor (frágil: qualquer mudança de redação a quebra).
--   * fn_auditor_registrar ganha p_categoria e p_gravidade, ambos opcionais (compatível: quem chama com 4 argumentos segue igual).
--       p_categoria: 'real' (abre tarefa) | 'sem_conversa' | 'desembarque' | 'ruido' | 'outro' (só registram). Valor desconhecido
--       ou ausente cai na regex da 230, que fica só como rede de segurança.
--       p_gravidade: 'baixa' | 'media' | 'alta' (vale na tarefa; sem ela vale 'media' para erro e 'baixa' para dúvida, como antes).
--   * auditoria_reservas.categoria guarda a categoria enviada (null = auditor antigo).
--   * A assinatura de 4 argumentos é removida (senão a chamada com 4 ficaria ambígua com os defaults).
-- Prompt do auditor: docs/regras/auditor.md. Idempotente.

alter table public.auditoria_reservas add column if not exists categoria text;

drop function if exists public.fn_auditor_registrar(text, uuid, text, text);
create or replace function public.fn_auditor_registrar(
  p_token text, p_reservation_id uuid, p_resultado text, p_achado text default null,
  p_categoria text default null, p_gravidade text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_achado text := left(p_achado, 300);
  v_cat text := case when p_categoria in ('real', 'sem_conversa', 'desembarque', 'ruido', 'outro') then p_categoria end;
  v_grav text := case when p_gravidade in ('baixa', 'media', 'alta') then p_gravidade end;
  v_abre boolean;
begin
  if not public.fn_rotina_autorizada('auditor', p_token) then
    raise exception 'não autorizado' using errcode = '42501';
  end if;
  insert into auditoria_reservas (reservation_id, resultado, achado, categoria)
  values (p_reservation_id, p_resultado, v_achado, v_cat)
  on conflict (reservation_id) do update
    set auditada_em = now(), resultado = excluded.resultado, achado = excluded.achado, categoria = excluded.categoria;
  -- categoria informada manda; sem ela (ou desconhecida), a regex da 230 é a rede de segurança
  v_abre := p_resultado in ('erro', 'duvida')
            and case when v_cat is not null then v_cat = 'real'
                     else coalesce(v_achado, '') !~* '(sem conversa|desembarque[^.;]{0,25}(n[aã]o|sem|ausente|vazio|em branco))' end;
  if v_abre then
    insert into bot_tarefas (tipo, chave, descricao, responsavel, estado, gravidade, dados)
    values ('auditor', 'auditor:' || p_reservation_id, v_achado, 'equipe', 'aguardando_humano',
            coalesce(v_grav, case p_resultado when 'erro' then 'media' else 'baixa' end),
            jsonb_build_object('reservation_id', p_reservation_id, 'resultado', p_resultado, 'categoria', v_cat))
    on conflict (tipo, chave) do nothing;
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.fn_auditor_registrar(text, uuid, text, text, text, text) from public;
grant execute on function public.fn_auditor_registrar(text, uuid, text, text, text, text) to anon, authenticated, service_role;
