# Relatório final — Arion, centro de comando (Issue #841)

Branch `feature/841-arion-centro-de-comando`, 149 commits desde `12884fd` (o Arion da head).
**Nada foi publicado e nada foi aplicado em banco remoto** (prompt mestre, seção 14.4).

## 1. O que foi implementado

- **Segurança e integridade (seção 3):**
  - Propostas persistidas no servidor, executadas por id, uma única vez (193, 196).
  - Preço sempre do servidor; `valor_dito` nunca vence a tabela; exceção de preço é fluxo próprio com aprovação e auditoria (194).
  - Operações compostas atômicas (196, 211).
  - Papel conferido no servidor para voz e web.
  - Confirmação por intenção completa: "sim, mas na sexta" corrige, não confirma.
  - Idempotência e concorrência (214, 213).
  - Auditoria na mesma transação, com `operacao_id` (195).
  - Confirmação ao passageiro conferida contra o gravado, com reenvio automático (198, 199).
  - Fila durável de mensagens (191, ligada ao `chatwoot-bot`).
- **Arquitetura (seção 4):** roteador, contrato com `correlation_id`, isolamento dos dois motores garantido por teste de imports, uma conversa visual com históricos técnicos separados (201, 202).
- **Interface (seção 5):** tela ARION com personagem de 8 estados, saudação, acessos rápidos, conversa, cartão de operação com estado do servidor, histórico, memória e entrada por voz. Aba visível só para o admin por padrão; o Início e a barra de baixo não mudam.
- **Ensino e memória (seções 6 e 7):** lições com risco e portão de ativação crítica, replay gratuito no simulador (204, 205); memória administrativa pela conversa (206, 207, 208).
- **Supervisão (seção 8):** análises (209), métricas por motor (210), sugestões e painel de desempenho no Sistema.
- **Documentação:** `docs/regras/arion.md`, `AGENTS.md` §2 e §8, `publicacao.md`, diagnóstico e auditoria de aceite.

## 2. Migrações (só arquivos, 193 → 237)

193 propostas · 194 exceção de preço · 195 auditoria · 196 executor · 197 sem preço zero · 198 comunicação · 199 reenvio · 200 quantidade sem preço · 201 correlação · 202 conversas · 203 corrigir proposta · 204 risco do conhecimento · 205 replay · 206 memória · 207 memória pela conversa · 208 privacidade das propostas · 209 análises · 210 métricas · 211 edição atômica da Agenda · 212 `rpc_bot_acerto` · 213 expirar propostas · 214 serializar propostas do mesmo alvo · 215 motor e ator do ensino · 216 retenção de 30 dias do texto das propostas.
Depois da 216 (arquivos em `database/`, nenhum aplicado em produção): 217 base do Corretor · 218 corrigir · 219 disparo · 220 perguntar · 221 consolidar, relatório e freio · 230 vigia e auditor sem ruído · 231 piso do freio do Corretor (1.000 reservas) · 232 categoria estruturada do auditor · 233 fechar tarefas obsoletas · 234 trava por conversa (teto do agrupamento) · 235 perguntar por código (`JA_PERGUNTADO`) · 236 dados da operação do atendente · 237 porta de cruzamento em modo sombra. Não existem arquivos 222 a 229.
Ordem e proibições (nunca reaplicar 196/203 depois da 207): `publicacao.md`. **Atenção:** `publicacao.md` ainda descreve a ordem só até a 216 e precisa ser estendida até a 237 antes da publicação.

## 3. Testes e resultados (verificação final, worktree limpo)

