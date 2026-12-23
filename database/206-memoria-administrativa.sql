-- 206-memoria-administrativa.sql — Arion, Fase 4, passo 4.7 (#841; prompt mestre §7 e §11)
-- Idempotente. NÃO aplicada em produção por este arquivo. NÃO redefine rpc_assistente_decidir (passo 4.8, migração 207).
--
-- Memória administrativa do Arion: decisões, preferências e instruções da EQUIPE. Separada do histórico bruto
-- (assistente_conversas, retenção de 30 dias) e das lições do atendente (bot_learnings). Nunca entra no prompt do atendente
-- e nenhuma função de autorização, preço ou vaga a lê (provado em database/tests/25).
--   * Tabela única arion_memoria. Escrita só pelas RPCs abaixo (só service_role, ator por fn_ator_efetivo); nenhum privilégio de
--     escrita direta para ninguém (lição da 193). Leitura: authenticated só a PRÓPRIA pessoal, e a global só o admin (RLS).
--   * Categorias: as nove do conhecimento (fn_conhecimento_categoria / conhecimentoPuro.ts). Risco = fn_conhecimento_risco (204).
--     Risco crítico (preço, horário, vaga, cancelamento, permissão, fato, regra operacional): só admin salva e nasce 'revisao';
--     só o admin ativa. Nada disso muda preço nem permissão: a memória é só contexto.
--   * Privacidade: o servidor recusa telefone/documento (8+ dígitos) no texto. Nome de passageiro pode (decisão do dono: sistema interno).
--   * Informação temporária ("hoje", "amanhã", "esta semana"...) exige expira_em (até 90 dias); vencida some das consultas.
--   * Remoção = estado 'removida' (a linha fica como registro de quem e quando, mas o TEXTO é apagado de verdade). O audit_logs
--     guarda só metadados (categoria, escopo, estado, risco, tamanho), nunca o texto da memória.
--   * Limites: 200 memórias vivas por pessoa (pessoais) e 500 globais; 10 a 800 letras; um nível de desfazer (conteudo_anterior).

create table if not exists public.arion_memoria (
  id                uuid primary key default gen_random_uuid(),
  conteudo          text not null check (char_length(conteudo) between 10 and 800),
  categoria         text not null check (categoria in ('fato', 'localidade', 'endereco', 'apelido', 'regra_operacional',
                      'linguagem', 'preferencia_atendimento', 'instrucao_cliente', 'procedimento')),
  origem            text not null default 'conversa' check (origem in ('conversa', 'tela', 'sugestao')),
  responsavel       uuid not null references public.users(id),
  escopo            text not null default 'pessoal' check (escopo in ('pessoal', 'global')),
  estado            text not null default 'ativa' check (estado in ('ativa', 'revisao', 'arquivada', 'removida')),
  risco             text not null default 'baixo' check (risco in ('baixo', 'critico')),
  relevancia        smallint not null default 3 check (relevancia between 1 and 5),
  expira_em         timestamptz,
  conteudo_anterior text check (conteudo_anterior is null or char_length(conteudo_anterior) between 10 and 800),
  aprovado_por      uuid references public.users(id),
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  atualizado_por    uuid references public.users(id)
);
create index if not exists idx_arion_memoria_dono on public.arion_memoria (responsavel, escopo, estado);
create index if not exists idx_arion_memoria_global on public.arion_memoria (escopo, estado) where escopo = 'global';

alter table public.arion_memoria enable row level security;
drop policy if exists arion_memoria_leitura on public.arion_memoria;
create policy arion_memoria_leitura on public.arion_memoria
  for select to authenticated using (
    estado <> 'removida'
    and ((escopo = 'pessoal' and responsavel = auth.uid())
         or (escopo = 'global' and exists (select 1 from public.users u where u.id = auth.uid() and u.role = 'admin'
                                             and u.deleted_at is null and coalesce(u.active, true)))
  )
  );

revoke all on public.arion_memoria from anon, authenticated, public, service_role;
grant select on public.arion_memoria to authenticated;

-- ---------------------------------------------------------------------
-- Conferências (espelho de memoriaPura.ts; o teste de deriva lê as constantes abaixo)
-- ---------------------------------------------------------------------
create or replace function public.fn_memoria_conferir(p_conteudo text, p_categoria text, p_expira_em timestamptz)
returns text  -- null = ok; senão o código do problema
language plpgsql stable set search_path to 'public', 'pg_temp' as $$
declare
  v_re_digitos constant text := '([0-9][ .()-]?){8,}';
  v_re_tempo constant text := '(^|[^a-z0-9])(hoje|amanha|ontem|esta semana|essa semana|semana que vem|proxima semana|este mes|esse mes|nesta viagem|nessa viagem|por enquanto)($|[^a-z0-9])';
  v_t text := translate(lower(coalesce(p_conteudo, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc');
begin
  if char_length(btrim(coalesce(p_conteudo, ''))) not between 10 and 800 then return 'CONTEUDO_INVALIDO'; end if;
  if p_categoria is null or p_categoria not in ('fato', 'localidade', 'endereco', 'apelido', 'regra_operacional',
       'linguagem', 'preferencia_atendimento', 'instrucao_cliente', 'procedimento') then return 'CATEGORIA_INVALIDA'; end if;
  if p_conteudo ~ v_re_digitos then return 'DADOS_PESSOAIS'; end if;
  if p_expira_em is not null and (p_expira_em <= now() or p_expira_em > now() + interval '90 days') then return 'VALIDADE_INVALIDA'; end if;
  if p_expira_em is null and v_t ~ v_re_tempo then return 'TEMPORARIA_SEM_VALIDADE'; end if;
  return null;
end;
$$;
revoke all on function public.fn_memoria_conferir(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_memoria_conferir(text, text, timestamptz) to service_role;

create or replace function public.fn_memoria_mensagem(p_codigo text)
returns text language sql immutable set search_path to 'public', 'pg_temp' as $$
  select case p_codigo
    when 'CONTEUDO_INVALIDO' then 'A memória precisa ter de 10 a 800 letras.'
    when 'CATEGORIA_INVALIDA' then 'Categoria da memória inválida.'
    when 'DADOS_PESSOAIS' then 'A memória não guarda telefone nem documento.'
    when 'VALIDADE_INVALIDA' then 'A validade tem de estar no futuro e em até 90 dias.'
    when 'TEMPORARIA_SEM_VALIDADE' then 'Isso parece temporário (hoje, amanhã, esta semana): guarde como nota com data de validade.'
    else p_codigo end
$$;

-- ---------------------------------------------------------------------
-- rpc_memoria_salvar: cria (p_id nulo) ou corrige (p_id) uma memória
-- ---------------------------------------------------------------------
create or replace function public.rpc_memoria_salvar(
  p_actor uuid, p_conteudo text, p_categoria text, p_id uuid default null, p_escopo text default 'pessoal',
  p_relevancia int default 3, p_expira_em timestamptz default null, p_origem text default 'conversa')
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_papel text := (select public.fn_papel_efetivo(p_actor)::text);
  v_texto text := btrim(coalesce(p_conteudo, ''));
  v_cod text;
  v_risco text;
  v_estado text;
  v_rel smallint;
  v_m arion_memoria%rowtype;
  v_novo uuid;
  v_n int; v_teto int;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'message', 'Quem pediu não foi identificado.');
  end if;
  if v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'message', 'Seu papel não guarda memória.');
  end if;
  if coalesce(p_escopo, 'pessoal') not in ('pessoal', 'global') or coalesce(p_origem, 'conversa') not in ('conversa', 'tela', 'sugestao')
     or coalesce(p_relevancia, 3) not between 1 and 5 then
    return jsonb_build_object('success', false, 'codigo', 'PARAMETRO_INVALIDO', 'message', 'Escopo, origem ou relevância inválidos.');
  end if;
  if coalesce(p_escopo, 'pessoal') = 'global' and v_papel <> 'admin' then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_GLOBAL_SO_ADMIN', 'message', 'Só o admin guarda memória global.');
  end if;
  v_cod := public.fn_memoria_conferir(v_texto, p_categoria, p_expira_em);
  if v_cod is not null then
    return jsonb_build_object('success', false, 'codigo', v_cod, 'message', public.fn_memoria_mensagem(v_cod));
  end if;
  v_risco := public.fn_conhecimento_risco(p_categoria, v_texto);
  if v_risco = 'critico' and v_papel <> 'admin' then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_CRITICA_SO_ADMIN',
      'message', 'Memória sobre preço, horário, vaga, cancelamento, permissão, fato ou regra só o admin guarda.');
  end if;
  v_estado := case when v_risco = 'critico' then 'revisao' else 'ativa' end;
  v_rel := case when v_risco = 'critico' then least(coalesce(p_relevancia, 3), 3) else coalesce(p_relevancia, 3) end;

  if p_id is null then
    -- mesma memória viva do mesmo dono e escopo: não duplica (confirmação repetida)
    select * into v_m from arion_memoria
     where responsavel = v_ator and escopo = coalesce(p_escopo, 'pessoal') and conteudo = v_texto and estado <> 'removida' limit 1;
    if found then
      return jsonb_build_object('success', true, 'id', v_m.id, 'estado', v_m.estado, 'risco', v_m.risco, 'repetida', true);
    end if;
    select count(*) into v_n from arion_memoria
     where estado <> 'removida' and escopo = coalesce(p_escopo, 'pessoal')
       and (coalesce(p_escopo, 'pessoal') = 'global' or responsavel = v_ator);
    v_teto := case when coalesce(p_escopo, 'pessoal') = 'global' then 500 else 200 end;
    if v_n >= v_teto then
      return jsonb_build_object('success', false, 'codigo', 'LIMITE_DE_MEMORIAS', 'message', 'Limite de memórias atingido: arquive ou remova alguma antes.');
    end if;
    insert into arion_memoria (conteudo, categoria, origem, responsavel, escopo, estado, risco, relevancia, expira_em, atualizado_por)
    values (v_texto, p_categoria, coalesce(p_origem, 'conversa'), v_ator, coalesce(p_escopo, 'pessoal'), v_estado, v_risco, v_rel, p_expira_em, v_ator)
    returning id into v_novo;
    insert into audit_logs (entity_table, entity_id, action, after_data, performed_by)
    values ('arion_memoria', v_novo, 'create',
            jsonb_build_object('categoria', p_categoria, 'escopo', coalesce(p_escopo, 'pessoal'), 'estado', v_estado, 'risco', v_risco, 'tamanho', char_length(v_texto)), v_ator);
    return jsonb_build_object('success', true, 'id', v_novo, 'estado', v_estado, 'risco', v_risco, 'repetida', false);
  end if;

  -- corrigir: só a própria pessoal ou, para o admin, a global; qualquer outra coisa "não existe" (sem vazar a existência)
  select * into v_m from arion_memoria where id = p_id and estado <> 'removida' for update;
  if not found or not ((v_m.escopo = 'pessoal' and v_m.responsavel = v_ator) or (v_m.escopo = 'global' and v_papel = 'admin')) then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_NAO_ENCONTRADA', 'message', 'Memória não encontrada.');
  end if;
  v_estado := case when v_risco = 'critico' then 'revisao' when v_m.estado = 'arquivada' then 'arquivada' else 'ativa' end;
  update arion_memoria
     set conteudo_anterior = case when conteudo <> v_texto then conteudo else conteudo_anterior end,
         conteudo = v_texto, categoria = p_categoria, relevancia = v_rel, expira_em = p_expira_em, risco = v_risco,
         estado = v_estado, aprovado_por = null, atualizado_em = now(), atualizado_por = v_ator
   where id = p_id;
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by)
  values ('arion_memoria', p_id, 'update',
          jsonb_build_object('categoria', v_m.categoria, 'estado', v_m.estado, 'risco', v_m.risco, 'tamanho', char_length(v_m.conteudo)),
          jsonb_build_object('categoria', p_categoria, 'estado', v_estado, 'risco', v_risco, 'tamanho', char_length(v_texto)), v_ator);
  return jsonb_build_object('success', true, 'id', p_id, 'estado', v_estado, 'risco', v_risco, 'repetida', false);
end;
$$;
revoke all on function public.rpc_memoria_salvar(uuid, text, text, uuid, text, int, timestamptz, text) from public, anon, authenticated;
grant execute on function public.rpc_memoria_salvar(uuid, text, text, uuid, text, int, timestamptz, text) to service_role;

-- ---------------------------------------------------------------------
-- rpc_memoria_estado: ativar (aprovar/reativar), arquivar ou remover
-- ---------------------------------------------------------------------
create or replace function public.rpc_memoria_estado(p_actor uuid, p_id uuid, p_estado text)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_papel text := (select public.fn_papel_efetivo(p_actor)::text);
  v_m arion_memoria%rowtype;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'message', 'Quem pediu não foi identificado.');
  end if;
  if v_papel not in ('admin', 'atendente') or p_estado not in ('ativa', 'arquivada', 'removida') then
    return jsonb_build_object('success', false, 'codigo', 'PARAMETRO_INVALIDO', 'message', 'Pedido inválido.');
  end if;
  select * into v_m from arion_memoria where id = p_id and estado <> 'removida' for update;
  if not found or not ((v_m.escopo = 'pessoal' and v_m.responsavel = v_ator) or (v_m.escopo = 'global' and v_papel = 'admin')) then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_NAO_ENCONTRADA', 'message', 'Memória não encontrada.');
  end if;
  if p_estado = 'ativa' and v_m.risco = 'critico' and v_papel <> 'admin' then
    return jsonb_build_object('success', false, 'codigo', 'MEMORIA_CRITICA_SO_ADMIN', 'message', 'Só o admin aprova memória de risco crítico.');
  end if;
  if p_estado = 'removida' then
    -- apaga o texto de verdade; a linha fica só como registro de quem removeu e quando
    update arion_memoria set estado = 'removida', conteudo = '[memória removida]', conteudo_anterior = null,
           atualizado_em = now(), atualizado_por = v_ator where id = p_id;
  else
    update arion_memoria set estado = p_estado, atualizado_em = now(), atualizado_por = v_ator,
           aprovado_por = case when p_estado = 'ativa' and v_m.risco = 'critico' then v_ator else aprovado_por end
     where id = p_id;
  end if;
  insert into audit_logs (entity_table, entity_id, action, before_data, after_data, performed_by)
  values ('arion_memoria', p_id, case when p_estado = 'removida' then 'delete'::audit_action else 'status_change'::audit_action end,
          jsonb_build_object('estado', v_m.estado, 'categoria', v_m.categoria, 'risco', v_m.risco),
          jsonb_build_object('estado', p_estado), v_ator);
  return jsonb_build_object('success', true, 'id', p_id, 'estado', p_estado);
