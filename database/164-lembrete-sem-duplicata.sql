-- 164-lembrete-sem-duplicata.sql — Arion 2.0, fase 5 (P4, classe A)
--
-- Impede no banco o segundo envio do mesmo aviso AUTOMATICO (rotina) à mesma reserva: duas rodadas
-- sobrepostas do lembrete-viagem/avisar-passageiros liam "ainda não avisou" ao mesmo tempo e enviavam
-- duas vezes. Índice único parcial em (reservation_id, tipo) para status 'enviado'/'sem_conversa'.
--
-- Só a rotina (enviado_por nulo): o envio manual da equipe (enviado_por preenchido) pode, de
-- propósito, repetir um aviso (ex.: horário que mudou). Com esse recorte não há duplicata antiga
-- (conferido em 2026-12-15: 0 pares duplicados da rotina; o único par duplicado geral é manual),
-- então não precisa de corte por data.
--
-- Fuso: o pg_cron do projeto roda em GMT (cron.timezone); o fuso operacional é America/Fortaleza.
-- Esta migração não mexe em agendamento. Idempotente.

create unique index if not exists uq_avisos_passageiros_rotina_enviado
  on public.avisos_passageiros (reservation_id, tipo)
  where enviado_por is null and status in ('enviado', 'sem_conversa');

-- Teste (rode com rollback; esperado: erro final "OK_ROLLBACK recusados=1"): dois 'enviado' iguais da
-- rotina -> o segundo recusado; fora_da_janela, falhou e envio manual (enviado_por) não colidem.
--   do $$ declare r uuid; n int := 0; begin
--     select reservation_id into r from avisos_passageiros limit 1;
--     insert into avisos_passageiros(reservation_id,trip_date,direction,texto,status,tipo,modo)
--       select r,trip_date,direction,'t','enviado','em_rota','texto' from avisos_passageiros where reservation_id=r limit 1;
--     begin insert into avisos_passageiros(reservation_id,trip_date,direction,texto,status,tipo,modo)
--       select r,trip_date,direction,'t','enviado','em_rota','texto' from avisos_passageiros where reservation_id=r limit 1;
--       raise exception 'SEGUNDO NAO FOI RECUSADO'; exception when unique_violation then n := n + 1; end;
--     raise exception 'OK_ROLLBACK recusados=%', n; end $$;