| Item | Resultado |
|---|---|
| `deno test -A` `_shared` + `_e2e` | 1.061 passaram, 0 falharam |
| `deno check` dos `index.ts` | 13 de 13 |
| SQL local (mesmo comando do job `banco`) | 206 migrações, 0 quebradas; 36 testes ok + 04b esperado; concorrência real ok |
| Biome / knip / arch | 0 erros (86 avisos que já existiam) / limpo / 0 violações |
| Vitest | 733 passaram (70 arquivos) |
| Build | ok |
| Playwright completo | 572 passaram, 46 pulados, 2 falharam no mobile (`endereco-de-costume.spec.js:56` e `lista-ordenar.spec.js:133`); cada uma passou sozinha na repetição (instáveis sob carga, fora do escopo do Arion) |
| Stryker (`src/domain`, mínimo 75) | arion 86+, conhecimento 96, memória 94,5, desempenho 94,5, assistente 82 |

## 4. Riscos conhecidos

1. **Atendente de WhatsApp sem a rodada completa de avaliação.** A branch muda `agente.ts` (conferência barra divergência e cai na confirmação do gravado), o preço vazio (nulo, não R$ 0) e a fila do `chatwoot-bot`. O replay do simulador cobre só 41 de 1.469 casos (leituras guardadas velhas). O substituto gratuito (`comunicacaoCorpus.test.ts`, 1.193 respostas reais) mostra 1 barramento em 145 respostas com gravação, e é o acerto verdadeiro. **Não publicar o atendente antes da sua rodada.**
2. Lacuna aceita: frase que abre outro trecho antes de "posso confirmar?" fica sem conferência de data. O contexto dos trechos já gravados agora é passado pelo `agente.ts`.
   Observação do runner SQL: as migrações 96, 155 e 168 (anteriores a este trabalho) são toleradas no banco local; a 168 aborta com 'Esperava 31 funções, reescreveu 25'. Não foi investigado se ocorre também em produção.
3. Concorrência, RLS e `pg_cron` provados só no Postgres local. O job `banco` do CI nunca rodou no GitHub (Linux).
4. Janela de publicação: o app antigo manda `modo:"executar"` e a função nova recusa (400). Seguir a ordem de `publicacao.md`.
5. Privacidade: `assistente_conversas` guarda nomes por 30 dias (decisão do dono); as propostas decididas passam a seguir a mesma retenção (216, não aplicada em produção).
6. ~293 lições antigas ativas não passaram pelo portão novo.
7. Entrada acima do teclado no iPhone e layout em celular real não foram testados em aparelho.

## 5. Pendências

- Agrupamento (§3.8): janela configurável (`BOT_ESPERA_MS`, padrão 5000) que reinicia a cada mensagem; o teto (`BOT_ESPERA_TETO_FATOR`, desligado) usa a trava por conversa (`database/234`, aplicar antes de ligar).
- Retomar operação (`propor_retomar_operacao`): só para propostas do Assistente; operações do atendente sem proposta não são retomáveis; handler sem teste automatizado com banco.
- Exceção de preço agora tem tela (Sistema › Arion, só admin); o admin pode aprovar a própria exceção (decisão 'vale').
- Voz lê o banco com service role, sem RLS por trás (barreira é a tabela de papéis).
- Piloto controlado e retirada da interface anterior do Assistente: **não feitos**; o Assistente antigo continua acessível como fallback.
## 5.1 Pendências decididas pelo dono (delegou, 23/12)

- **Retenção das propostas: resolvida na migração 216** (arquivo; aplicar na ordem de `publicacao.md`). Toda proposta decidida há mais de 30 dias perde nome, telefone, endereço e texto livre de `args` e `resumo`; ficam tipo, usuário, estado, datas, ids, resultado, chaves estruturais e o hash do que saiu. Nunca toca `aguardando`. Cron diário 03:50.
- **Logotipo "ARION" em maiúsculas: fica.** É a marca (wordmark); exceção registrada em `visual.md` e `arion.md`.
- **Replay de lição em produção: o agente não grava.** O dono cola o código do relatório do replay na tela de lições; passo a passo em `replay-de-licao.md`.

## 6. Próxima etapa

1. Dono decide as pendências acima e roda a avaliação do atendente.
2. PR com `Closes #841`; CI verde (inclui o job `banco`).
3. Publicar na ordem de `publicacao.md`, ligar a tela só para o admin, rodar o piloto, e só então retirar a interface anterior.

