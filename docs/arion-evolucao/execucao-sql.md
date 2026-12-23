# Execução real das migrações 193-203 e dos testes SQL (#841)

Rodado em 22/12/2026 num Postgres local descartável (npm `embedded-postgres`, PG 18 para Windows). Nenhum banco remoto, produção ou
Supabase MCP foi tocado.

## Como rodar

```bash
cd docs/arion-evolucao/ferramentas
npm ci                                   # embedded-postgres e pg, versões fixas no package-lock.json
node sql-local-run.mjs --concorrencia    # ~3 a 5 min; sem --concorrencia pula o script de duas conexões
```

O runner sobe um Postgres descartável (diretório temporário, porta `PGPORT` ou 54329), copia sozinho os stubs de `pg_cron`/`pg_net`
para a pasta de extensões, aplica `database/01..última` em ordem numérica, roda `database/tests/*.sql` e, com `--concorrencia`,
o `sql-local-concorrencia.mjs` com o servidor ainda de pé. Argumento opcional: caminho de outro repo/cópia de `database/`.
Mesmos critérios do `scripts/sql-ci.sh` do #834 (migrações toleradas: 96, 155 e 168). Diferenças: driver `pg` (não há `psql` no
Windows) e `search_path` = `"$user", public, extensions`.

### Job "Banco (SQL)" do CI

`.github/workflows/ci.yml`, job `banco`: `npm ci` + `node sql-local-run.mjs --concorrencia` nesta pasta, em `ubuntu-latest`, sem
Docker. Sai com código 1 se: alguma migração (fora as 3 toleradas) quebrar; qualquer teste não terminar em `OK: ...`; ou o script de
concorrência falhar. **Exceção única: `04b-achado-sombra-sem-trava-no-banco.sql`**, que falha de propósito (achado conhecido: o modo
`sombra` não é barrado por `fn_bot_pode_agir` no banco). O runner a lista em `ESPERADAS_FALHAR`, mostra a linha `esperada 04b...` e
só avisa (`AVISO`) se ela passar um dia, para tirá-la da lista. Provado localmente em 23/12/2026 (Windows): saída 0 com os 36 testes,
04b esperada, concorrência ok; e saída 1 sem a 215 (teste 35 falhando). **Não verificado**: a execução no runner Linux do GitHub
(o binário do embedded-postgres para Linux e a pasta de extensões são achados em tempo de execução, mas só o Windows foi rodado).
Os scripts de concorrência dependem de esperas curtas (lock de 2 conexões); se ficarem instáveis no CI, trocar `--concorrencia` por nada
no job e rodá-los só local.

## Resultado (após as correções abaixo)

Migrações: 192 arquivos numerados aplicados (até a 201), 0 quebrados (96, 155 e 168 toleradas como no CI).

| Teste | Resultado |
|---|---|
| 01, 01b, 02, 03, 04, 05, 05b, 06, 08, 12 | passaram |
| 07 (inclui §6, Assistente) | passou |
| 09, 10 | passaram (após ajuste do teste, abaixo) |
| 14 propostas do Assistente (inclui §m–§r) | passou |
| 15 exceção de preço | passou |
| 17 sem preço zero e comunicação | passou |
| 18 reenvio da confirmação | passou |
| 19 achados da revisão da Fase 1 (abaixo) | passou |
| 20 correlação do Assistente e histórico (abaixo) | passou |
| 04b, 07b | falham de propósito (achados 2 e 4 conhecidos) |

## O que a execução achou e foi corrigido

1. **193 e 194 (bug real)**: `revoke all ... from anon, authenticated, public` não tira o privilégio que o Supabase dá por
   padrão ao `service_role` em tabelas novas de `public`. O comentário "sem DELETE: proposta nunca se apaga" era falso: o teste 14
   (§k) viu `DELETE` passar até esbarrar na chave estrangeira. Agora `revoke all ... from anon, authenticated, public, service_role`
   antes do `grant select, insert, update`. Mesma correção em `excecoes_de_preco`. **Como ainda não foram aplicadas em produção,
   a correção entra na própria migração; se alguma já foi aplicada, rodar de novo é idempotente.**
2. **07 §2**: a lista esperada de RPCs de `authenticated` não tinha `rpc_arion_qualidade` (migração 171, protegida por admin).
3. **09**: o `insert` em `bot_observations` não passava `chatwoot_conversation_id` (NOT NULL na 64); em produção a coluna
   evidentemente difere. O teste agora informa o campo.
