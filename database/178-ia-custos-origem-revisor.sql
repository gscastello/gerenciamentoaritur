-- =====================================================================
-- ROTA PIRAPEMAS — 178: ORIGEM 'revisor' EM ia_custos (#799)
-- =====================================================================
-- Rodar depois de 01–177. Idempotente. Só ACEITA mais um valor no check:
-- a triagem e a resposta de "reserva de outro" não entram em revisoes_reservas.
-- rpc_custo_da_ia já soma por origem (junta com o 'revisor' de revisoes_reservas).
-- Aplicar ANTES de publicar o código que grava a origem.
-- =====================================================================
alter table public.ia_custos drop constraint if exists ia_custos_origem_check;
alter table public.ia_custos add constraint ia_custos_origem_check
  check (origem in ('agendado', 'atendente', 'bairro', 'comprovante', 'aprendizado', 'revisor'));
