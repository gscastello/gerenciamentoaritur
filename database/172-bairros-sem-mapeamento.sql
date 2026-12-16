-- Bairros sem mapeamento (tela Arion, issue #743): mede, sem IA, o que a busca em casa escreve e a
-- tabela de preços e os apelidos não cobrem. Só leitura. Devolve apenas NOMES de bairro/lugar
-- agregados: nunca nome, telefone ou endereço de passageiro (textos que parecem rua com número,
-- coordenada ou telefone são descartados da lista e só contados).

-- Chave de comparação: sem acento, minúscula, espaços únicos. Interna (não é chamada pelo app).
create or replace function public.fn_chave_bairro(p_texto text)
 returns text
 language sql
 immutable
 set search_path to 'public', 'pg_temp'
as $$
  select nullif(regexp_replace(lower(translate(btrim(coalesce(p_texto, '')),
    'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
    'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn')), '\s+', ' ', 'g'), '')
$$;
revoke all on function public.fn_chave_bairro(text) from public, anon;
grant execute on function public.fn_chave_bairro(text) to authenticated;

create or replace function public.rpc_bairros_sem_mapeamento(p_dias int default 90)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_dias int := least(greatest(coalesce(p_dias, 90), 1), 365);
  v_cob jsonb;
  v_lista jsonb;
  v_orfaos jsonb;
begin
  if auth.uid() is null or not coalesce(fn_has_role(array['admin']::user_role[]), false) then
    return jsonb_build_object('success', false, 'message', 'Só o dono vê esta medição.');
  end if;

  with base as (
    select fn_chave_bairro(r.pickup_neighborhood) chave,
           left(btrim(r.pickup_neighborhood), 60) nome,
           coalesce(r.total_price, 0) = 0 sem_valor,
           t.trip_date dia,
           -- parece endereço/telefone/coordenada: fica fora da lista (só conta)
           btrim(coalesce(r.pickup_neighborhood, '')) ~* '(\d{3,})|(\+\d)|(casa d[aeo])|(\d+[.,]\d+)|((^|[^[:alpha:]])(rua|av|avenida|travessa|tv|alameda|rodovia|estrada|quadra|qd|n[ºo°])[^[:alpha:]].*\d)' descartado
    from reservations r
    join trips t on t.id = r.trip_id and t.deleted_at is null
    join route_points rp on rp.id = r.route_point_id
    where r.deleted_at is null and r.type = 'passagem' and r.status <> 'cancelada'
      and t.direction = 'ida' and rp.code = 'busca'
      and t.trip_date >= current_date - v_dias
  ), cls as (
    select b.*,
           exists (select 1 from neighborhood_pricing np where fn_chave_bairro(np.neighborhood::text) = b.chave) na_tabela,
           exists (select 1 from bairro_aliases al where fn_chave_bairro(al.apelido) = b.chave) no_apelido
    from base b
  )
  select jsonb_build_object(
      'total', count(*),
      'sem_bairro', count(*) filter (where chave is null),
      'pela_tabela', count(*) filter (where na_tabela),
      'pelo_apelido', count(*) filter (where not na_tabela and no_apelido),
      'fora_da_tabela', count(*) filter (where chave is not null and not na_tabela and not no_apelido),
      'descartados_por_parecer_endereco', count(*) filter (where chave is not null and not na_tabela and not no_apelido and descartado)),
    coalesce((select jsonb_agg(x order by (x->>'reservas')::int desc, x->>'bairro') from (
      select jsonb_build_object('bairro', min(c2.nome), 'reservas', count(*), 'sem_valor', count(*) filter (where c2.sem_valor), 'ultima', max(c2.dia)) x
      from cls c2
      where c2.chave is not null and not c2.na_tabela and not c2.no_apelido and not c2.descartado
      group by c2.chave order by count(*) desc, min(c2.nome) limit 50) s), '[]'::jsonb)
  into v_cob, v_lista
  from cls;

  select coalesce(jsonb_agg(jsonb_build_object('apelido', left(al.apelido, 60), 'bairro', left(al.bairro, 60), 'confirmado', al.confirmado) order by al.apelido), '[]'::jsonb)
  into v_orfaos
  from (select a.* from bairro_aliases a
        where not exists (select 1 from neighborhood_pricing np where fn_chave_bairro(np.neighborhood::text) = fn_chave_bairro(a.bairro))
        order by a.apelido limit 50) al;

  return jsonb_build_object('success', true, 'dias', v_dias, 'cobertura', v_cob, 'sem_mapeamento', v_lista, 'apelidos_orfaos', v_orfaos);
end;
$function$;

revoke all on function public.rpc_bairros_sem_mapeamento(int) from public, anon;
grant execute on function public.rpc_bairros_sem_mapeamento(int) to authenticated;