## 7. Corretor automático de reservas (`corretor-automatico.md`, migrações 217 a 221, 230 a 235)

- Projeto e código: uma rotina do Claude Code na nuvem lê a fila de sinais de erro (US$ 0 de API), manda achados no formato do revisor, e a Edge Function `corretor` decide com `decidirRevisao`/`decidirCancelamentos` (regra única) e grava por RPC transacional (`fn_corretor_corrigir`, 218). Ator "Bot WhatsApp", `motor = 'corretor'`.
- Começa em **modo sombra** (`settings.corretor.modo = 'sombra'`, todas as categorias em `sombra`): roda a transação inteira e desfaz no fim. Nunca cancela sozinho (quem cancela é o revisor).
- 220 e 235: o Corretor pergunta ao cliente, uma pergunta por código e por reserva; a mensagem fica como tarefa `comunicacao` aguardando liberação (`aviso_liberado` e `pergunta_liberada`, ambos `false` por padrão). 231: o freio tem piso de 1.000 reservas (1 erro isolado não derruba o Corretor; 2 erros em 14 dias sim). 236: dados da operação do atendente. Criar reserva que faltou fica fora da v1.

## 8. Limpeza de pendências em produção (`auditoria-pendencias.md`)

Auditoria de 23/12 só com `select`; **aplicada em produção em 24/12 por decisão do dono**: 99 propostas de lição recusadas, 3 lições duplicadas arquivadas, 148 tarefas encerradas, 1 correção descartada e 2 viagens de 25/12 canceladas (a equipe avisou os clientes que não há viagem no Natal). Ficaram para o dono: 4 lições propostas corrigidas (juntam 13), a da4142cc (Beira Rio = Provisória; já respondido: sim, é a mesma), 7 correções reais abertas e 3 tarefas reais (a equipe confere antes da viagem).

## 9. Método de avaliação com Claude (`avaliacao-com-claude.md`, `avaliacao-rodada-1.md`, `avaliacao-rodada-2.md`)

- Sem API paga: respondentes são subagentes do Claude Code (Haiku e Sonnet); a nota é do código, o respondente é cego, a comparação é pareada base × nova e idempotente por chave.
- **Agendado: 0 erro novo em 1.469 casos depois de d857bda** (determinístico, sem IA). A rodada 1 achou 1 erro novo no Agendado (b18a7bc6, `datasEscritas` lia o "12" de "26/12" como outro dia); a correção é a d857bda.
- **Atendente NÃO foi avaliado por completo.** Rodada 1: 96 de 1.469 terminados, REPROVADA (G2). Rodada 2: 89 de 120 na versão `aae89d8`, parada pelo limite de 5 h, INCOMPLETA; 1 candidato (0778ec58) sem as 5 repetições; a versão foi superada por 131eef4, 585eebe, d8c29ff e a porta de cruzamento. Rodada no HEAD final: não iniciada. Amostra estratificada: não iniciada. G4, G5 e G7 não medidos; G6 teve acessos proibidos em lotes que foram para a quarentena.
- **A rodada mede regressão (nova contra base), não acerto absoluto.** Um "certo" não prova que o atendente acerta no ar.

## 10. Erro da cidade da Volta de 24/12 (#852/#853)

