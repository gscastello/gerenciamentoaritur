# Testes de integração e recuperação no banco (Fase 7)

Cada arquivo `.sql` é UM bloco `do $$ ... $$` que cria os próprios dados sintéticos (telefones `989000...`, nomes
"Teste Sintetico ...", viagens em 2099, chaves `teste-*`), exercita as RPCs reais e termina SEMPRE com
`raise exception 'OK: ...'`. A exceção final desfaz a transação inteira: nada é gravado.

- Resultado esperado: erro `P0001: OK: <tema>`.
- Qualquer outra mensagem é falha: `P0004 assertion failed` traz o texto da asserção que quebrou; `ACHADO: ...` e `BUG: ...`
  marcam problemas reais já conhecidos (arquivos `*b`/`04b`/`05b`, abaixo).

## Como rodar

Supabase MCP: cole o conteúdo do arquivo em `execute_sql` (projeto `szwnsacgpsvioswrelqo`). O MCP devolve o `raise` como erro:
é esse erro `OK: ...` que indica sucesso. Com `psql`: `psql "$DATABASE_URL" -f database/tests/NN-arquivo.sql` e leia a última mensagem.
Rodam como `postgres` (superusuário); os testes de papel usam `set local role authenticated|anon` e
`request.jwt.claims` só dentro do bloco. Nada aqui usa IA, secrets, deploy nem manda mensagem a passageiro.

## O que cada arquivo prova

