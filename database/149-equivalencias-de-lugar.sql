-- =====================================================================
-- ROTA PIRAPEMAS — 149: EQUIVALÊNCIAS DE LUGAR (issue #638)
-- =====================================================================
-- Termo que o cliente escreve -> ponto de embarque do banco, editável pela equipe.
-- `ambiguo` (dono, 09/12): Tirirical e São Cristóvão são ligados ao ponto Retorno, mas a busca em casa também
-- atende esses bairros: dito só o bairro, o bot PERGUNTA (Retorno ou busca em casa?), nunca decide.
-- Termos que significam o Retorno sem dúvida: "terminal das vans", "ponto das vans", "em frente ao aeroporto",
-- "retorno do Tirirical", "retorno do São Cristóvão", "Retorno".
-- O código lê esta tabela (cache de 5 min); sem ela usa o mesmo mapa embutido (equivalenciasDeLugar.ts).
-- Sem grant para anon. Leitura e escrita pela equipe só pelas RPCs abaixo. Idempotente.
-- =====================================================================

create table if not exists public.equivalencias_de_lugar (
  id         uuid primary key default gen_random_uuid(),
  termo      text not null check (length(btrim(termo)) > 0),
  ponto      text not null check (length(btrim(ponto)) > 0),   -- código do ponto (route_points.code), ex.: retorno
  ambiguo    boolean not null default false,
  ativo      boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_equivalencias_de_lugar_termo on public.equivalencias_de_lugar (lower(btrim(termo)));

alter table public.equivalencias_de_lugar enable row level security;
revoke all on public.equivalencias_de_lugar from anon, authenticated;
grant all on public.equivalencias_de_lugar to service_role;

insert into public.equivalencias_de_lugar (termo, ponto, ambiguo) values
  ('Tirirical', 'retorno', true),
  ('São Cristóvão', 'retorno', true),
  ('terminal das vans', 'retorno', false),
  ('ponto das vans', 'retorno', false),
  ('em frente ao aeroporto', 'retorno', false),
  ('retorno do Tirirical', 'retorno', false),
  ('retorno do São Cristóvão', 'retorno', false),
  ('Retorno', 'retorno', false)
on conflict do nothing;

create or replace function public.rpc_equivalencias_de_lugar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not fn_has_role(array['admin', 'atendente']::user_role[]) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  return jsonb_build_object('success', true, 'itens', coalesce(
    (select jsonb_agg(jsonb_build_object('id', id, 'termo', termo, 'ponto', ponto, 'ambiguo', ambiguo, 'ativo', ativo) order by termo)
       from public.equivalencias_de_lugar), '[]'::jsonb));
end
$$;

create or replace function public.rpc_equivalencia_de_lugar_salvar(
  p_termo text, p_ponto text, p_ambiguo boolean default false, p_ativo boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not fn_has_role(array['admin', 'atendente']::user_role[]) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão.');
  end if;
  if coalesce(btrim(p_termo), '') = '' or coalesce(btrim(p_ponto), '') = '' then
    return jsonb_build_object('success', false, 'message', 'Informe o termo e o ponto.');
  end if;
  insert into public.equivalencias_de_lugar (termo, ponto, ambiguo, ativo)
  values (btrim(p_termo), btrim(p_ponto), coalesce(p_ambiguo, false), coalesce(p_ativo, true))
  on conflict (lower(btrim(termo))) do update
    set ponto = excluded.ponto, ambiguo = excluded.ambiguo, ativo = excluded.ativo, updated_at = now();
  return jsonb_build_object('success', true);
end
$$;

revoke all on function public.rpc_equivalencias_de_lugar() from public, anon;
revoke all on function public.rpc_equivalencia_de_lugar_salvar(text, text, boolean, boolean) from public, anon;
grant execute on function public.rpc_equivalencias_de_lugar() to authenticated;
grant execute on function public.rpc_equivalencia_de_lugar_salvar(text, text, boolean, boolean) to authenticated;

-- Travas
do $$
begin
  if not exists (select 1 from public.equivalencias_de_lugar where lower(termo) = 'tirirical' and ambiguo) then
    raise exception 'Tirirical deve ser ambíguo (Retorno ou busca em casa)';
  end if;
  if exists (select 1 from public.equivalencias_de_lugar where lower(termo) = 'retorno do tirirical' and ambiguo) then
    raise exception 'retorno do Tirirical é o Retorno sem dúvida';
  end if;
  if has_table_privilege('anon', 'public.equivalencias_de_lugar', 'select') then
    raise exception 'equivalencias_de_lugar não pode ter grant para anon';
  end if;
end $$;
