-- =====================================================================
-- ROTA PIRAPEMAS — 170: TOKENS E METADADOS EM ia_custos (#739)
-- =====================================================================
-- Rodar depois de 01–169. Idempotente e ADITIVA: só colunas anuláveis, sem default
-- (não reescreve a tabela). RLS, grants e rpc_custo_da_ia não mudam. Fase 8 (só registrar, US$ 0).
-- Aplicar ANTES de publicar o código que grava as colunas.
-- =====================================================================
alter table public.ia_custos
  add column if not exists tokens_entrada int,
  add column if not exists tokens_saida int,
  add column if not exists tokens_cache_leitura int,
  add column if not exists tokens_cache_escrita int,
  add column if not exists pesquisas int,
  add column if not exists chatwoot_conversation_id bigint,
  add column if not exists operacao_id uuid,
  add column if not exists latencia_ms int,
  add column if not exists ferramentas text[];
