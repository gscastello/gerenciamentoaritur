# Diagnóstico técnico — Evolução do Arion (Issue #841)

Base: commit `12884fd` (Arion da head, não publicado). Fonte de verdade: o código. Inspeção somente de leitura, sem testes rodados.

## Riscos confirmados (prioridade da seção 3 do prompt mestre)

| # | Risco | Evidência | Situação |
|---|---|---|---|
| 3.1 | Web executa ação vinda do navegador sem proposta persistida | `assistente/index.ts:90-91`; `useAssistente.js:17-27,99-104`; `assistenteService.js:106-107` | Confirmado |
| 3.1 | Proposta persistida só na voz (`assistente_voz_sessao`, 10 min) | `assistente-voz/index.ts:98-106,150` | Parcial |
| 3.2 | `valor_dito` vence `calcular_valor` | `_shared/assistente.ts:143,157`; regra "só se o sócio disse" só no prompt (`assistentePuro.ts:495,551`) | Confirmado |
| 3.2 | Preço vazio vira R$ 0 | `assistente.ts:778`; `rpc_bot_criar_reserva` (`156:128`) | Confirmado |
| 3.2 | Banco aceita preço de fora; `calcular_valor` não está no banco | `153` (`p_unit_price`); `62:304-305` | Confirmado |
| 3.3 | Mover e editar em duas RPCs seguidas | `assistente.ts:803` e `:827` | Confirmado |
| 3.3 | Resolver pendência em RPC e `update` separados | `assistente.ts:741,743` | Confirmado |
| 3.4 | Voz com service role pula a checagem de papel (`auth.uid()` nulo); `financeiro` incluído | `assistente-voz/index.ts:26,28,71-80`; `153:29-30`; `28`; `62:63-64,241-242` | Confirmado |
| 3.4 | Descartar rascunho pela voz pula `fn_has_role` | `assistente.ts:664` x `72:76` | Confirmado |
| 3.5 | Confirmação por regex de prefixo ("pode mudar a volta" confirma tudo) | `assistentePuro.ts:823-833`; `assistente-voz/index.ts:119-129` | Confirmado |
| 3.6 | Duas abas e dois "sim" simultâneos executam duas vezes; instruir/ensinar/resolver sem idempotência | `assistente-voz/index.ts:125`; web sem estado no servidor | Confirmado |
| 3.6 | Proposta antiga aplica diff sem conferir versão | `assistente.ts:~690` | Confirmado |
| 3.7 | Texto ao passageiro vem do modelo; barreira `problemasDaResposta` bloqueia afirmação sem gravação; sem reenvio automático | `agentePuro.ts:393-410`; `whatsappService.ts:663` | Parcial |
| 3.8 | Fila durável ausente em `12884fd` | `chatwoot-bot/index.ts:468-476`; existe em `feature/831-fila-de-mensagens` (`191-fila-de-mensagens-do-bot.sql`) | Pronta em outra branch |
| 3.8 | Agrupamento por espera fixa de 5 s | `agente.ts:67,503-507` | Confirmado |
| 3.9 | Assistente sem log próprio com quem pediu, texto da proposta e origem do valor; só `console` | `assistente.ts` | Confirmado |

## O que já existe e deve ser reaproveitado (não duplicar)

- Máquina de estados: `bot_operacoes` + `fn_operacao_transicao_valida` + `bot_transicoes` (imutável) — `database/159`, `160`.
- Proposta/pedido do atendimento: `bot_pedidos` (versão otimista, `150`); rascunhos `reservation_drafts` (`72`).
- Auditoria antes/depois: `audit_logs` via `fn_audit_trigger` (`01:502-516`), na mesma transação.
- Idempotência de criação: `uq_reservations_wa_message` (`01:275`), `fn_reivindicar_mensagem` (`152`), chave `assistente-<id>`.
- RPCs do bot atômicas, com `fn_bot_pode_agir`: `rpc_bot_alterar_reserva` (`169`), `rpc_bot_cancelar_reserva` (`157`).
- Tarefas `bot_tarefas` (`162`), lições `bot_learnings` (`64`, `176`), revisor `revisoes_reservas` (`97`).
- Frontend: Assistente é folha sobreposta (`App.jsx:1269-1271,1363-1372`); Arion é painel em Sistema (`SistemaArion.jsx`); motion em `ui/motion`; paleta `C` em `tabShared.jsx:55-75`.

## Pontos fora do prompt que mudam o plano

- Não há asset visual do Arion; toda arte nova precisa de aprovação do dono.
- `docs/regras/visual.md` fixa o vermelho da marca e proíbe mudar o Início. O âmbar do Arion deve ficar restrito à tela dele.
- A auditoria anterior diz que a função `assistente` ainda não foi publicada; o risco web pode ser só de código hoje. Conferir o deploy antes de priorizar.

## Não verificado

Corpos completos de `rpc_cancel_reservation`, `rpc_move_reservation`, `rpc_edit_reservation`, `rpc_ensinar_ao_bot`, `rpc_resolve_support_ticket`; chamadores Deno que montam `p_args`/`p_details`; SQL da branch 831 contra seus testes; estado de deploy de `assistente-voz`. Nenhum teste rodado.
