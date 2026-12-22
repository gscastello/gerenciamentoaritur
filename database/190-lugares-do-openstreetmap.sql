-- =====================================================================
-- ROTA PIRAPEMAS — 190: RUAS, BAIRROS E REFERÊNCIAS DO OPENSTREETMAP (#821)
-- =====================================================================
-- Rodar depois de 01–188. Idempotente.
-- Dados: © OpenStreetMap contributors, licença ODbL 1.0
-- (https://www.openstreetmap.org/copyright). Arquivo: database/dados/osm-lugares.tsv
-- (São Luís, São José de Ribamar, Paço do Lumiar, Raposa, Pirapemas, Cantanhede).
-- Fica em tabela separada: NÃO decide bairro, cidade nem preço. Só serve para
-- reconhecer o nome e o bot PERGUNTAR. O que o app já sabe tem prioridade.
-- "bairro" é o bairro do mapa mais perto (até 900 m): palpite.
--
-- Carga (pg_net é assíncrono: são dois comandos, com o commit do arquivo):
--   select net.http_get('https://raw.githubusercontent.com/<repo>/<sha>/database/dados/osm-lugares.tsv');
--   select fn_osm_carregar(<id devolvido>);
-- =====================================================================

create table if not exists public.osm_lugares (
  cidade text not null check (cidade in ('sao_luis', 'sao_jose_de_ribamar', 'paco_do_lumiar', 'raposa', 'pirapemas', 'cantanhede')),
  tipo   text not null check (tipo in ('rua', 'bairro', 'referencia')),
  nome   text not null check (length(nome) between 3 and 80),
  nucleo text not null,
  bairro text not null default '',
  fonte  text not null default 'osm' check (fonte = 'osm'),
  primary key (nucleo, cidade, tipo, bairro)
);
alter table public.osm_lugares enable row level security;
revoke all on public.osm_lugares from anon, authenticated, public;
grant select on public.osm_lugares to authenticated;
drop policy if exists osm_lugares_select on public.osm_lugares;
create policy osm_lugares_select on public.osm_lugares
  for select to authenticated using ((select fn_has_role(array['admin', 'atendente']::user_role[])));

create or replace function public.fn_osm_carregar(p_resposta bigint)
returns integer language plpgsql security definer set search_path = public as $$
declare v_texto text; v_n integer;
begin
  select content into v_texto from net._http_response where id = p_resposta and status_code = 200;
  if v_texto is null then raise exception 'resposta % ainda não chegou ou falhou', p_resposta; end if;
  delete from osm_lugares where true;
  insert into osm_lugares (cidade, tipo, nome, nucleo, bairro)
  select c[1], c[2], c[3], case when c[2] = 'rua' then fn_nucleo_rua(c[3]) else fn_normalizar_local(c[3]) end, c[4]
  from (select string_to_array(l, e'\t') c from regexp_split_to_table(v_texto, e'\n') l where l <> '') t
  where length(fn_normalizar_local(c[3])) >= 3
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.fn_osm_carregar(bigint) from public, anon, authenticated;

-- Lugares do mapa citados num texto. Nome repetido em mais de uma cidade devolve todas.
-- bairros_provaveis: só os que existem na tabela de preços.
create or replace function public.fn_osm_no_texto(p_texto text)
returns table (nome text, tipo text, cidades text[], bairros_provaveis text[])
language sql stable security definer set search_path = public as $$
  with pedacos as (
    select distinct p.nucleo from fn_pedacos_do_endereco(p_texto) p where fn_pedaco_util_sao_luis(p.nucleo)
  )
  select min(o.nome), o.tipo, array_agg(distinct o.cidade),
         coalesce(array_agg(distinct np.neighborhood::text) filter (where np.neighborhood is not null), '{}')
  from pedacos p
  join osm_lugares o on o.nucleo = p.nucleo
  left join neighborhood_pricing np
    on fn_normalizar_local(np.neighborhood::text) = fn_normalizar_local(case when o.tipo = 'bairro' then o.nome else o.bairro end)
  group by o.nucleo, o.tipo
  limit 8
$$;
revoke all on function public.fn_osm_no_texto(text) from public, anon, authenticated;
grant execute on function public.fn_osm_no_texto(text) to service_role;