Uma Volta foi lançada e confirmada ao cliente na cidade errada (4ae9f03a, já corrigida à mão pela equipe). O cliente respondeu só o nome de uma rua que existe no mapa das duas cidades mas só tem reservas em Pirapemas. **Causa:** `cidadeDeducaoContraCostume` só descartava a cidade lida contra um costume registrado; sem costume, a cidade lida sem prova passava, e o revisor corrigiu só o endereço. **Correção:** 131eef4 e 585eebe (#853): sem costume, as pistas (`cidadeDaVoltaPelasPistas`) decidem antes da cidade lida; sem pistas, a cidade sem prova sai e vira pendência `cidade` (pergunta ao cliente); o revisor abre pendência (nunca corrige sozinho) quando o ponto contraria as pistas. Testes em `rascunhoPuro.test.ts` e `revisaoPura.test.ts`. Falta transformar a correção do dono em caso (`rpc_caso_da_correcao`).

## 11. Erros que voltam, ordens do dono e porta de cruzamento

- `erros-que-voltam.md` (24/12): 51 correções em `bot_correcoes`, nenhuma resolvida; das 16 de 10/12 em diante, nenhuma virou caso; dos 33 casos de origem `correcao`, 24 nunca foram avaliados. Padrões P0: Agendado não lançou ou lançou só parte, cancelamento pedido e não feito, sentido trocado. Para o dono conferir: 6 reservas com erro e 16 com dúvida do auditor, mais 3 candidatas por assinatura (§5 do arquivo).
- `docs/regras/ordens-do-dono.md`: **108 ordens: A (impostas por teste) 55, B 34, C 13, D (contraditas ou que voltaram) 6.** Metade ainda não é imposta. Contradições abertas incluem O-001 (cruzar tudo antes de agir), O-002 (cidade da Volta nunca pelo nome da rua), O-034 (cancelamento pedido tem de ser cumprido), O-067 e O-068.
- `porta-de-cruzamento.md` e `auditoria-retroativa-cruzamento.md`: auditoria só de leitura nos últimos 90 dias (1.341 Voltas com cidade; 26 reservas com a cidade trocada depois de gravadas, 17 vindas do leitor). Projeto em duas camadas: dossiê de evidências antes da decisão e porta determinística (gatilho em `reservations`, migração 237) depois. A porta existe **em modo sombra**.
- `erros-reais-pendentes.md`: corrigidos em código com teste: encomenda da Volta com lugares trocados (6ffc6e98, a14c86c2) e duas datas no mesmo pedido (5daf7ee2, 8b2d4183). Pronto e desligado: pergunta do dia da semana na véspera (69a9409c, `BOT_PERGUNTA_DIA_DA_VESPERA`).

## 12. O que só o dono pode fazer

1. Autorizar ("sim") a aplicação das migrações 193 a 237 e a publicação das Edge Functions, na ordem de `docs/arion-evolucao/publicacao.md` (estender a ordem até a 237; antes, a rodada completa do atendente).
2. Criar a rotina na nuvem do Corretor, a variável `CORRETOR_TOKEN` e guardar `corretor_routine_id` e `corretor_fire_token` no Vault (secrets são manuais).
3. Ligar `aviso_liberado` e `pergunta_liberada` (ambos `false` por padrão).
4. Em Sistema > Lições: aprovar as 4 lições corrigidas e decidir a da4142cc (Beira Rio = Provisória; resposta já dada: sim, é a mesma).
5. Conferir as reservas listadas em `erros-que-voltam.md` e `auditoria-retroativa-cruzamento.md`.
6. Piloto em aparelho real (entrada acima do teclado no iPhone, layout em celular).
7. Decidir: `BOT_PERGUNTA_DIA_DA_VESPERA`, emoji (O-067), janela de silêncio (O-068) e a retenção de 90 dias.
8. Trocar a base do PR #844 para `main` quando a head entrar.

## 13. Limites conhecidos honestos

- A porta de cruzamento está **só em sombra**: carimba e mede, não barra.
- O modo `aplicar` do Corretor não trata `PORTA_CRUZAMENTO` nos motores (o tratamento por motor é o passo 6 do plano da porta); por isso só `sombra` é seguro hoje.
- O atendente não teve rodada completa de avaliação (§9).
- RLS e concorrência provadas só no Postgres local; o job `banco` do CI nunca rodou no GitHub.
- O dossiê para a IA (`ced42aa`, montagem pura) **não está ligado**: as instruções só mudam depois da rodada aprovada.
- A tabela de testes da §3 é da verificação anterior; não foi refeita para os commits novos.
