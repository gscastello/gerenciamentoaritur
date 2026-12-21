-- 161-base-de-erros-conhecidos.sql — Arion 2.0, fase 4 (P5, classe A) — issue #705
--
-- bot_correcoes vira a base de erros conhecidos e soluções validadas:
--   * colunas modulo, causa, teste, resultado, caso_id, licao_id, conversation_id, origem_chave (única, parcial);
--   * área nova 'ferramenta' (falha de operação do Arion);
--   * histórico: cada correção grava transição ('correcao') em bot_transicoes (imutável, ver 159/160);
--   * fn_erros_das_operacoes(): copia operações que falharam/divergiram, SEM dado pessoal, uma vez por operação.
-- Requer a 160 (entidade 'correcao' no check de bot_transicoes). Idempotente.

alter table public.bot_correcoes add column if not exists modulo text;
alter table public.bot_correcoes add column if not exists causa text;
alter table public.bot_correcoes add column if not exists teste text;
alter table public.bot_correcoes add column if not exists resultado text;
alter table public.bot_correcoes add column if not exists caso_id uuid references public.bot_casos (id) on delete set null;
alter table public.bot_correcoes add column if not exists licao_id uuid references public.bot_learnings (id) on delete set null;
alter table public.bot_correcoes add column if not exists conversation_id uuid references public.whatsapp_conversations (id) on delete set null;
alter table public.bot_correcoes add column if not exists origem_chave text;
create unique index if not exists bot_correcoes_origem_chave on public.bot_correcoes (origem_chave) where origem_chave is not null;

alter table public.bot_correcoes drop constraint if exists bot_correcoes_area_check;
alter table public.bot_correcoes add constraint bot_correcoes_area_check
  check (area in ('leitura_agendado', 'resposta_ao_cliente', 'revisor', 'transcricao', 'assistente', 'app', 'ferramenta', 'outro'));

-- histórico de estado da correção (função de gatilho: ninguém executa por fora)
create or replace function public.fn_correcao_registra_transicao()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  insert into bot_transicoes (entidade, entidade_id, de, para, motivo, por)
  values ('correcao', new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
          left(new.nota_do_claude, 400), auth.uid());
  return null;
end;
$$;
revoke all on function public.fn_correcao_registra_transicao() from public, anon, authenticated;

drop trigger if exists trg_correcao_transicao_ins on public.bot_correcoes;
create trigger trg_correcao_transicao_ins after insert on public.bot_correcoes
  for each row execute function public.fn_correcao_registra_transicao();
drop trigger if exists trg_correcao_transicao_upd on public.bot_correcoes;
create trigger trg_correcao_transicao_upd after update of status on public.bot_correcoes
  for each row when (old.status is distinct from new.status)
  execute function public.fn_correcao_registra_transicao();

-- operação que falhou, ficou parcial ou divergiu na releitura → linha na base de erros (texto sem dado pessoal:
-- só ação, estado, nomes dos campos divergentes e o código do erro quando ele é só um código)
create or replace function public.fn_erros_das_operacoes()
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_bot uuid;
  v_n integer;
begin
  select id into v_bot from users where name = 'Bot WhatsApp' limit 1;
  if v_bot is null then
    return 0;
  end if;
  insert into bot_correcoes (o_que_errou, o_certo, area, modulo, conversation_id, origem_chave, created_by)
  select 'Operação "' || o.acao || '" terminou em ' || replace(o.estado, '_', ' ')
           || coalesce(' (campos: ' || nullif((
                select string_agg(distinct left(split_part(d, ':', 1), 40), ', ')
                  from jsonb_array_elements_text(
                         case when jsonb_typeof(o.verificacao -> 'divergencias') = 'array'
                              then o.verificacao -> 'divergencias' else '[]'::jsonb end) d), '') || ')', '')
           || case when o.erro ~ '^[A-Za-z0-9_.:-]{1,40}$' then ' (erro ' || o.erro || ')' else '' end || '.',
         'Investigar a causa e confirmar se a reserva ficou certa.',
         'ferramenta', 'operacao_' || o.acao, o.conversation_id, 'op:' || o.id, v_bot
    from bot_operacoes o
   where o.estado in ('falhou', 'parcialmente_concluida')
      or o.verificacao ->> 'ok' = 'false'
  on conflict (origem_chave) where origem_chave is not null do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_erros_das_operacoes() from public, anon, authenticated;
grant execute on function public.fn_erros_das_operacoes() to service_role;

do $$ begin
  perform cron.unschedule('erros-das-operacoes') where exists (select 1 from cron.job where jobname = 'erros-das-operacoes');
end $$;
select cron.schedule('erros-das-operacoes', '30 6 * * *', 'select public.fn_erros_das_operacoes();');