4. **10**: dependia de já existir um caso em `bot_casos`; agora cria o seu caso sintético velho.

## Revisão adversarial (8 achados), corrigida nas 193 e 196 e nos testes 14/15

Rodada completa em 22/12/2026: 190 migrações, 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). Cada achado tem teste que
falhou contra as migrações antigas e passa nas novas (conferido rodando os testes novos contra 193/196 de antes):

| Achado | Correção | Teste |
|---|---|---|
| 1 lançar rascunho | fecha o rascunho (lancada, reserva, quem); args têm de bater (data, sentido, telefone) | 14 §o |
| 3 preço | `PRECO_NAO_CONFERIDO` se a proposta traz preço e a tabela tem preço | 14 §m, §n |
| 4 exceção | exceção tem de ser da proposta (`proposta_id`); vínculo só de nulo para valor | 15 §9 |
| 5 apagar preço | `unit_price` nulo em `mudar` recusado ao propor e ao executar | 14 §n |
| 6 ator nulo | `decidida_por` em vencida/RESERVA_MUDOU/PRECO_MUDOU/substituída; `por = confirmado_por` nas transições da operação | 14 §q |
| 7 imutabilidade | gatilho cobre `estado_original` e `sessao`; concluida/falhou só com `operacao_id` | 14 §p |
| 8 deadlock | `40P01` e `40001` sobem (nada vira falha definitiva) | 14 §r |
| 9 testes | admin aprova a própria exceção (D2, já valia: passava antes); preço via mudar; args recusado; lançar repetido | 15 §10, 14 §n, §o, §p |

Escolha: com `preco_oficial` nulo (tabela sem preço) a conferência nula é aceita, pois o valor da proposta então só passa com exceção
aprovada; senão esse fluxo legítimo ficaria impossível. Deadlock/serialização foi provado com um gatilho temporário que lança `40001`
(não há corrida real aqui). O 14 §p no teste antigo já passava em `args`; falhava em `estado_original`.

## Segunda revisão adversarial (22/12/2026), corrigida na 196, 199, 200 e em reenvio.ts

Rodada completa local: 191 migrações, 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). `deno test` 877 ok, `deno check` ok.

| Achado | Correção | Teste (falhava antes) |
|---|---|---|
| Pago sem valor gravava R$ 0 | executor 196: sem `amount` e sem pagamento existente, usa preço x quantidade (da mesma edição); sem preço falha `PAGAMENTO_SEM_VALOR` | 19 §2 |
| Duplicata por duas propostas | executor 196: passagem do mesmo contato (com e sem nono dígito) na mesma viagem e sentido falha `RESERVA_DUPLICADA`, salvo `p_extra_data.permitir_duplicada = 'true'`; trava a viagem antes de conferir. Causa: a conferência da RPC só vale para origem `agente` ou sem chave, e a chave aqui é `assistente-<id>` | 19 §4, §4b |
| `jaEntregue` só via a chave da tarefa | `reenvio.ts`: qualquer saída da conversa depois de `bot_tarefas.criado_em` conta como entregue | reenvio.test.ts |
| Equipe na conversa fechava a tarefa calada | novo desfecho `escalar` em `rpc_comunicacao_resolver` (199) chama `fn_tarefa_escalar`; `reenvio.ts` usa para `bot_nao_pode_agir` | 19 §6, reenvio.test.ts |
| Quantidade em reserva sem preço virava total 0 | migração 200: `rpc_edit_reservation` (corpo da 62, última a redefinir) com `total_price = unit_price * quantidade` (nulo sem preço) | 19 §3 |
| Texto aprovado ficava na tarefa | 199: `dados - 'texto'` ao concluir, dispensar, escalar e esgotar | 19 §6 |
| Cartão da web: propostas velhas | `rpc_assistente_propor(p_substituir)` já substitui TODAS as pendentes do usuário na origem (inclui mesmo tipo e alvo); a Edge Function só precisa passar `true` | 19 §5 (passava antes) |

Não coberto: a conferência da 196 sem telefone usa só o nome (como a RPC); concorrência real de duas conexões segue sem teste.

## Correlação ponta a ponta (migração 201, passo 2.3)

