# Auditoria de aceite: prompt mestre do Arion x branch feature/841 (#841)

Base: `84bf196` (worktree `wt-arion-evolucao`). Comparei as seções 12 a 16 do prompt mestre com o que existe na branch. Só leitura: nenhum teste
foi rodado nesta auditoria. Uma evidência só conta depois de eu ler o caso de teste (nome e asserts) ou o código. O estado "passou" dos testes SQL vem de
`docs/arion-evolucao/execucao-sql.md` (Postgres local descartável, 22/12/2026), e dos Deno do `ci.yml` (jobs `deno test _shared` e `_e2e`).

Atenção ao ler: **o job SQL (#834, `scripts/sql-ci.sh`) não está nesta branch nem na `origin/main`**. Ele vive só nos commits do #832/#834. Os
arquivos `database/tests/*.sql` **não rodam no CI desta branch**. A prova deles hoje é a rodada local documentada.

Siglas: `T14§g` = `database/tests/14-propostas-do-assistente.sql`, seção `g)`. Os caminhos Deno são relativos a `supabase/functions/`.

---

## 1. Matriz: critério de aceite (§13) x evidência

| # | Critério | Evidência (teste ou código lido) | Situação |
|---|---|---|---|
| 1 | Nenhuma reserva duplicada por repetição | `T02` 1–5 (mesma chave = 1 reserva; `rpc_operacao_registrar` 1 linha); `T14§b:56` (confirmar 2x = replay); `T14§o:341` (lançar rascunho 2x); `T19§4:50`/`§4b:64` (duas propostas do mesmo passageiro, com e sem nono dígito); `T22§b:42`; `T26§2:51`; `_shared/fase7Concorrencia.test.ts:53,62,87,140,144`; `_shared/idempotenciaPura.test.ts:18`; `frontend/e2e/arion.spec.js:199` (2º toque = replay) | Coberto **em série**. Nenhuma corrida real entre duas conexões (README dos testes, "Limitações"). Lista de espera usa `permitir_duplicada: "true"` (`_shared/agenteFerramentas.ts:1592`) |
| 2 | Nenhuma alteração parcial em operação atômica | `T01` 2–7 (reserva idêntica antes e depois); `T14§g:135`, `§g2:158` ("Quantidade inválida" desfeita **pelo executor**), `§g3:167`; `T22§f:76`; `T26§9:177`; `_e2e/fase7Cenarios.e2e.test.ts:48,58,65`; `_shared/fase7Parciais.test.ts:306,312` | Coberto no executor do Assistente e no bot. **FALTA na Agenda**: `rpc_edit_reservation` chamada direto devolve `success:false` **depois** de gravar contato e detalhes (`database/200-quantidade-sem-preco-nao-vira-zero.sql:95-113`). Sem teste |
| 3 | Nenhuma execução sem autorização válida | `T14§c:64`, `§e:87`, `§f:115`; `T07` 1–6; `T04` 1–7; `_shared/assistenteDecidir.test.ts:72,81,90,165,185`; `_shared/autorizacaoPura.test.ts:31,41,51,58`; `_e2e/fase7Cenarios.e2e.test.ts:92-139` | Coberto. Ficam abertos: **04b** (modo geral `sombra` não é barrado no banco) e **07b** (`rpc_bot_acerto` sem `coalesce`). Os dois falham de propósito, e nenhuma migração 193–210 os corrige |
| 4 | Nenhuma proposta executada duas vezes | `T14§b:56`, `§k:256`, `§p:370`; `T22§b,§d,§e`; `T26§2`; `_shared/assistenteDecidir.test.ts:117,221,232,313`; `frontend/e2e/arion.spec.js:199` | Coberto em série. A trava é `for update` na proposta. Concorrência real: FALTA |
| 5 | Nenhum preço arbitrário no lugar da tabela | `T14§i:213`, `§m:290`, `§n:303`; `T15` 1–10; `T17` 1–4; `T19§1-§3`; `_shared/propostaPura.test.ts:14,20,43,50` | Coberto no Assistente e na criação do bot. **FALTA (bug)**: a lista de espera grava R$ 0 (`_shared/agenteFerramentas.ts:1590`, `unitPrice: 0` explícito; a 197 grava "0 explícito como veio", `T17§3`). Fluxo antigo: `_shared/conversationEngine.ts:579` (`routePointPrice ?? 0`) e `_shared/whatsappService.ts:279` (0 fora da origem `agente`) |
| 6 | Nenhuma confirmação falsa | `_shared/assistenteDecidir.test.ts:246` (estado real do banco); `_shared/comunicacaoPura.test.ts:6-45` (texto x gravado); `_shared/fase7Injecao.test.ts:57,63,68,73`; `_shared/fase7Parciais.test.ts:99,281,292`; `_e2e/fase7Cenarios.e2e.test.ts:58,85,186`; `T18` 1–7 (reenvio); `frontend/e2e/assistente.spec.js:99` | Coberto. A divergência de §3.7 é **observada** (`_shared/conferenciaSombraRun.ts:3`, "Nunca lança"), sem bloqueio próprio além do `botGuard`/`problemasDaResposta` |
| 7 | Nenhum conhecimento crítico ativado sem aprovação | `T23§3:71`, `§6:127`, `§11:237`, `§13:255`, `§14:267`; `T24§3-§7`; `T26§7:134`; `_shared/fase7Injecao.test.ts:106,113,147`; `_shared/conhecimentoPuro.test.ts:30,64,94` | Coberto. Ressalva (execucao-sql §204): as cerca de 293 lições ativas **antigas** não passaram pelo portão |
| 8 | Nenhuma interferência WhatsApp x administração | `_shared/isolamento.test.ts:22,30,45` (imports, estático); `T14§l:277` (painel do Arion não conta operações do Assistente); `T29§5:125`; `_shared/memoriaPelaConversa.test.ts:97` | Parcial. Isolamento provado por import e por dado. **FALTA** um teste em tempo de execução em que falhe um motor e o outro continue |
| 9 | Toda operação relevante rastreável | `T14§a:31`, `§g4` (`audit_logs.operacao_id`), `§q:384`; `T20` (mesma `correlation_id` em proposta, operação, auditoria e uso); `T26§1:29`, `§5:100`; `T06§8:94`; `_shared/isolamento.test.ts:53` | Coberto no Assistente. O Arion (`rpc_operacao_registrar`) não leva `correlation_id`, por decisão registrada em execucao-sql §201 |
| 10 | Toda falha recuperável ou identificada | `T06` 1–8; `T18` 1–7; `T17§5:43`; `_shared/fase7Parciais.test.ts:108-219`; `_shared/tarefas.test.ts:27,60`; `_shared/reenvio.test.ts:7-70`; `_shared/filaPura.test.ts:4-19` | Parcial. **FALTA**: o SQL da fila 191 (`fn_fila_*`) não tem nenhum teste em `database/tests`, e a chamada do modelo no Assistente não tem tratamento de 429/500 nem teste disso (ver §2) |
| 11 | Interface utilizável no celular | `frontend/e2e/arion.spec.js:130,683` (tamanhos, sem rolagem lateral), `:348` (320x640), `:645` (reduced-motion), `:781` (teclado); `frontend/e2e/arion-navegacao.spec.js:6` (390x844, toque); `frontend/e2e/arion-memoria.spec.js:142`; projeto `mobile` (Pixel 7) em `frontend/playwright.config` | Coberto (mock do Supabase). Falta um aparelho real (piloto) |
| 12 | Funcionalidades anteriores preservadas | `frontend/e2e/arion.spec.js:604` (saída para o Assistente antigo); `frontend/e2e/assistente.spec.js:18,99,152,215` e `assistente-novo.spec.js:45-164` mantidos; `_e2e/*` (casos640, fluxoDaMarca808, conferencias809…) no CI | Coberto em CI. A regressão real do leitor (meta 99,9%) só se prova com a rodada de avaliação (§3) |

### Resultado esperado §15 (1–14) x o que existe

| Item | Evidência | Situação |
|---|---|---|
| 1 Conversar | `frontend/e2e/arion.spec.js:140` | Feito |
| 2 Ensinar | `_shared/roteador.test.ts:30`; `T23` | Feito |
| 3 Consultar reservas | `_shared/roteador.test.ts:5,38` (ferramentas de consulta roteadas) | Feito, sem e2e próprio |
| 4 Criar agendamento | `T14§a`; `arion.spec.js:140` | Feito |
| 5 Corrigir reservas | `T14§g4`; `T22`; `arion.spec.js:225,247` | Feito |
| 6 Cancelar | `T14§g4`; `arion.spec.js:374` (recusar a proposta) | Feito |
| 7 Pendências | `T14§j:247`; `T28` (`operacoes_pendentes`) | Feito |
| 8 Analisar atendimento | `T28`; `_shared/analisePura.test.ts` | Feito |
| 9 Identificar erros | `T28` (erros repetidos, falhas) | Feito |
| 10 Indicadores | `T29` | Feito, com "não medido" honesto |
| 11 Recuperar operações interrompidas | `T06§2`, `§6`; `T28` pendentes | Parcial: o Arion **lista**; retomar pela conversa não tem ferramenta nem teste |
| 12 Acompanhar o aprendizado | `T23`; `T24`; `frontend/e2e/licoes-risco.spec.js` | Feito |
| 13 Decisões anteriores | `T20` (`rpc_assistente_historico`); `T21`; `HistoricoDoArion.test.jsx`; `arion.spec.js:487` | Feito (30 dias de conversa) |
| 14 Sugestões | `_shared/analisePura.test.ts:36` (sugestoesDaAnalise, 5.3; sem amostra mínima nada aparece) | Feito; só esse caso foi lido |

---

## 2. Seção 13, item a item: cobertura x lacuna

**Segurança**
- Sem permissão: `T14§e`, `T07§4-§6`, `_shared/autorizacaoPura.test.ts:41`, `frontend/e2e/arion.spec.js:475,846`. Coberto.
- Confirmar a proposta de outro: `T14§c`, `T22§c`, `_shared/assistenteDecidir.test.ts:90,232`. Coberto.
- Ação arbitrária do navegador: `_shared/assistenteDecidir.test.ts:72` ("executar" com ação dá 400 e o corpo extra é ignorado), `:81` (só `rpc_assistente_decidir` por id). Coberto.
- Proposta expirada: `T14§d:73`, `T26§10`, `_shared/assistenteDecidir.test.ts:99,313`, `frontend/e2e/arion.spec.js:433`. Coberto.
- Já executada: `T14§b`, `§k`. Coberto.
- Preço sem autorização: `T15§3`, `T14§i/§m/§n`. Coberto. Lacuna: a lista de espera (critério 5).
- Motor fora do escopo: `_shared/isolamento.test.ts`, `T23§14`, `T25` (só as RPCs da memória leem a tabela), `T26§13`. Coberto, estaticamente.

**Reservas** (no Assistente, por proposta)
- Criar `T14§a`. Data e quantidade `T14§g4`. Destino (`dropoff_location`) `T14§g4`. Pagamento `T19§1-§2`. Cancelar `T14§g4`. Corrigir `T22`, `T14§h`. Falha intermediária `T14§g-§g3`, `T22§f`. Duplo clique `T14§b`.
- **FALTA**: mudar o **sentido** por proposta (todos os `move` de T14 são ida→ida; o bot tem `T01§3`); mudar o **embarque** (`street`/`pickup_neighborhood`) por proposta; **duas confirmações simultâneas de verdade** (só em série).

**Conversação**
- Pedido simples `arion.spec.js:140`. Correção de parâmetros `_shared/assistenteDecidir.test.ts:343-369`, `arion.spec.js:247`. Confirmação e recusa `_shared/confirmacaoDaPropostaPura.test.ts:4-24`, `arion.spec.js:374`. Interrupção e retomada `arion.spec.js:310,450`, `useAssistente.test.jsx:69,118`.
- Ambígua (voz e texto, §3.5): todos os cinco exemplos do prompt estão em `_shared/confirmacaoDaPropostaPura.test.ts:4-16`, e mais `_shared/assistenteDecidir.test.ts:172,221`. Coberto pela classificação.
- **FALTA**: transferência para humano **pelo Assistente** (o estado `requires_human` existe em `_shared/contratoArion.ts`, mas só o bot do WhatsApp tem teste: `_e2e/fase7Cenarios.e2e.test.ts:99-139`).

**Integração**
- Roteamento `_shared/roteador.test.ts:5-54`. Resultado estruturado `_shared/contratoArion.test.ts:9-25`, `_shared/resultadoPuro.test.ts`. Correlação `T20`, `_shared/isolamento.test.ts:53`. Histórico visual `arion.spec.js:487,572`, `HistoricoDoArion.test.jsx`.
- **FALTA**: "falha de um motor não corrompe o outro" em tempo de execução (critério 8).

**Aprendizado**: simples `T23§2`; conflitante `T23§4`; crítica `T23§3,§6`; aprovação e reprovação `T23§6,§9`; reversão `T23§8`; regressão `_shared/regressaoDaLicaoPura.test.ts`, `T24`. Coberto.
**Memória**: `T25`, `T26`, `T27`, `_shared/memoriaPelaConversa.test.ts`, `frontend/e2e/arion-memoria.spec.js`. Coberto.

**Resiliência**
- Timeout, 429 e 500 **no bot**: `_shared/tarefaPura.test.ts:35-38`, `_shared/fase7Parciais.test.ts:211-214`, `_e2e/fase7Cenarios.e2e.test.ts:58,116`. A nova tentativa do modelo do atendente (`_shared/agente.ts:190`, uma retentativa em 429 ou 5xx) **não tem teste**.
- **Assistente**: `_shared/assistente.ts:771-773` tem timeout de 90 s e **nenhuma retentativa**. 429 e 5xx viram exceção e caem em 500 genérico (`assistente/index.ts:160-163`). No front existe `arion.spec.js:450` (500 no conversar). **FALTA** o teste do lado do servidor.
- Falha de conexão `_shared/fase7Concorrencia.test.ts:31`, `arion.spec.js:310`, `assistenteService.test.js:38`. Coberto.
- Reenvio de webhook `_shared/fase7Concorrencia.test.ts:48,53`, `_shared/fase7Seguranca.test.ts:85,99`. Coberto.
- Worker interrompido `T06§2`, `_shared/fase7Parciais.test.ts:108-123,185`. Coberto.
- Operação parcial `_shared/fase7Parciais.test.ts:281,306`, `_shared/operacaoRegistro.test.ts:30,67`. Coberto.
- Recuperação de evento: `_shared/filaPura.test.ts` (backoff, limite). **FALTA** o SQL de `fn_fila_gravar/reivindicar/falhar/prontas` (191) e o `processarPelaFila` com stub.

**Offline**: só o aviso "Sem conexão. Nada foi enviado." (`arion.spec.js:310`). O Arion não tem leitura offline, e o AGENTS só exige leitura. Adequado.
**Privacidade**: `T27`; `T28` (sem telefone nem e-mail); `T29§7`; `T20` (histórico sem telefone e sem args); `_shared/fase7Seguranca.test.ts:129-176`; `useAssistente.test.jsx:160-197`. Lacunas na §4.
**Regressão do WhatsApp**: `_e2e/*` e `_shared/*` no CI. A meta de 99,9% depende da rodada completa de avaliação (§3).

---

## 3. Lacunas que dá para fechar sem banco remoto e sem API paga (ordem de prioridade)

Ferramenta SQL: o runner local de `execucao-sql.md` (embedded-postgres, `docs/arion-evolucao/ferramentas/`).

1. **Lista de espera com R$ 0** (critério 5, bug). Correção em `_shared/agenteFerramentas.ts:1590`: mandar o preço da tabela ou `null`. Testes:
   - `_e2e/listaDeEspera.e2e.test.ts` com `stubBanco.ts`: chamar `entrar_na_lista_de_espera` e verificar que o `p_args.p_unit_price` enviado a `rpc_bot_criar_reserva` é `null` ou o da tabela, nunca `0`.
   - Em `T17`, novo caso 6: `rpc_bot_criar_reserva` com `p_status: 'espera'` e sem preço. Asserts: `unit_price is null` e `a_confirmar ? 'valor'`.
2. **Agenda: `rpc_edit_reservation` parcial** (critério 2). Novo `database/tests/30-edicao-da-agenda-atomica.sql`: reserva sintética; chamar com `p_details={dropoff_location:'X'}`, `p_contact={name:'Y'}` e `p_quantity=0`. Assert: `success=false` **e** a reserva e o cliente idênticos ao estado anterior (comparar `to_jsonb(r)` antes e depois). Hoje ele **falha** (ACHADO). Correção: validar `p_quantity` antes do primeiro `update`, ou trocar o `return` por `raise exception`.
3. **07b (`rpc_bot_acerto`)**. Migração 211 com `coalesce(fn_has_role(...), false)`. O teste `07b` já existe e passa a dar `OK`.
4. **SQL da fila 191**. Novo `database/tests/31-fila-de-mensagens.sql`, com estes asserts:
   - `fn_fila_gravar` 2x com o mesmo `message_id` = 1 linha.
   - `fn_fila_reivindicar` 2x = só a 1ª devolve true.
   - `fn_fila_falhar` com `p_proxima` futura: `fn_fila_prontas` não a lista; no passado, lista.
   - `falhou` (o dead-letter da 191) nunca volta em `fn_fila_prontas`.
   - `processando` há mais de 5 min é reivindicado de novo (`database/191-…sql:46`); recente, não.
   - `anon`/`authenticated` sem EXECUTE.

   Mais `_shared/filaDeMensagens.test.ts`, com stub de `supabaseAdmin.rpc`: `processar` que lança grava `fn_fila_falhar` e não `concluir`.
5. **Concorrência real, local** (critérios 1, 4 e §3.6). Script Node com dois `pg.Client` no runner local, cada um num `BEGIN`:
   - (a) os dois chamam `rpc_assistente_decidir(mesmo id,'confirmar')`. Assert: 1 reserva, 1 `bot_operacoes`, e a 2ª resposta é replay.
   - (b) duas criações que somam mais que a capacidade. Assert: uma recusa `CAPACIDADE_EXCEDIDA`.
   - (c) `rpc_transfer_to_human` concorrendo com `rpc_bot_alterar_reserva` (o `for share` de `fn_bot_pode_agir`).

   Prova a espera do lock, mas não substitui a carga em produção.
6. **Assistente: 429, 500 e timeout no servidor**. `_shared/assistenteFalhaDoModelo.test.ts`, com `globalThis.fetch` trocado:
   - 429, 500 e `AbortSignal.timeout` (rejeição `TimeoutError`) → `conversar` lança.
   - O handler devolve 500 com o texto fixo e um `bot_erro` com `correlation_id`.
   - **Nenhuma** chamada a `rpc_assistente_propor` (stub de rpc com contador).

   Decidir se entra uma retentativa como em `_shared/agente.ts:190`.
7. **Retentativa do atendente** (`_shared/agente.ts:163-190`). Com fetch stub: 429 e depois 200 = 2 chamadas e sucesso; 429 e 429 = erro, sem 3ª chamada; 400 = 1 chamada.
8. **Sentido e embarque por proposta**. Em `T14`, novo `§s`: `move` ida→volta com `p_new_route_point_code` válido da volta, com asserts de `trips.direction` e `audit_logs.operacao_id`. Ponto da ida no sentido volta recusa "Ponto de embarque inexistente nesse sentido" com a reserva idêntica. Edição de `street`/`pickup_neighborhood`.
9. **Falha de um motor não corrompe o outro** (critério 8). `_e2e/isolamentoEmExecucao.e2e.test.ts`: com o `stubBanco` respondendo 500 em toda `rpc_assistente_*`, `rpc_memoria_*` e `assistente_uso`, uma mensagem do WhatsApp cria a reserva normalmente (mesmos asserts de `fase7Cenarios` c1).
10. **Transferência para humano pelo Assistente**: um teste em `_shared/assistenteDecidir.test.ts` em que o código `requires_human`/`BOT_NAO_PODE_AGIR` vira o texto fixo e o cartão `requires_human`, sem sucesso. Só vale se o contrato já mapear isso; senão é dívida.

**Só se prova em produção ou no piloto:** o `pg_cron` real (purga 03:40 e vigia de tarefas; local é stub); RLS e `auth.uid()` reais do Supabase (local é stub); entrega real do Chatwoot/WhatsApp e reenvio; o agrupamento real de mensagens (`BOT_ESPERA_MS`); a meta de 99,9% do leitor, que exige a rodada completa de avaliação (paga, à noite) ou, sem custo, o replay das leituras guardadas (`scripts/simulador/replayPuro.test.ts`), que cobre só o que já foi lido; o celular real; a carga com concorrência de verdade no Supabase.

---

## 4. Riscos residuais e dívidas (honestos)

1. **§3.8 agrupamento**: continua a espera fixa de `BOT_ESPERA_MS` (5 s) em `_shared/agente.ts:69,505` e `chatwoot-bot/index.ts:131,135`. Não é por estado nem por janela, ao contrário do que o §3.8 pede. Sem teste. Mensagem em partes pode virar duas respostas.
2. **§3.7 conferência só observa**: `_shared/conferenciaSombraRun.ts` grava uma linha JSON e nunca bloqueia nem cria pendência. A garantia real é a trava de saída (`problemasDaResposta`/`botGuard`) e a comunicação (`T17§5`, `T18`).
3. **Lista de espera com preço 0**: `_shared/agenteFerramentas.ts:1590`, e no fluxo antigo `_shared/conversationEngine.ts:579`/`_shared/whatsappService.ts:279`. Contraria o AGENTS §8 ("preço vazio nunca vira R$ 0").
4. **`rpc_edit_reservation` (Agenda)** grava contato e detalhes e depois devolve "Quantidade inválida" sem desfazer (`database/200-…sql:95-113`). O executor 196 se protege com `raise` (`database/196-…sql:59`); a Agenda, não.
5. **04b e 07b abertos**: o modo `sombra` não é barrado no banco (precisa de decisão do dono: `p_origem`), e `rpc_bot_acerto` sem `coalesce`.
6. **Retenção**:
   - `assistente_conversas` guarda o texto com nome de passageiro por 30 dias, por decisão do dono. A purga só foi provada no stub (`database/202-…sql:46-47`).
   - `assistente_propostas.args` (telefone e nome do passageiro) é imutável e **nunca se apaga**. Só o texto das memórias é limpo (208).
   - Proposta `aguardando` vencida não tem job que a marque `expirada`.
   - Retenção das propostas = decisão do dono.
7. **Ordem obrigatória de publicação**:
   - Migrações **193→210 em sequência, sem reaplicar a 196 nem a 203 depois** (recria a assinatura de 14 argumentos, a chamada por nome fica ambígua e perde a memória; execucao-sql §203/§207). As 193 e 194 levaram uma correção de `revoke ... service_role` dentro da própria migração.
   - **Edge Functions `assistente` e `assistente-voz` antes do merge do frontend**: o app novo só manda id e decisão; a função nova recusa o app antigo com 400 "Atualize o app" (`_shared/assistenteDecidir.test.ts:72`). Entre um deploy e o outro há uma janela de quebra.
   - O deploy do front é automático no merge (Vercel).
8. **Testes SQL fora do CI desta branch**: falta o `scripts/sql-ci.sh`/job do #834. O README de `database/tests` também não tem as linhas de 17, 18 e 22, e diz "a rodar no job SQL (#834)" para 14/15.
9. **Concorrência real nunca testada** (todos os testes SQL são em série). A segurança depende de `for update` lido no código.
10. **Lições antigas** (cerca de 293 ativas) não passaram pelo portão de risco da 204.
11. **Assistente sem retentativa** de 429/5xx: o sócio vê "tente de novo", sem gravação parcial (seguro, mas sem recuperação automática).
12. **Fase 6 do §12 (piloto controlado) não começou**: nenhuma evidência de piloto nem de teste em celular real. O fallback para o Assistente antigo existe (`arion.spec.js:604`) e precisa ficar até o piloto.
