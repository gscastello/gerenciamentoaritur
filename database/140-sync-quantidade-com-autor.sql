-- 140 — O sincronismo de quantidade tem de levar o autor (issue #539)
--
-- fn_sync_reservation_quantity (112-cancelar-nao-zera-a-quantidade.sql) recalcula
-- reservations.quantity sempre que um passageiro é inserido/cancelado em
-- reservation_passengers — inclusive quando é o próprio bot/revisor que está
-- corrigindo a reserva. Esse UPDATE não setava reservations.updated_by, então o
-- gatilho de auditoria (fn_audit_trigger, 01-schema.sql) caía no fallback
-- coalesce(NEW.updated_by, NEW.created_by, ...) e gravava em audit_logs.performed_by
-- o que já estava na coluna updated_by da reserva — um valor "sujo", de uma edição
-- humana anterior sem relação alguma com esta mudança de quantidade.
--
-- Efeito real: o revisor (camposMudadosPelaEquipe, revisaoPura.ts, issue #389) lê
-- esse audit_logs errado, pensa que "uma PESSOA mudou a quantidade à mão" e nunca
-- mais corrige esse campo sozinho — mesmo com prova literal e certeza alta do
-- cliente nas rodadas seguintes. É o que aconteceu com +55 98 8162-8710: pediu
-- "uma passagem só" repetidas vezes e o bot nunca conseguiu corrigir (reserva
-- 8a8d4c32-9d42-4769-9311-3081aed871f5).
--
-- Agora o trigger pega o autor de quem mexeu em reservation_passengers (já vem
-- certo das RPCs: rpc_edit_reservation grava created_by/updated_by do passageiro
-- com o ator real, bot ou pessoa) e grava junto em reservations.updated_by.
--
-- Rodar depois de 01-139. Idempotente.

create or replace function public.fn_sync_reservation_quantity()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_id uuid := coalesce(NEW.reservation_id, OLD.reservation_id);
  v_ativos integer;
  -- autor de quem mexeu neste passageiro (insert ou cancelamento) — é ele quem
  -- de fato mudou a quantidade da reserva, não quem editou a reserva por último
  v_actor uuid := coalesce(NEW.updated_by, NEW.created_by, OLD.updated_by, OLD.created_by);
begin
  select count(*) into v_ativos
    from reservation_passengers
   where reservation_id = v_id
     and status <> 'cancelado';
  if v_ativos > 0 then
    update reservations
       set quantity = v_ativos,
           updated_by = coalesce(v_actor, updated_by)
     where id = v_id and quantity is distinct from v_ativos;
  end if;
  return null;
end;
$function$;

-- Conferir:
--   select pg_get_functiondef('public.fn_sync_reservation_quantity()'::regprocedure);
