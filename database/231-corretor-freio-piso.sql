-- 231-corretor-freio-piso.sql — Corretor automático (#841): o orçamento de erro 1/1000 ganha denominador piso
-- NÃO aplicada em produção. Requer a 221.
--
--   * Problema (limite conhecido): com poucas reservas nos últimos 14 dias, 1 erro estourava o orçamento (1 * 1000 > 5) e jogava
--     o Corretor todo em sombra no primeiro erro. O denominador agora é greatest(reservas_14d, 1000).
--   * Regra mantida: 2 erros em 14 dias estouram o freio global com até 1.999 reservas (2 * 1000 > denominador); 1 erro isolado
--     nunca estoura (1 * 1000 > 1000 é falso); acima de 1.000 reservas vale a proporção real de 1 erro por 1.000.
--   * A volta da CATEGORIA à sombra no primeiro erro NÃO muda (está em rpc_corretor_desfazer, 218): só o freio global muda.
--   * O retorno ganha 'denominador'; 'reservas_14d' segue sendo a contagem real (o relatório diário a mostra).
-- Só troca o corpo de função. Idempotente.

create or replace function public.fn_corretor_freio(p_total_reservas integer default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_erros integer; v_res integer; v_den integer; v_estourou boolean; v_modo text;
begin
  select count(*) into v_erros from corretor_decisoes
   where (estado = 'desfeita' and desfeita_em > now() - interval '14 days')
      or (estado = 'aplicada' and motivo = 'mexida_por_pessoa' and criada_em > now() - interval '14 days');
  v_res := coalesce(p_total_reservas, (select count(*) from reservations
                                        where created_at > now() - interval '14 days' and type = 'passagem' and deleted_at is null));
  v_den := greatest(v_res, 1000);   -- piso: com poucas reservas, 1 erro não pode valer 100% (1/1000 só tem sentido com 1.000 reservas)
  v_estourou := v_erros > 0 and v_erros * 1000 > v_den;   -- mais de 1 erro por 1.000 reservas
  v_modo := fn_corretor_cfg() ->> 'modo';
  if v_estourou and v_modo is distinct from 'sombra' then
    update settings set value = jsonb_set(coalesce(value, '{}'::jsonb), '{modo}', '"sombra"'::jsonb, true) where key = 'corretor';
  end if;
  return jsonb_build_object('erros_14d', v_erros, 'reservas_14d', v_res, 'denominador', v_den, 'estourou', v_estourou, 'modo_antes', v_modo);
end $$;
revoke all on function public.fn_corretor_freio(integer) from public, anon, authenticated;
grant execute on function public.fn_corretor_freio(integer) to service_role;