Rodada completa local em 22/12/2026: 192 migrações, 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). `assistente_uso.correlation_id` (nulo) e
`rpc_assistente_historico(p_actor, p_limite)`: só service_role, ator verificado por `fn_ator_efetivo`, só as propostas do PRÓPRIO usuário (admin também), no máximo 50
(padrão 20), agrupadas por `correlation_id` com operação, resultado (lista fechada de campos), contagem de linhas de `audit_logs` e gasto de IA da correlação. Sem
telefone, nome nem args. `audit_logs` chega à correlação pela `operacao_id` (195). Decisão: `rpc_operacao_registrar` (Arion) NÃO ganhou `p_correlation_id`:
mudar a assinatura cria uma segunda função de mesmo nome (chamada por nome do PostgREST fica ambígua) e o contrato `Registro` do Arion não tem correlação. Teste: 20.

## Conversas do Assistente por 30 dias (migração 202, Fase 3)

Rodada completa local em 22/12/2026: 193 migrações, 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). Tabela `assistente_conversas`
(id, user_id, origem web|voz, correlation_id, papel usuario|arion, texto de 1 a 4000, criado_em), RLS de leitura só do próprio `auth.uid()`,
insert só `service_role`, sem update/delete para ninguém (privilégios revogados também de `service_role`, lição da 193). Retenção:
`fn_purgar_assistente_conversas(30)` (só o dono do banco) agendada pelo pg_cron todo dia 03:40, mesmo padrão da 191.
`rpc_assistente_conversas(p_actor, p_limite=200, p_dias=30)`: só `service_role`, ator por `fn_ator_efetivo`, só o próprio usuário, até 200
mensagens e 30 dias, agrupadas por dia (America/Sao_Paulo) e `correlation_id`. Guarda texto com nomes de passageiros por decisão do dono
(sistema interno). Teste: 21. O agendamento do cron só foi provado no stub (existência do job).

## Corrigir proposta (migração 203, Fase 3)

Rodada completa local em 22/12/2026: 194 migrações (até a 203), 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). `rpc_assistente_propor`
ganha o último parâmetro `p_substitui_id uuid default null` (a função antiga de 14 argumentos é removida com `drop function`; EXECUTE só
`service_role`; o teste 07 passou a esperar a nova assinatura). Marca como `substituida`, na mesma transação da criação, SÓ a proposta
indicada (mesmo ator, `aguardando`, não vencida, com `for update`); outra coisa: `SUBSTITUICAO_INVALIDA` ou `PROPOSTA_JA_DECIDIDA`, sem criar
nada. Teste 22: indicada substituída e outras (do mesmo usuário e de outro) intactas, histórico, replay, de outro usuário, inexistente, recusada,
vencida, atomicidade (criação que estoura não substitui), sem id = comportamento antigo, voz continua substituindo a sessão, privilégios. Atenção:
reaplicar a 196 DEPOIS da 203 recria a função de 14 argumentos ao lado da nova (chamada por nome ficaria ambígua); aplicar sempre em ordem.

## Risco e portão do conhecimento (migração 204, Fase 4)

Rodada completa local em 22/12/2026: 195 migrações (até a 204), 0 quebradas; todos os testes OK, menos 04b e 07b (conhecidas). Teste 23 novo; 07 passou a
esperar `rpc_licao_decidir` em `authenticated`; 10 passou a dar teste e replay à lição `situacao` (agora crítica). O gatilho da 176 foi substituído pelo
portão (lição crítica só `ativa` com aprovação do dono + teste offline aprovado + replay aprovado do mesmo texto, preso por `md5(content)`). Não coberto:
`rpc_caderno_do_atendente` e a trava `bot_licoes_trava` não mudaram (as ~293 ativas antigas continuam valendo); concorrência real; replay vindo do simulador.

## Memória administrativa (migração 206 e teste 25, #841 passo 4.7)

Rodada local completa em 22/12/2026: 197 migrações, 0 quebradas; todos os testes OK (inclui o novo 25), menos 04b e 07b (conhecidas); o 07 não precisou mudar.
Tabela `arion_memoria` (as nove categorias do conhecimento; estados `ativa|revisao|arquivada|removida`; escopo `pessoal|global`; risco de `fn_conhecimento_risco`).
RPCs só `service_role` com ator por `fn_ator_efetivo`: `rpc_memoria_salvar`, `rpc_memoria_estado`, `rpc_memoria_listar`; a tabela só tem SELECT por RLS (própria pessoal; global só admin),
nenhum privilégio de escrita nem para `service_role`. Servidor recusa 8+ dígitos, tempo relativo sem `expira_em` (até 90 dias) e texto de 10 a 800 letras; crítica só admin e
nasce em `revisao` (só admin ativa); 200 por pessoa e 500 globais. Remover = `removida` com o TEXTO apagado e `audit_logs` só com metadados (nunca o texto).
Decisões: sem job de purga (o texto já some na remoção; vencida só some das consultas); `rpc_assistente_decidir` e `fn_assistente_pode` NÃO mudaram (passo 4.8, migração 207);
o plano citava 8 categorias de memória e estado `expirada`: seguiu-se a ordem recebida (nove categorias do conhecimento, estado `revisao`). Não coberto: concorrência real, UI.