end;
$$;
revoke all on function public.rpc_memoria_estado(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rpc_memoria_estado(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- rpc_memoria_listar: as minhas (pessoais) e, para o admin, as globais. Sem removidas nem vencidas.
-- ---------------------------------------------------------------------
create or replace function public.rpc_memoria_listar(
  p_actor uuid, p_busca text default null, p_categoria text default null, p_estado text default null, p_limite int default 50)
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ator uuid := public.fn_ator_efetivo(p_actor);
  v_papel text := (select public.fn_papel_efetivo(p_actor)::text);
  v_lim int := least(greatest(coalesce(p_limite, 50), 1), 100);
  v_itens jsonb;
begin
  if v_ator is null then
    return jsonb_build_object('success', false, 'codigo', 'SEM_IDENTIDADE', 'message', 'Quem pediu não foi identificado.');
  end if;
  if v_papel not in ('admin', 'atendente') then
    return jsonb_build_object('success', false, 'codigo', 'SEM_PERMISSAO', 'message', 'Seu papel não consulta a memória.');
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.relevancia desc, x.atualizado_em desc), '[]'::jsonb) into v_itens from (
    select id, conteudo, categoria, origem, escopo, estado, risco, relevancia, expira_em, conteudo_anterior, criado_em, atualizado_em
      from arion_memoria
     where estado <> 'removida' and (expira_em is null or expira_em > now())
       and ((escopo = 'pessoal' and responsavel = v_ator) or (escopo = 'global' and v_papel = 'admin'))
       and (p_categoria is null or categoria = p_categoria)
       and (p_estado is null or estado = p_estado)
       and (nullif(btrim(p_busca), '') is null or conteudo ilike '%' || replace(replace(btrim(p_busca), '%', ''), '_', '') || '%')
     order by relevancia desc, atualizado_em desc limit v_lim) x;
  return jsonb_build_object('success', true, 'itens', v_itens);
end;
$$;
revoke all on function public.rpc_memoria_listar(uuid, text, text, text, int) from public, anon, authenticated;
grant execute on function public.rpc_memoria_listar(uuid, text, text, text, int) to service_role;
