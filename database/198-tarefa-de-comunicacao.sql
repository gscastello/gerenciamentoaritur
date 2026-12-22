-- 198 — bot_tarefas aceita o tipo 'comunicacao' (Arion, passo 1.8): a operação foi gravada e a mensagem ao passageiro não
-- saiu. Reaproveita o livro-razão da 162 (sem tabela nova); gravidade alta escala na hora para a pendência da equipe (D1).
-- Mantém os tipos da 173 e acrescenta um. Idempotente.
alter table public.bot_tarefas drop constraint if exists bot_tarefas_tipo_check;
alter table public.bot_tarefas add constraint bot_tarefas_tipo_check
  check (tipo in ('lembrete_rodada', 'sentinela_rodada', 'revisor_rodada', 'reconciliar_operacao', 'mensagem_parada', 'rotina_sem_rodar', 'auditor', 'comunicacao'));