## Memória pela conversa (migração 207 e teste 26, #841 passo 4.8)

Rodada local completa em 22/12/2026: 198 arquivos de migração, 0 quebrados; todos os testes OK (inclui o novo 26 e o 25 ajustado), menos 04b e 07b (conhecidas).
`rpc_assistente_decidir` = corpo da 196 (nenhuma migração 197-206 o redefiniu) + o passo 5b (a memória que será corrigida ou removida trava com `for update` e
tem de estar na versão da proposta: `args.p_versao` = `atualizado_em` lido ao propor; senão `expirada/MEMORIA_MUDOU`) + os ramos `memoria_salvar`, `memoria_corrigir`,
`memoria_remover`, que só chamam `rpc_memoria_salvar`/`rpc_memoria_estado` da 206 com `p.user_id` (ator verificado por `fn_ator_efetivo`). O código da recusa da 206 vai no
começo da mensagem (`fn_memoria_exige_sucesso`) e entra na lista de códigos do `v_codigo`. `rpc_assistente_propor` = corpo da 203 + tipos novos na lista + as conferências da memória ao propor.
Novos: `rpc_memoria_obter(p_actor, p_id, p_travar)` (só service_role, mesmo recorte de visibilidade da listagem), `fn_memoria_exige_sucesso`, `fn_assistente_pode` com os 3 tipos
(admin e atendente), checks de `assistente_propostas.tipo` e `bot_operacoes.acao`. O teste 25 passou a aceitar `rpc_memoria_obter` entre as funções que leem a tabela.
Decisões: o texto da memória fica em `assistente_propostas.args/resumo` (a proposta é imutável e nunca se apaga), então a remoção apaga o texto da memória, mas a proposta que
o guardou continua com ele; o cartão de remoção mostra só 40 letras. Retenção/limpeza das propostas é decisão do dono. Aplicar sempre em ordem: reaplicar a 196 ou a 203 depois
desta devolve as versões sem memória. Não coberto: concorrência real e a execução com o modelo de IA (o Assistente escolhe as ferramentas; o teste cobre validação, cartão, rotas e papéis).

## O que o ambiente local NÃO cobre

- **RLS/Auth reais do Supabase**: `auth.users`, `auth.uid()`, `auth.jwt()`, `auth.role()` são stubs mínimos; roles `anon`,
  `authenticated`, `service_role` criadas à mão, com os mesmos privilégios padrão (default privileges de `public`).
- **Extensões**: `pg_cron` e `pg_net` são stubs (`cron.job`, `schedule`, `unschedule`, `alter_job`; `net.http_post/get` só devolvem um
  id). Nada agenda nem chama HTTP de verdade. `vault` é uma tabela simples (segredo em texto). `citext`, `pg_trgm`, `pgcrypto`,
  `fuzzystrmatch` são as reais.
- **Storage**: stub de `storage.buckets/objects`. Realtime: só a publicação `supabase_realtime` vazia.
- **Dados de produção**: banco vazio. Os testes 12/14/15/17/18 criam o que precisam; migrações que conferem o estado real (96, 155, 168) ficam
  "toleradas", como no CI.
- **Concorrência real** (duas conexões) continua não coberta, como já diz o README dos testes.
- A imagem `supabase/postgres` do CI não foi rodada aqui (sem Docker): o job do #834 segue sendo a prova final.

## 205 e teste 24 (22/12/2026, #841 passo 4.3)

Rodada local completa: 196 migrações, 0 quebradas; todos os testes OK (inclui 23 e o novo 24), menos 04b e 07b (conhecidas). O teste 23
passou a mandar `codigo` nos replays (campo novo e obrigatório). O 24 cobre: replay do mesmo texto sobrevive ao reteste, texto novo
descarta o replay, conflito de política (`exige_dono`) ativa com dono + teste + replay, teste com falha real barra, só `aprovado` libera,
`codigo`/`motivo` validados e `registrar_replay` só para `service_role`.

