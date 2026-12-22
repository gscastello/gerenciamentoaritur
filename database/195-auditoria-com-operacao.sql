-- 195-auditoria-com-operacao.sql — Arion, Fase 1 (#841), passo 1.3: audit_logs sabe de qual operação veio a mudança
--
-- Quem pediu, quem confirmou, motor e correlation_id ficam em bot_operacoes (193); o antes/depois linha a linha continua em
-- audit_logs, gravado pelo mesmo gatilho e na MESMA transação da operação. Esta migração só liga as duas pontas:
-- o executor (196) faz set_config('app.operacao_id', <id>, true) e toda linha de auditoria gravada depois, na mesma transação,
-- leva esse id. Fora de uma operação o setting não existe e a coluna fica nula.
--
-- Decisão sobre o plano: em vez de recriar fn_audit_trigger (compartilhada por reservations, reservation_passengers, payments,
-- trips e financial_entries) e cada insert manual em audit_logs das RPCs do bot (rpc_bot_*, rpc_instruir_sobre_cliente...),
-- o id entra pelo DEFAULT da coluna: um ponto só, cobre os gatilhos E os inserts manuais, e nenhuma função em uso é reescrita
-- (o risco 7 do plano era justamente errar a cópia dessas funções). O default só vale para linhas novas: sem reescrever a tabela.
-- Sem chave estrangeira de propósito: audit_logs é só de inserção e não deve travar nem ser travada por bot_operacoes.
-- Aditiva e idempotente.

alter table public.audit_logs add column if not exists operacao_id uuid;
alter table public.audit_logs alter column operacao_id set default nullif(current_setting('app.operacao_id', true), '')::uuid;
create index if not exists idx_audit_operacao on public.audit_logs (operacao_id) where operacao_id is not null;
