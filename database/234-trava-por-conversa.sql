-- 234-trava-por-conversa.sql — trava (lease) por conversa para o agrupamento de mensagens (#841, §3.8)
-- NÃO aplicada em produção. Contrato de uso: docs/arion-evolucao/teto-agrupamento.md.
--
--   * bot_conversa_trava: no máximo UMA linha por conversa (chave de texto livre: id da conversa do Chatwoot ou da whatsapp_conversations).
--     Quem tem a trava é o processador que vai juntar as mensagens e responder; expira sozinha (expira_em), então processador
--     que morre não prende a conversa.
--   * fn_conversa_trava_pegar(conversa, dono, ttl_seg): atômica (insert ... on conflict) e idempotente: o mesmo dono pegando de novo
--     RENOVA o prazo; outro dono só pega depois de expirar. ttl limitado a 5..600 s. Devolve {pegou, dono, expira_em}.
--   * fn_conversa_trava_soltar(conversa, dono): só o dono solta (ou qualquer um se já expirou); devolve true/false.
--   * Só service_role (a Edge Function). Tabela sem grant para anon/authenticated. Nada muda no fluxo do chatwoot-bot por aqui.
-- Idempotente.

create table if not exists public.bot_conversa_trava (
  conversa text primary key check (length(conversa) between 1 and 200),
  dono text not null check (length(dono) between 1 and 200),
  adquirida_em timestamptz not null default now(),
  expira_em timestamptz not null
);
alter table public.bot_conversa_trava enable row level security;
revoke all on public.bot_conversa_trava from public, anon, authenticated;
grant all on public.bot_conversa_trava to service_role;

create or replace function public.fn_conversa_trava_pegar(p_conversa text, p_dono text, p_ttl_seg integer default 60)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_ttl integer := least(greatest(coalesce(p_ttl_seg, 60), 5), 600); v_dono text; v_exp timestamptz;
begin
  if coalesce(p_conversa, '') = '' or coalesce(p_dono, '') = '' then
    return jsonb_build_object('pegou', false, 'erro', 'DADOS_INVALIDOS');
  end if;
  insert into bot_conversa_trava as t (conversa, dono, adquirida_em, expira_em)
  values (p_conversa, p_dono, now(), now() + make_interval(secs => v_ttl))
  on conflict (conversa) do update
    set dono = excluded.dono,
        adquirida_em = case when t.dono = excluded.dono then t.adquirida_em else now() end,
        expira_em = excluded.expira_em
    where t.dono = excluded.dono or t.expira_em <= now()
  returning t.dono, t.expira_em into v_dono, v_exp;
  if found then return jsonb_build_object('pegou', true, 'dono', v_dono, 'expira_em', v_exp); end if;
  select t.dono, t.expira_em into v_dono, v_exp from bot_conversa_trava t where t.conversa = p_conversa;
  return jsonb_build_object('pegou', false, 'dono', v_dono, 'expira_em', v_exp);
end $$;
revoke all on function public.fn_conversa_trava_pegar(text, text, integer) from public, anon, authenticated;
grant execute on function public.fn_conversa_trava_pegar(text, text, integer) to service_role;

create or replace function public.fn_conversa_trava_soltar(p_conversa text, p_dono text)
returns boolean
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  delete from bot_conversa_trava where conversa = p_conversa and (dono = p_dono or expira_em <= now());
  return found;
end $$;
revoke all on function public.fn_conversa_trava_soltar(text, text) from public, anon, authenticated;
grant execute on function public.fn_conversa_trava_soltar(text, text) to service_role;