## Privacidade das propostas de memória (migração 208 e teste 27, #841 Fase 4)

Rodada local completa em 22/12/2026: 199 arquivos de migração, 0 quebrados; todos os testes OK (inclui o novo 27; 14, 15, 18, 19, 22 e 26 passam), menos 04b e 07b (conhecidas).
O texto de uma memória removida ficava em `assistente_propostas.args.p_conteudo` e no `resumo` (propostas imutáveis). `fn_memoria_apagar_texto_das_propostas` (security definer, só
`service_role`) troca `p_conteudo` por `texto_apagado {em, sha256}` e o resumo por um texto fixo, só em proposta de memória já decidida. O gatilho de imutabilidade (193) ganhou uma
exceção estreita (sinal local `app.apagar_texto_da_proposta` + só esse recorte de args/resumo, o resto da linha idêntico). Roda em `rpc_memoria_estado` na remoção (por onde passam o
executor e a tela) e num gatilho depois da decisão (recusada, expirada, substituída, falhou; e a própria remoção concluída). O executor 207 NÃO foi redefinido. Propostas antigas são
limpas ao aplicar. Não coberto: o texto dito na conversa (`assistente_conversas`, 30 dias); proposta `aguardando` vencida que ninguém decide (não há job que a expire); versões antigas
de uma memória corrigida seguem nas propostas enquanto a memória vive; concorrência real.

## Análises do Arion por tema (migração 209 e teste 28, #841 Fase 5, passo 5.1)

Rodada local completa em 22/12/2026 (Postgres local, porta própria): 201 arquivos de migração, 0 quebrados; todos os testes OK (inclui o novo 28), menos 04b e 07b (conhecidas).
`rpc_arion_analise(p_tema, p_dias, p_actor)`: só `service_role`; o ator vem de `fn_ator_efetivo` e tem de ser admin (`fn_arion_barrar`). 11 temas (os 10 do §8.1 mais `operacoes_pendentes` do §10).
Devolve `{success, tema, dias, desde, ate, contagens, itens (até 20), limite_itens, nota}`; cada número de `contagens` é uma Medida `{valor, amostra, fonte}` (valor null e amostra 0 = "sem dados").
Motor Arion e Assistente separados (`bot_operacoes.motor`, o `operacao_id` da auditoria); textos livres passam por `fn_arion_limpar` (sem número de telefone nem e-mail); passageiro só pelo primeiro nome.
`rpc_arion_painel` e `rpc_arion_qualidade` NÃO são chamadas (exigem `auth.uid()` e o Assistente chama pelo servidor): o tema `desempenho` recalcula as medidas das mesmas tabelas, só do Arion.
Janela fora de 1 a 90 dias recusa (`JANELA_INVALIDA`); a conversa já limita antes. Não coberto: o banco não guarda o motivo de cada transferência (o item sai "sem motivo registrado"); `lower()` das
perguntas depende do locale do banco (em produção UTF-8; o teste local usa `--locale=C` e por isso as perguntas do teste são ASCII).

## Métricas por motor (migração 210 e teste 29, #841 Fase 5, passo 5.2)

Rodada local completa em 22/12/2026: 201 arquivos de migração, 0 quebrados; todos os testes OK (inclui o novo 29; o 07 passa sem ajuste, as duas RPCs novas são só de `service_role`), menos 04b e 07b (conhecidas).
`rpc_arion_metricas(p_dias, p_actor)`: mesmas regras da 209 (só `service_role`, admin verificado, janela 1 a 90, sem telefone). Devolve `{success, dias, desde, ate, arion, assistente, nao_medido, nota}`.
Arion = `whatsapp_messages`, `bot_operacoes` motor arion, `audit_logs`, `bot_tarefas`, `ia_custos` + `revisoes_reservas.custo`; Assistente = `assistente_conversas`, `bot_operacoes` motor assistente, `assistente_propostas`,
`assistente_uso`, `audit_logs` ligados a uma operação do Assistente. Os custos nunca se somam. Custo por operação = soma do custo das chamadas com `operacao_id` ÷ operações distintas (Assistente: `correlation_id`).
**Não medido (com motivo, também em `nao_medido`):** Arion: latência por ferramenta (o banco guarda por chamada de IA; a latência por chamada é mostrada). Assistente: transferência para humano, tempo de processamento,
latência, uso de ferramentas e recuperação de falhas. Limitação: as mensagens do Assistente vivem 30 dias (`assistente_conversas`); janela maior que isso subconta.


