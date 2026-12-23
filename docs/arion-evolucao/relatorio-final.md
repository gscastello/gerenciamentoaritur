# Relatório final — Arion, centro de comando (Issue #841)

Branch `feature/841-arion-centro-de-comando`, 97 commits desde `12884fd` (o Arion da head).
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

## 2. Migrações (só arquivos, 193 → 216)

193 propostas · 194 exceção de preço · 195 auditoria · 196 executor · 197 sem preço zero · 198 comunicação · 199 reenvio · 200 quantidade sem preço · 201 correlação · 202 conversas · 203 corrigir proposta · 204 risco do conhecimento · 205 replay · 206 memória · 207 memória pela conversa · 208 privacidade das propostas · 209 análises · 210 métricas · 211 edição atômica da Agenda · 212 `rpc_bot_acerto` · 213 expirar propostas · 214 serializar propostas do mesmo alvo · 215 motor e ator do ensino · 216 retenção de 30 dias do texto das propostas.
Ordem e proibições (nunca reaplicar 196/203 depois da 207): `publicacao.md`.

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