| Arquivo | Prova | Resultado (15/12/2026) |
|---|---|---|
| `01-alteracao-atomica.sql` | `rpc_bot_alterar_reserva`: sucesso (qtd, viagem+qtd) com auditoria na mesma transação; quantidade acima das vagas, destino cheio, forma de pagamento inválida, direção inválida (exceção no meio) e reserva inexistente não mudam nada (reserva idêntica antes/depois) | `OK: alteração atômica viagem+quantidade` |
| `01b-bug-viagem-cancelada.sql` | Mover para viagem com `trips.status = 'cancelada'` é recusado (`VIAGEM_CANCELADA`) | `OK: viagem cancelada recusada como destino` (corrigido pela migração 169, 15/12/2026) |
| `02-idempotencia.sql` | Mesma chave 2x = 1 reserva (`idempotent_replay`); chaves Ida/Volta = 2 reservas; chave nova sem autorização = `RESERVA_DUPLICADA`; compra adicional com `permitir_duplicada` passa; `rpc_operacao_registrar` 1 linha por chave e `concluida` não volta atrás | `OK: idempotência de criação e de operação` |
| `03-trava-na-viagem.sql` | A soma que passa da capacidade é recusada com a ocupação real do banco (`CAPACIDADE_EXCEDIDA`), sem reserva órfã; a última vaga ainda é vendida; viagem cheia = 0 vaga; a trava é `for update` na linha da viagem | `OK: trava na viagem impede passar da capacidade` |
| `04-autorizacao-do-bot.sql` | `fn_bot_pode_agir`: ia libera; conversa humano, modo geral `manual`, equipe há menos de 10 min, piloto ligado e fora da lista, conversa inexistente/apagada recusam; criar, alterar e cancelar devolvem `BOT_NAO_PODE_AGIR` sem mudar nada; humano assumindo entre a checagem e a gravação é recusado | `OK: autorização do bot por modo, equipe, piloto e troca no meio` |
| `04b-achado-sombra-sem-trava-no-banco.sql` | Com o modo geral `sombra` (o que está em produção), `fn_bot_pode_agir` deveria recusar | **FALHA de propósito (ACHADO 2, NÃO corrigido de propósito)**: `ACHADO: modo geral sombra não é barrado por fn_bot_pode_agir` |
| `05-cancelamento-nao-apaga.sql` | Cancelar = UPDATE de status (linha e passageiros continuam, sem `deleted_at`); `anon`/`authenticated` sem DELETE/UPDATE em reservas; DELETE real como `authenticated` e `anon` dá `insufficient_privilege` | `OK: cancelamento é UPDATE de status e DELETE é negado a anon/authenticated` |
| `05b-achado-truncate-authenticated.sql` | Nenhuma tabela de `public` aceita TRUNCATE de `authenticated` | `OK: nenhuma tabela de public aceita TRUNCATE de authenticated` (corrigido pela migração 169, 15/12/2026) |
| `06-tarefas-e-recuperacao.sql` | `bot_tarefas`: iniciar idempotente; em_execucao antiga é retomada sem duplicar; backoff 2 min, 4 min e teto de 60; escalada gera UMA pendência e UMA notificação (165), repetir não duplica; `fn_vigiar_tarefas` cria UMA tarefa para operação parada e a 2ª rodada cria 0; transição inválida, concluída mutável, mudar chave e DELETE recusados; `bot_transicoes` sem UPDATE/DELETE e com o histórico completo | `OK: tarefas, backoff, escalada única, vigia idempotente e histórico imutável` |
| `07-permissoes.sql` | `anon` sem EXECUTE em nenhuma `rpc_bot_*`/`rpc_tarefa*`/`rpc_licao*`/`rpc_arion*`/`rpc_operacao*`/`fn_*` interna (lista por query); `authenticated` só no conjunto exato de RPCs de painel; escrita do bot só `service_role`; admin passa e não-admin é barrado | `OK: anon sem EXECUTE, authenticated só nas RPCs de painel, admin passa, não-admin barrado` |
| `07b-papel-sem-cadastro.sql` | Login válido que não está em `users` (`fn_has_role` = NULL) é barrado nas RPCs de painel (issue #727). A migração 167 já está aplicada para tarefas, lições e Arion; faltou `rpc_bot_acerto` | **FALHA (ACHADO 4)**: `ACHADO: login sem cadastro passa a guarda em: {rpc_bot_acerto}` |
| `08-telefone.sql` | `fn_normalizar_telefone`; com e sem nono dígito, com 55, `+`, máscara e zero à esquerda casam o mesmo cliente; reserva por qualquer forma reaproveita o cliente (nenhum duplicado); telefone curto é recusado | `OK: telefone com e sem nono dígito casa o mesmo cliente` |
| `12-aviso-e-ficha.sql` | Janela de 2 h (segunda sai antes), aviso "em cima da hora" sem repetir, ficha preenchida pelas reservas e item arquivado não volta (182/183) | `OK: aviso em cima da hora e ficha` |
| `14-propostas-do-assistente.sql` | Proposta persistida do Assistente (193-196, #841): criar por id grava 1 reserva e a operação com motor, quem pediu/confirmou e correlation_id, e `audit_logs.operacao_id`; confirmar de novo devolve o resultado anterior (replay); proposta de outro usuário, vencida, papel financeiro, só leitura, usuário inexistente e `p_actor` sem service_role são recusados; `authenticated`/`anon` sem EXECUTE; mover+editar que falha (quantidade acima das vagas, "Quantidade inválida", viagem cancelada) deixa a reserva IDÊNTICA; reserva alterada depois da proposta e preço que mudou expiram; valor fora da tabela só com exceção aprovada; sem preço na tabela nunca vira R$ 0; resolver pendência grava `resolved_by`; estado final não volta e proposta não se apaga | a rodar no job SQL (#834): `OK: propostas persistidas, executor atômico com trava, replay, papel verificado, preço e auditoria` |
| `15-excecao-de-preco.sql` | Exceção de preço (194): atendente pede, só admin aprova (inclusive a própria, decisão D2 sem resposta do dono); justificativa obrigatória; pendente não autoriza; decidida não muda; vale só para a proposta e os valores aprovados; auditada | a rodar no job SQL (#834): `OK: exceção de preço pedida pelo atendente, aprovada só por admin, ligada à proposta, auditada e sem reaproveitamento` |
| `19-achados-da-revisao-fase1.sql` | Revisão da Fase 1 (#841): pago sem valor usa o total (sem preço falha `PAGAMENTO_SEM_VALOR`); duas propostas de criação do mesmo passageiro (inclusive sem o nono dígito) criam só uma, `permitir_duplicada` passa; quantidade sem preço deixa o total nulo; reenvio escala para a equipe e o texto sai da tarefa; `p_substituir` troca a proposta antiga do mesmo alvo | `OK: pagamento com valor, duplicata por duas propostas, quantidade sem preço, escalada e texto removido` |
| `20-correlacao-do-assistente.sql` | Correlação do Assistente (201, #841): proposta, `bot_operacoes`, `audit_logs` (pela operação) e `assistente_uso` com o mesmo `correlation_id`; `rpc_assistente_historico` só do próprio usuário (outro usuário nunca vê), sem telefone/nome/args, limite 1 a 50, `authenticated`/`anon` sem EXECUTE, ator nulo ou inexistente recusado | `OK: correlação única em proposta, operação, auditoria e uso; histórico só do próprio usuário, sem dado do passageiro, com limite` |
| `21-conversas-do-assistente.sql` | Conversas do Assistente (202, #841 Fase 3): só `service_role` insere (texto até 4000, origem web/voz); ninguém atualiza nem apaga; `authenticated` lê só as suas (RLS), `anon` nada; `rpc_assistente_conversas` só do próprio usuário, ordenada por dia e correlação, limite 1 a 200 e 30 dias, ator nulo/inexistente recusado, `authenticated`/`anon` sem EXECUTE; a purga remove mais de 30 dias, mantém as recentes e está agendada | `OK: conversas do Assistente: escrita só service_role, cada usuário vê as suas, sem update/delete, 30 dias com purga agendada, limite de 200` |
| `23-conhecimento-risco-e-portao.sql` | Risco e portão do conhecimento (204, #841 Fase 4): casos de risco iguais aos do TS; ensino simples fica ativo; regra crítica nasce proposta; ensino diferente de lição revisada/ativa vira `proposed_content` (não sobrescreve); prévia; `rpc_licao_decidir` só admin (sem teste, sem replay, replay reprovado ou de outro texto = recusa); update direto de crítica sem requisitos = `LICAO_CRITICA_SEM_TESTE`; texto novo apaga teste e replay; reversão passa; lição antiga ativa não regride; instrução crítica de cliente só admin; nenhuma função de autorização lê lição | `OK: risco conferido pelo código, crítica nasce proposta, ...` |
| `24-replay-da-licao.sql` | Replay da lição (205, #841 4.3): replay do mesmo texto sobrevive ao reteste; conflito de política não trava o portão; `codigo`/`motivo` validados; só `aprovado` libera | `OK: replay do mesmo texto sobrevive ao reteste, ...` |
| `25-memoria-administrativa.sql` | Memória administrativa do Arion (206, #841 4.7): casos de validação iguais aos do TS (tamanho, categoria, telefone/8+ dígitos, tempo relativo sem validade); crítica só admin e nasce em `revisao`; global só admin; cada pessoa vê/corrige/remove só as suas; remoção apaga o texto e a auditoria nunca guarda o texto; limite de 200 por pessoa; RLS e sem escrita direta (nem `service_role`); nenhuma outra função nem política lê a tabela | `OK: memória validada pelo servidor, ...` |
| `26-memoria-pela-conversa.sql` | Memória pela conversa (207, #841 4.8): `fn_assistente_pode` dá `memoria_*` só a admin e atendente (financeiro, motorista e nulo não); propor não grava; confirmar grava com o ator, a operação (`acao`, motor, quem pediu/confirmou, correlação) e `audit_logs.operacao_id`; confirmar de novo = replay sem gravar de novo; corrigir guarda o anterior; memória que mudou depois da proposta (ou proposta sem versão) expira `MEMORIA_MUDOU` sem mudar nada; remover apaga o texto e a auditoria não o guarda; atendente não propõe crítica nem global nem sobre memória alheia; crítica do admin nasce em `revisao`; proposta crítica inserida direto falha no executor; telefone e tempo sem validade recusados ao propor; limite vira `falhou` com o código; vencida e recusada não gravam; só service_role executa; só as RPCs da memória leem a tabela | `OK: memória pela conversa: ...` |
| `27-privacidade-das-propostas-de-memoria.sql` | Privacidade das propostas de memória (208, #841): remover a memória (por proposta ou direto) apaga o texto das propostas ligadas (args e resumo) e o hash fica; recusar, expirar, substituir e falhar apagam na hora; operação, transição e auditoria sem o texto; resto da proposta idêntico; proposta que aguarda, de outra memória ou que não é de memória intacta; imutabilidade segue (sinal ligado não libera outro campo); só `service_role` executa | `OK: proposta de memória perde o texto ao remover a memória, ...` |
| `28-analises-do-arion.sql` | Análises do Arion por tema (209, #841 5.1): só `service_role`; admin verificado (atendente, financeiro, ator nulo ou desconhecido recusados em todos os 11 temas); tema e janela inválidos recusam (`TEMA_INVALIDO`, `JANELA_INVALIDA`); banco vazio: toda medida `valor null, amostra 0`, nenhum item (nunca zero); desempenho com janela anterior e variação, só motor Arion; transferências e perguntas sem resposta agrupadas, com telefone e e-mail removidos; erros repetidos, falhas, alterações e cancelamentos separados por motor e por quem fez (campos mudados sem valores); pendentes só com primeiro nome; no máximo 20 itens; nenhuma chave `phone`/`telefone` e nenhum número de passageiro na saída | `OK: análises do Arion: ...` |

Rodadas em 15/12/2026 no projeto de produção, todas dentro de transação desfeita. `whatsapp_messages` e
`avisos_passageiros`: nenhum teste insere nelas; `avisos_passageiros` ficou em 1.041 antes e depois. `whatsapp_messages` subiu 9
linhas durante a sessão, todas `inbound` de passageiros reais chegando ao vivo (conferido: nenhuma `outbound`, nenhuma chave `teste-`).
Depois das rodadas: 0 reservas, tarefas ou conversas de teste restantes.

## Achados (1 e 3 corrigidos pela migração 169 em 15/12/2026; 2 e 4 abertos)

1. **BUG 1 (01b)**: `rpc_bot_alterar_reserva` aceita mover a reserva para uma viagem com `trips.status = 'cancelada'` (que não
   esteja com `deleted_at`). Prova: o teste devolve `{"success": true, "message": "edited"}` e a reserva muda de `trip_id`. A checagem
   de vagas olha só ocupação e `sales_closed_at`; nem `fn_vagas_para_o_bot` nem o gatilho de capacidade olham o status da viagem.
2. **ACHADO 2 (04b)**: `fn_effective_attendance_mode` só trata `manual` como humano. Com `settings.attendance_mode = {"mode":"sombra"}`
   (valor de hoje em produção) `fn_bot_pode_agir` devolve NULL e `rpc_bot_criar/alterar/cancelar` gravam. A recusa em sombra depende só do
   TS (a 156 diz isso). Falta defesa em profundidade no banco.
3. **ACHADO 3 (05b)**: a role `authenticated` tem TRUNCATE em 55 de 77 tabelas de `public` (inclui `reservations`). RLS não cobre
   TRUNCATE; a API do Supabase não o expõe, então só serve a quem tiver conexão direta com essa role. Sugestão:
   `revoke truncate on all tables in schema public from anon, authenticated`.
4. **ACHADO 4 (07b)**: `rpc_bot_acerto` ainda usa `if not fn_has_role(...)` sem `coalesce(..., false)`. Um login sem cadastro em `users` recebe
   a precisão do bot e os nomes da equipe que corrigiu. Mesma lacuna da #727 (PR #728, migração 167), que não incluiu esta função.

## Limitações

- **Não é corrida real.** Tudo roda numa sessão só; a "concorrência" é a mesma conexão chamando em sequência. Prova-se a REGRA (a trava na
  viagem é `select ... for update` em `fn_check_trip_capacity`, sem `pg_advisory_xact_lock`) e que o lock de linha existe, não a espera
  entre duas conexões. Isso exigiria duas sessões em paralelo (teste de carga).
- "Humano assume entre a checagem e a gravação" também é em série: muda o modo e chama a gravação. O `for share` de `fn_bot_pode_agir`
  que serializa com `rpc_transfer_to_human` só se prova com duas conexões.
- O teste 06 depende de `pg_cron`/`pg_net` existirem (o vigia os lê) e de o vigia não estourar o teto de 50 avisos por rodada; a operação de teste
  tem 10 anos de atraso para ser a primeira da fila.
- Os testes de papel usam `set local role` e `request.jwt.claims`; o `auth.uid()` do Supabase lê essas configurações.
- `01b` e `05b` passam desde a migração 169. `04b` e `07b` seguem falhando de propósito até o banco ser corrigido (04b: ver abaixo; 07b: `rpc_bot_acerto`).
- **04b não foi corrigido**: no modo geral `sombra` o piloto (`bot_autonomia.piloto`, `noPiloto` em `chatwoot-bot/index.ts`) e o Agendado gravam de propósito pelas mesmas `rpc_bot_criar/alterar/cancelar_reserva`, que chamam `fn_bot_pode_agir`. Recusar sombra no banco as quebraria. Alternativa: parâmetro `p_origem` (agente_autonomo x piloto/agendado), decisão do dono.