## Lacunas da auditoria de aceite (migrações 211-213, testes 30-33, concorrência real; #841)

Rodada local completa em 23/12/2026; ver o resultado no fim desta seção.
- **211** `rpc_edit_reservation`: "Quantidade inválida" vira `raise` (o handler do bloco devolve o mesmo `success=false` e desfaz contato e detalhes). Teste 30 falhava contra a 200 e passa na 211.
- **212** `rpc_bot_acerto` com `coalesce(fn_has_role, false)`. O 07b agora passa. Causa do achado: a 168 é tolerada neste runner (faltam as RPCs do `retrofit-soft-delete-rpc.sql` e `rpc_soft_delete_route_point`), então o runner local nunca a aplicava; em produção a 168 já cobre, e a 212 é idempotente.
- **213** `fn_expirar_propostas_vencidas` + job `assistente-propostas-expirar` (a cada 10 min); teste 33.
- Testes novos: 30 (Agenda atômica), 31 (fila 191), 32 (sentido e embarque por proposta), 33 (expirar vencidas). README de `database/tests` atualizado (inclui 17, 18, 22).
- **Concorrência real** (`ferramentas/sql-local-concorrencia.mjs`): com o banco local de pé e migrações aplicadas (mantenha o processo do `embedded-postgres` vivo, por exemplo um script que sobe, aplica as migrações e fica em `setInterval`), rode `node concorrencia.mjs` (copiado para o diretório com `pg`). Grava de verdade, só em banco local descartável. Resultado: (a) duas decisões da mesma proposta: a 2ª espera o lock e recebe o replay (1 reserva, 1 operação); (b1) duas propostas da mesma reserva: uma cria, a outra `RESERVA_DUPLICADA`; (b2) 2+2 lugares numa viagem de 2: uma cabe, a outra recusa por vaga; (c1) substituir a mesma proposta antiga por `p_substitui_id`: só uma vale (`PROPOSTA_JA_DECIDIDA`). **ACHADO (c2), corrigido na 214**: `p_substituir` não serializava: duas substituições simultâneas deixavam 2 `aguardando` para o mesmo alvo. Agora `rpc_assistente_propor` toma `pg_advisory_xact_lock` (ator + tipo + reserva/alvo/telefone; com `p_substituir`, também ator + origem) e a 2ª espera e substitui a 1ª: o script confere 1 `aguardando` ao final.
- **Retentativa do Assistente**: `_shared/retentativaPura.ts` (3 chamadas, espera exponencial com jitter, teto de tempo; 429/5xx/rede repetem, 4xx comum não). `_shared/assistente.ts` usa; o `agente.ts` já tinha a sua (1 repetição) e não foi mexido.

## Propostas do mesmo alvo serializadas (migração 214 e teste 34, #841)

Rodada local completa em 23/12/2026: 205 migrações, 0 quebradas; todos os testes OK (inclui o novo 34), menos 04b (conhecida); 14, 15, 18, 19, 22 e 26 passaram; o script de concorrência passou inteiro (c2 agora dá 1 `aguardando`).
`rpc_assistente_propor` = corpo da 207 (última definição; a 203 e a 207 são as únicas após a 196) + o lock; assinatura (15 argumentos), EXECUTE só `service_role` e os erros `SUBSTITUICAO_INVALIDA`/`PROPOSTA_JA_DECIDIDA` inalterados. O teste 34 é sequencial (lock visto em `pg_locks`, 1 `aguardando` após duas substituições); a corrida real fica no script. Limite: `p_substituir` com alvos diferentes serializa só pelo lock de ator + origem.

## Motor e ator do ensino (migração 215 e teste 35, #841)

`rpc_assistente_decidir` = corpo da 207 (última definição) com uma mudança: `bot_operacoes.motor` é `'arion'` para `ensinar` e
`ensinar_lugar` e `'assistente'` nos demais. `rpc_ensinar_ao_bot` = corpo da 204 (última definição) usando `fn_ator_efetivo` /
`fn_papel_efetivo` (usuário ativo, não apagado, não `somente_leitura`, como a 193). Teste 35: falha sem a 215 (motor `assistente` no
ensino) e passa com ela. Rodada completa local: 206 migrações, 0 quebradas, todos os testes OK menos 04b (esperada), concorrência ok.
