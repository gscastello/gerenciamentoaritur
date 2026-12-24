# Plano — Fases 1 e 2 do Arion (Issue #841)

Base: `diagnostico.md` + conferência por amostragem em 22/12/2026. Só planejamento: nenhum código foi alterado.
Migrações NÃO são aplicadas em produção neste trabalho. Nada de avaliação paga. Nada de dado de passageiro em arquivo.

## 0. Correções ao diagnóstico (conferidas agora)

| Item | O que mudou |
|---|---|
| Branch | O worktree está em `12884fd`, **4 commits atrás de `origin/main`** (`fa44e8c` #830, `6a58cc3` #836, `d11b39d` #838, `1fced10` #837). Juntar a main antes de tudo. |
| Fila (3.8) | `feature/831-fila-de-mensagens` **já foi mesclada** (#837): `database/191-fila-de-mensagens-do-bot.sql`, `_shared/filaDeMensagens.ts`, `filaPura.ts`(+test). Decisão: **reaproveitar como está**; falta só teste SQL. A 192 (#838) também está na main. |
| Deploy | `assistente` (v46) e `assistente-voz` (v41) estão **ATIVAS em produção** (Supabase, conferido). O risco 3.1/3.4 é real hoje, não só de código. |
| Agrupamento (3.8) | Já é por estado: cada mensagem espera `BOT_ESPERA_MS` (env, padrão 5000) e o handler mais antigo **cede** quando chega mensagem mais nova (`agente.ts:67,503-509`, `bot_agente_cedeu`). Janela já configurável. **Sem mudança na Fase 1.** |
| 3.3 parcial | `rpc_edit_reservation` (`62:205`) faz `update` de detalhes e depois `return success:false` ("Quantidade inválida") **sem desfazer** os detalhes; `rpc_move_reservation` (`28`) e o `p_move` da edit não conferem viagem cancelada nem trava do bot. |
| 3.4 extra | `assistente-voz` não confere `somente_leitura` (só `role` e `active`, `assistente-voz/index.ts:73-81`). |
| Preço | `calcular_valor` é TypeScript (`_shared`), não SQL; o banco não consegue recalcular. Toda conferência de preço fica na Edge Function (servidor). |
| Próxima migração livre | **193** (main vai até 192; PRs abertos usam 179-181 (#806), 185 (#811), 186 (#817); nenhum ramo usa 193+). |
| PRs que colidem | #811 e #552 mexem em `_shared/assistente.ts`, `domain/assistente.js`, `Cartoes.jsx`. #834 cria o job **SQL** no CI (Postgres descartável + `database/tests`). |

## 1. Decisões de arquitetura (com justificativa)

1. **Proposta persistida = tabela nova `assistente_propostas`**; execução = **`bot_operacoes`** (já existe, com `fn_operacao_transicao_valida` e
   histórico imutável `bot_transicoes`). A proposta só tem o ciclo *antes* da execução (`aguardando` → `concluida` | `falhou` | `recusada` |
   `expirada` | `substituida`, todos terminais); não repete `autorizada/em_execucao/...`. As transições da proposta vão para o mesmo
   `bot_transicoes` (`entidade = 'proposta'`). Não se usa `bot_pedidos` (é ligado a conversa de WhatsApp, versão otimista do atendente) nem
   `reservation_drafts` (rascunho do Agendado, outro dono).
2. **`bot_operacoes` ganha `motor`** (`'arion'` padrão | `'assistente'`), `proposta_id` (único), `pedido_por`, `confirmado_por`,
   `correlation_id`. Linhas antigas ficam `arion`, então painel/qualidade/erros (`161`, `166`, `171`) passam a filtrar `motor = 'arion'` e os
   números atuais não mudam. `fn_vigiar_tarefas` (`163`) fica para os dois motores (recuperação vale para todos).
3. **Execução numa transação só, no banco**: `rpc_assistente_decidir` trava a proposta (`for update`), confere dono, papel, validade,
   versão da reserva e preço, registra a operação e chama as RPCs que já existem (`rpc_create_reservation`, `rpc_move_reservation`,
   `rpc_edit_reservation`, `rpc_cancel_reservation`, `rpc_ensinar_*`, `rpc_definir_endereco_de_costume`, `rpc_instruir_sobre_cliente`) dentro de
   um sub-bloco com `exception`. Qualquer `success:false` vira `raise` → tudo desfaz (inclusive o bug do "Quantidade inválida") e a falha é
   gravada fora do sub-bloco. Isso resolve 3.1, 3.3 (mover+editar e resolver pendência), 3.6 e 3.9 sem RPC de negócio nova.
4. **Argumentos montados no servidor na hora da proposta**: a Edge Function valida (`validarCriacao`/`validarMudanca`), calcula o preço
   (`valorDoPedido`) e grava `args` já no formato das RPCs. O navegador só manda `proposta_id` + `confirmar|recusar`. O corpo
   `{ modo: "executar", acao }` deixa de existir (responde "Atualize o app").
5. **Identidade e papel**: as duas Edge Functions chamam `propor`/`decidir` com `supabaseAdmin` e `p_actor` = usuário **já verificado**
   (JWT na web, hash da chave na voz). No banco, `fn_ator_efetivo(p_actor)`: com `auth.uid()` usa ele e ignora `p_actor`; sem `auth.uid()`
   só aceita `p_actor` se `auth.role() = 'service_role'` e o usuário existe, `active`, não `somente_leitura`. `fn_assistente_pode(papel, tipo)`
   é a **matriz única**: escrita de reserva/rascunho/pendência/costume/instrução/ensino = `admin`, `atendente` (igual às guardas do app em
   `28`, `32`, `72`, `95`); `financeiro` = só consulta; aprovar exceção de preço = `admin`. EXECUTE só para `service_role`.
6. **Preço**: `valor_dito` nunca vira `unit_price`. Ele vai para `valor_solicitado` na proposta (o cartão mostra os dois). Proposta cujo
   `unit_price` ≠ `preco_oficial` só executa com `excecao_preco_id` aprovado com os mesmos valores. Sem preço na tabela: `unit_price = null`
   + `extra_data.a_confirmar ⊇ ['valor']`, nunca 0. Na hora de confirmar, a Edge Function recalcula; se mudou, a proposta expira ("o preço da
   tabela mudou") e o assistente propõe de novo. O valor digitado à mão na Agenda continua (não é silencioso; fora do escopo).
7. **Confirmação por intenção completa** (`classificarResposta`): só a fala **inteira** igual a uma confirmação curta confirma ("sim",
   "confirmo", "pode gravar"…, depois de normalizar); recusa curta inteira recusa; **qualquer outra coisa vai para a IA** com a proposta
   pendente no contexto (fluxo atual de `avisoDaPropostaPendente`). A IA pode corrigir (nova proposta → antiga `substituida`), recusar ou
   mudar de assunto, **nunca confirmar**: se ela entender "confirmar" sem a fala exata, o Arion pergunta "Para gravar, diga só: sim".
   Isso é trava de segurança, não reconhecimento de intenção do cliente (AGENTS §8 continua valendo para o atendente).
8. **Auditoria**: `audit_logs` ganha `operacao_id` (nulo); `fn_audit_trigger` lê `current_setting('app.operacao_id', true)`, que o executor
   define com `set_config(..., true)` (vale só na transação). Quem pediu/quem confirmou/motor/correlation ficam em `bot_operacoes`; antes/depois
   linha a linha ficam em `audit_logs`, mesma transação.
9. **Confirmação ao passageiro (3.7, motor Arion)**: o Assistente não manda mensagem a cliente (bot.md). No Arion: (a) envio que falha
   depois de operação `concluida` vira tarefa `comunicacao` em `bot_tarefas` (reaproveita backoff/escalada/pendência da `162/165`);
   (b) conferência `confereComResultado(texto, resultado)` roda **em sombra** (só loga `bot_confirmacao_divergente`) — trocar o texto ao
   passageiro mexe na resposta do atendente e fica para depois de medir com a avaliação gratuita (`avaliar.ts`). Prompts e leitor intocados.
10. **Fora do escopo das Fases 1-2**: `pedidoDoCliente*.ts`, leitor do Agendado, prompts do atendente, interface nova (Fase 3), leitura da voz
    com service role vendo tudo (privacidade, Fase 2 passo 2.5 só filtra ferramentas por papel).

## 2. Baseline (rodar antes do passo 1; registrar na tabela abaixo)

Agente: `scout`. No worktree `C:/Users/WYLL INFORMATICA/wt-arion-evolucao`, depois do passo 0.1:

```bash
deno --version
deno check supabase/functions/chatwoot-bot/index.ts supabase/functions/bot-aprender/index.ts supabase/functions/assistente/index.ts supabase/functions/assistente-voz/index.ts supabase/functions/ler-documento/index.ts supabase/functions/lembrete-viagem/index.ts supabase/functions/sentinela-pedidos/index.ts supabase/functions/revisor-reservas/index.ts supabase/functions/avaliar-bot/index.ts
deno test supabase/functions/_shared 2>&1 | tail -3          # linha "ok | N passed | M failed"
deno test --allow-env supabase/functions/_e2e 2>&1 | tail -3
deno test scripts/simulador 2>&1 | tail -3
cd frontend && npm ci && npm run lint && npm run knip && npm run arch
npm run test 2>&1 | grep -E "Tests|Test Files|All files"      # passou/falhou + cobertura
npm run build
npx playwright test e2e/assistente.spec.js e2e/assistente-novo.spec.js 2>&1 | tail -3
```

SQL: só pelo job `SQL` do CI (#834) — não rodar migração nova em produção. Até #834 entrar, registrar "sem job SQL".

| Data | Commit | deno check | deno test _shared | _e2e | simulador | lint/knip/arch | vitest (passou/falhou, cobertura) | build | e2e assistente | SQL CI |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-22 (só frontend, antes do 1.7) | 6ed7f59 | n/r | n/r | n/r | n/r | verdes (lint com 85 avisos pré-existentes) | verde (npm test, gate de cobertura ok) | verde | n/r | sem job SQL |

## 3. Fase 1 — passos

Legenda: **[P]** independente (pode ir em paralelo); `builder` implementa, `scout` roda testes. Cada passo = 1 commit Conventional
(`feat(assistente): ...`), PR com `Refs #841` (o último `Closes #841` só no fim da Fase 2). DoD do AGENTS §0 em todo PR.

### 0.1 Sincronizar o ramo — `scout`
`git fetch && git merge origin/main` (sem reset, sem rebase destrutivo). Conferir `database/191`/`192` presentes.
Pronto: `git log HEAD..origin/main` vazio; baseline (§2) preenchido.

### 0.2 Dependências de processo — dono/`scout`
Mesclar #834 (job SQL) antes do passo 1.9. Decidir #811 e #552 (mexem no mesmo `assistente.ts`): mesclar antes do passo 1.5 ou fechar.
Pronto: #834 na main; #811/#552 resolvidos ou anotados como conflito esperado.

### 1.1 Migração `193-propostas-do-assistente.sql` — `builder`
- `create table if not exists public.assistente_propostas`: `id uuid pk`, `user_id uuid not null references users(id)`, `origem text check (origem in ('web','voz'))`,
  `sessao text`, `motor text not null default 'assistente' check (motor in ('assistente','arion'))`, `tipo text not null check (tipo in
  ('criar','mudar','cancelar','lancar_rascunho','descartar_rascunho','costume','instruir_cliente','ensinar','ensinar_lugar','resolver_pendencia'))`,
  `args jsonb not null`, `resumo text not null`, `reserva_id uuid`, `alvo_id uuid` (rascunho/pendência/cliente), `reserva_versao timestamptz`,
  `estado_original jsonb`, `preco_oficial numeric(10,2)`, `valor_solicitado numeric(10,2)`, `excecao_preco_id uuid`,
  `estado text not null default 'aguardando' check (estado in ('aguardando','concluida','falhou','recusada','expirada','substituida'))`,
  `motivo text`, `correlation_id uuid not null`, `operacao_id uuid references bot_operacoes(id)`, `resultado jsonb`,
  `criada_em timestamptz default now()`, `expira_em timestamptz not null`, `decidida_em timestamptz`, `decidida_por uuid references users(id)`.
  Índice `(user_id, estado, criada_em desc)`.
- RLS ligado; `revoke all ... from anon, authenticated, public`; `grant select to authenticated` com policy `user_id = auth.uid() or fn_has_role(array['admin'])`;
  `grant all to service_role`; gatilho `trg_somente_leitura` (padrão `159`); `trg_audit` **não** (a proposta não é a reserva).
- Transição: gatilho `before update` recusa sair de estado terminal (só `aguardando` → qualquer outro) e `after update of estado` grava em
  `bot_transicoes`: alterar o `check` de `bot_transicoes.entidade` para `('pedido','operacao','proposta')` e acrescentar o ramo em
  `fn_bot_registra_transicao` (copiar o corpo de `159` inteiro).
- `bot_operacoes`: `add column if not exists motor text not null default 'arion' check (...)`, `proposta_id uuid unique references assistente_propostas(id)`,
  `pedido_por uuid references users(id)`, `confirmado_por uuid references users(id)`, `correlation_id uuid`; recriar o `check` de `acao` acrescentando
  os tipos do assistente (`'mudar'` mapeia para `'alterar'`; demais tipos entram na lista). Sem apagar dado.
- Recriar `fn_erros_das_operacoes` (161), `rpc_arion_painel` (166), `rpc_arion_qualidade` (171) **a partir do corpo atual** só com `and motor = 'arion'`
  nas leituras de `bot_operacoes`. Antes de copiar: `git grep` confirma que não há redefinição mais nova.
Pronto: arquivo aplica num banco limpo depois da 192 (job SQL); `02-idempotencia.sql` e `06-tarefas-e-recuperacao.sql` continuam `OK`.

### 1.2 Migração `194-excecao-de-preco.sql` — `builder` [P]
`excecoes_de_preco`: `id`, `proposta_id uuid`, `reserva_id uuid`, `valor_oficial numeric(10,2)` (pode ser nulo = sem tabela), `valor_solicitado numeric(10,2) not null check (>= 0)`,
`justificativa text not null check (length(btrim(justificativa)) >= 5)`, `estado text check in ('pendente','aprovada','recusada') default 'pendente'`,
`created_by`, `updated_by`, `decidida_em`, `created_at`, `updated_at`. RLS (select admin + autor), sem grant para anon, `trg_audit` (`fn_audit_trigger`), `trg_somente_leitura`.
RPCs `rpc_solicitar_excecao_preco(p_proposta_id, p_valor, p_justificativa, p_actor)` (admin/atendente) e `rpc_decidir_excecao_preco(p_id, p_aprovar, p_actor)` (só admin;
regra de autoaprovação conforme decisão D2). EXECUTE só `service_role`. **Sem tela nesta fase.**
Pronto: SQL test 15 (abaixo) `OK`.

### 1.3 Migração `195-auditoria-com-operacao.sql` — `builder` [P]
`alter table audit_logs add column if not exists operacao_id uuid`; índice parcial `where operacao_id is not null`; recriar `fn_audit_trigger` (`01:502`)
igual + `nullif(current_setting('app.operacao_id', true), '')::uuid` no insert. Pronto: teste 01 e 05 continuam `OK`; insert sem o setting grava `null`.

### 1.4 Migração `196-executor-de-propostas.sql` — `builder` (depende de 1.1-1.3)
- `fn_ator_efetivo(p_actor uuid) returns uuid` e `fn_papel_efetivo(p_actor uuid) returns user_role` (regra da decisão 5).
- `fn_assistente_pode(p_papel user_role, p_tipo text) returns boolean` (matriz da decisão 5).
- `rpc_assistente_propor(p_actor, p_origem, p_sessao, p_tipo, p_args, p_resumo, p_reserva_id, p_alvo_id, p_preco_oficial, p_valor_solicitado,
  p_correlation_id, p_validade_min int default 10, p_substituir boolean default false) returns jsonb`:
  ator/papel/pode; lê a reserva no banco e grava `reserva_versao = updated_at` e `estado_original` (campos de negócio, sem telefone);
  `p_substituir` marca `substituida` as `aguardando` do mesmo usuário e origem. Retorna `{success, proposta_id, expira_em}`.
- `rpc_assistente_decidir(p_proposta_id, p_decisao text, p_actor uuid, p_preco_conferido numeric default null) returns jsonb`, nesta ordem:
  1. ator efetivo (nulo → `SEM_IDENTIDADE`); `select ... for update` da proposta; não existe → `NAO_ENCONTRADA`; `user_id <> ator` → `PROPOSTA_DE_OUTRO`.
  2. `concluida`/`falhou` → devolve `resultado` gravado com `replay: true` (dois cliques, duas abas, dois "sim").
  3. outro estado terminal → `{success:false, codigo: upper(estado)}`. `now() > expira_em` → `expirada` + `EXPIRADA`.
  4. `recusar` → `recusada`. Papel sem `fn_assistente_pode` → `SEM_PERMISSAO` (proposta continua `aguardando`).
  5. reserva: `select ... for update`; `updated_at <> reserva_versao` ou cancelada → `expirada` motivo `RESERVA_MUDOU`.
  6. preço (criar/mudar com `unit_price` em `args`): diferente de `preco_oficial` sem exceção `aprovada` com os mesmos valores → `PRECO_SEM_AUTORIZACAO`;
     `p_preco_conferido` diferente de `preco_oficial` → `expirada` motivo `PRECO_MUDOU`.
  7. insere `bot_operacoes` (`chave = 'proposta:'||id`, `motor 'assistente'`, `acao`, `estado 'autorizada'`, `pedido_por`, `confirmado_por`, `correlation_id`,
     `reservation_id`, `pedido = args`) → `em_execucao`; `set_config('app.operacao_id', op.id::text, true)`.
  8. sub-bloco `begin ... exception when others`: `case tipo` chama a RPC existente com os `args` (mudar = `rpc_move_reservation` **e** `rpc_edit_reservation` na mesma
     transação; `descartar_rascunho` e `resolver_pendencia` fazem o `update` com `resolved_by = ator`, porque as RPCs atuais exigem `auth.uid()`); `success:false` → `raise`.
     Relê a reserva para `resultado.depois`.
  9. fora do sub-bloco: operação `concluida` ou `falhou` (erro curto, sem telefone), proposta `concluida`/`falhou` com `resultado`, `decidida_por`, `decidida_em`.
     Retorna `{success, codigo, mensagem, operacao_id, reserva_id, replay:false}`.
- `revoke all ... from public, anon, authenticated`; `grant execute ... to service_role`. Adicionar as duas RPCs na lista do teste `07-permissoes.sql`.
Pronto: SQL test 14 `OK` no job SQL.

### 1.5 Módulos puros do Assistente — `builder` [P] (não depende do SQL)
Arquivos: `supabase/functions/_shared/assistentePuro.ts` (+ `.test.ts`), novo `_shared/propostaPura.ts` (+ `.test.ts`), entrada na lista de módulos puros do `AGENTS.md §2`.
Contratos:
```ts
export type Decisao = "confirmar" | "recusar" | "interpretar";
export function classificarResposta(texto: string): Decisao;            // fala inteira; substitui ehConfirmacao/ehRecusa (remover os dois)
export type TipoDeProposta = "criar" | "mudar" | "cancelar" | "lancar_rascunho" | "descartar_rascunho" | "costume" | "instruir_cliente" | "ensinar" | "ensinar_lugar" | "resolver_pendencia";
export type EstadoDaProposta = "aguardando" | "concluida" | "falhou" | "recusada" | "expirada" | "substituida";
export type PropostaParaGravar = { tipo: TipoDeProposta; args: Record<string, unknown>; resumo: string; reservaId: string | null; alvoId: string | null;
  precoOficial: number | null; valorSolicitado: number | null };
export function argsDeCriacao(a: AcaoCriar, preco: number | null, chave: string, area: string | null): Record<string, unknown>; // p_unit_price = preco (null se sem tabela), nunca valor_dito
export function argsDeMudanca(m: Mudancas, atual: ReservaAtual, preco: number | null): { move: Record<string, unknown> | null; edit: Record<string, unknown> | null };
export function codigoParaTexto(codigo: string): string;                // "EXPIRADA" → "A proposta expirou. Vou atualizar as informações." etc. (seção 10 do prompt)
```
Testes: os 5 exemplos da seção 3.5 ("Sim." confirma; "Sim, mas na sexta" / "Sim, porém para duas pessoas" / "Na verdade, quero cancelar" = interpretar;
"Não, deixe para depois" ≠ confirmar); "pode mudar a volta" = interpretar (era confirmação); `valor_dito` presente não aparece em `p_unit_price`; preço nulo não vira 0;
encomenda sem valor; `mudar` só com dia gera só `move`.
Pronto: `deno test supabase/functions/_shared` verde, sem teste antigo removido sem substituto.

### 1.6 Ligar as Edge Functions às propostas — `builder` (depende de 1.4 e 1.5)
- `_shared/assistente.ts`: `Contexto` ganha `origem: "web" | "voz"`, `correlationId: string`; `conversar()` passa cada `ctx.acoes` por `gravarProposta()` (calcula preço
  com `precoDaCriacao`/`precoDaMudanca` **sem** o ramo `valor_dito`, monta `args` pelos puros, chama `rpc_assistente_propor` com `supabaseAdmin` e `p_actor = ctx.userId`)
  e devolve `{ proposta_id, estado, expira_em, descricao }`. `executarAcao`/`criarReserva`/`mudarReserva` saem; entra `decidirProposta(id, decisao, ctx)`: para criar/mudar
  relê a proposta, recalcula o preço e passa `p_preco_conferido`; traduz o código com `codigoParaTexto`. `evento()` passa a levar `correlation_id`.
- `assistente/index.ts`: `modo: "decidir"` com `{ proposta_id, decisao }` (UUID validado); `modo: "executar"` → 400 "Atualize o app". `correlationId = crypto.randomUUID()` por pedido.
- `assistente-voz/index.ts`: conferir `somente_leitura` na chave; `pendentes` passa a guardar só ids; `classificarResposta` no lugar de `ehConfirmacao`/`ehRecusa`;
  "interpretar" com pendentes segue para `conversar` (já faz); proposta nova grava com `p_substituir = true`; quando o modelo pedir para confirmar, responder
  "Para gravar, diga só: sim."
Pronto: `deno check` das duas funções; `deno test _shared` verde; teste novo `_shared/assistenteDecidir.test.ts` com cliente Supabase falso (padrão dos testes com
`DepsTarefa`) cobrindo: corpo arbitrário não executa nada; `PROPOSTA_DE_OUTRO`, `EXPIRADA`, `PRECO_MUDOU`, replay.

### 1.7 Frontend: cartão = estado do servidor — `builder` (depende de 1.6)
Arquivos: `frontend/src/services/assistenteService.js` (`executar(acao)` → `decidir(propostaId, decisao)`), `frontend/src/hooks/useAssistente.js` (cartão guarda
`proposta_id`, `estado`, `expira_em`; botão "Recusar" chama `decidir(..., "recusar")`), `frontend/src/domain/assistente.js` (`estadoDoCartao(proposta, agora)`:
`aguardando` vencida = `expirada`, botões só em `aguardando`), `frontend/src/app/assistente/Assistente.jsx` (texto por estado; `Presence` na troca de estado, `Progress` no
"gravando"). Testes: vitest em `domain/__tests__/assistente.test.js`; e2e `e2e/assistente.spec.js` com o mock da função devolvendo `proposta_id` e o 2º clique recebendo replay.
Pronto: `npm run lint && npm run knip && npm run arch && npm run test && npm run build` verdes; checklist de motion §5.

### 1.8 Arion: preço vazio nunca R$ 0 e comunicação recuperável — `builder` [P]
- `197-bot-sem-preco-zero.sql`: recriar `rpc_bot_criar_reserva` (corpo de `156`) trocando `coalesce(p_unit_price, 0)` por o valor ou `null` e, quando nulo, `p_extra_data ||
  {"a_confirmar": [..., "valor"]}` (exceto encomenda, que segue sem valor). Conferir em `agenteFerramentas.ts` se algum chamador manda `0` de propósito (não alterar prompt).
- `198-tarefa-de-comunicacao.sql`: acrescentar `'comunicacao'` ao `check` de `bot_tarefas.tipo` (`162:15`) e a `TIPOS_DE_TAREFA` (`_shared/tarefaPura.ts`).
- `_shared/comunicacaoPura.ts` (+test): `confereComResultado(texto: string, r: { data: string; sentido: "ida"|"volta"; quantidade: number; acao: "criar"|"alterar"|"cancelar" }):
  { ok: boolean; divergencias: string[] }`.
- No envio depois de operação `concluida` (onde o atendente chama `whatsappService.reply`): falha de envio → `rpc_tarefa_iniciar('comunicacao', 'op:'||operacao_id, {operacao_id})`
  com o erro curto; divergência só loga `bot_confirmacao_divergente`. Reenvio automático só com a decisão D1; sem ela, a tarefa escala para pendência da equipe (fluxo `165`).
Pronto: `deno test _shared` verde; SQL test 17 `OK`; sem mudança em prompt/leitor (`git diff --stat` sem `pedidoDoCliente*`, sem `instrucoes*`).

### 1.9 Testes SQL de integração — `builder` (depende de 1.1-1.4, 1.8; roda no job SQL do #834)
Padrão `database/tests/README.md` (bloco `do $$`, dados sintéticos `989000…`/2099/`teste-*`, termina em `raise exception 'OK: ...'`):
- `14-propostas-do-assistente.sql`: (a) criar → 1 reserva, operação `motor='assistente'` com `pedido_por`/`confirmado_por`/`correlation_id`, `audit_logs.operacao_id` preenchido;
  (b) 2º `decidir` = replay, ainda 1 reserva; (c) outro usuário → `PROPOSTA_DE_OUTRO`; (d) `expira_em` no passado → `EXPIRADA`; (e) `financeiro` e `somente_leitura` via
  `service_role` + `p_actor` → `SEM_PERMISSAO`/`SEM_IDENTIDADE`; (f) `authenticated` chamando direto → `insufficient_privilege`; (g) mover+editar com quantidade acima das
  vagas → reserva idêntica antes/depois e operação `falhou`; (h) reserva alterada depois da proposta → `RESERVA_MUDOU`; (i) `unit_price` ≠ oficial sem exceção →
  `PRECO_SEM_AUTORIZACAO`; com exceção aprovada → passa; (j) resolver pendência grava `resolved_by` = ator; (k) proposta terminal não volta a `aguardando`.
- `15-excecao-de-preco.sql`: atendente não aprova; admin aprova; auditoria gravada.
- `16-fila-de-mensagens.sql` (191): gravar 2x mesma mensagem = 1 linha; reivindicar concorrente só 1; falha esgotada vai para o estado final de falha.
- `17-bot-sem-preco-zero.sql`: `rpc_bot_criar_reserva` sem preço → `unit_price is null` e `a_confirmar` contém `valor`.
- Atualizar `07-permissoes.sql` e a tabela do README.
Pronto: job `SQL` verde. Duas transações realmente simultâneas não cabem num bloco: a prova é o `for update` + replay (registrar isso no README).

## 4. Fase 2 — passos

### 2.1 Contrato e estados padronizados — `builder` [P]
`supabase/functions/_shared/contratoArion.ts` (puro, + test):
```ts
export type Fonte = "web" | "voz" | "whatsapp";
export type Motor = "arion" | "assistente";
export type EstadoPadrao = "received" | "interpreting" | "awaiting_confirmation" | "authorized" | "executing" | "completed"
  | "partially_completed" | "failed" | "cancelled" | "expired" | "requires_human";
export type PedidoAoMotor = { request_id: string; correlation_id: string; conversation_id: string | null; user_id: string; source: Fonte;
  intent: string; target_engine: Motor; operation_type: string; payload: Record<string, unknown>; proposal_id: string | null };
export type RespostaDoMotor = { request_id: string; correlation_id: string; proposal_id: string | null; status: EstadoPadrao;
  result: Record<string, unknown> | null; error: { codigo: string; mensagem: string } | null };
export function estadoPadrao(origem: "proposta" | "operacao" | "tarefa", estado: string): EstadoPadrao;
```
Mapa (sem estado novo no banco): proposta `aguardando`→`awaiting_confirmation`, `recusada`/`substituida`→`cancelled`, `expirada`→`expired`, `concluida`→`completed`,
`falhou`→`failed`; operação `autorizada`→`authorized`, `em_execucao`→`executing`, `concluida`→`completed`, `parcialmente_concluida`→`partially_completed`, `falhou`→`failed`,
`interrompida`→`requires_human`; tarefa `aguardando_humano`→`requires_human`. `received`/`interpreting` só existem na resposta em andamento (não persistem).
Pronto: teste cobre todo valor dos `check` do banco (lista copiada de `operacaoPura.ESTADOS`, `tarefaPura.ESTADOS_DA_TAREFA` e da proposta); valor desconhecido lança.

### 2.2 Roteador = tabela de despacho (sem chamada extra de IA) — `builder` (depende de 2.1)
`_shared/roteador.ts` (puro, + test): `ROTAS: Record<string, { motor: Motor; natureza: "consulta" | "preparacao" | "execucao"; operacao: string }>` para cada ferramenta do
Assistente (`buscar_cliente`, `procurar_reserva`, `propor_*`…) e as consultas do Arion expostas à equipe (`rpc_arion_painel`, `rpc_arion_qualidade`, `bot_correcoes` só leitura).
`rotear(nomeDaFerramenta)` → rota ou erro `FERRAMENTA_DESCONHECIDA`. `executarFerramenta` em `assistente.ts` passa por `rotear` e por `autorizar` (2.4) antes do `switch`.
A IA continua escolhendo a ferramenta (AGENTS §8); o roteador só decide o motor e a natureza e nunca concede permissão. Ensinar o atendente (`ensinar`, `ensinar_lugar`)
vira proposta com `motor = 'arion'`, executada pelo mesmo executor (as RPCs são do Arion).
Pronto: teste garante que toda ferramenta declarada em `assistentePuro` tem rota e que nenhuma rota `execucao` é chamada fora de proposta.

### 2.3 Correlação ponta a ponta — `builder` [P]
`199-correlacao-do-assistente.sql`: `assistente_uso.correlation_id uuid` (nulo). TS: `registrarUso` e todo `evento()` do assistente com `correlation_id`; `RespostaDoMotor` volta
para o app; `rpc_assistente_historico(p_actor, p_limite)` (service_role) devolve propostas + operação + resultado do próprio usuário por `correlation_id`, para o histórico visual da
Fase 3. No Arion: `rpc_operacao_registrar` ganha `p_correlation_id default null` só se o corpo atual permitir sem mudar o contrato (conferir em `operacaoRegistro.ts`).
Pronto: SQL test 14 estendido: proposta, operação, `audit_logs` e `assistente_uso` com o mesmo `correlation_id`.

### 2.4 Autorização central — `builder` (depende de 1.4)
`_shared/autorizacaoPura.ts` (+test): `natureza` × papel (`consulta`: admin/atendente/financeiro conforme a ferramenta; `preparacao`/`execucao`: espelho de
`fn_assistente_pode`). O banco continua a autoridade; o TS só evita propor o que vai ser recusado e filtra a lista de ferramentas enviada ao modelo por papel
(`financeiro` não recebe `propor_*`). Teste lê `database/196-executor-de-propostas.sql` e compara a matriz com a do TS (deriva quebra o teste).
Pronto: financeiro pela voz não recebe ferramenta de escrita; teste de deriva verde.

### 2.5 Isolamento dos motores — `builder` [P]
`_shared/isolamento.test.ts`: lê os imports; `assistente*.ts`, `roteador.ts`, `autorizacaoPura.ts` não importam `agente.ts`, `agenteFerramentas.ts`, `conversationEngine*`,
`pedidoDoCliente*`, prompts do atendente; `agente*.ts` não importa `assistente*.ts`. Consultas do Arion pela equipe só pelas RPCs de painel (só admin). Voz com
`supabaseAdmin`: ferramentas de consulta passam a filtrar pelo papel antes de ler (financeiro sem `ler_conversa`/`buscar_cliente` com telefone) — lista no teste.
Pronto: teste verde; `deno check` das funções.

## 5. Ordem e paralelismo

1. 0.1 → baseline (§2) → 0.2.
2. Em paralelo: 1.1, 1.2, 1.3, 1.5, 1.8.
3. 1.4 (precisa de 1.1-1.3) → 1.6 (precisa de 1.4, 1.5) → 1.7.
4. 1.9 (precisa de #834 na main e de 1.1-1.4, 1.8).
5. Fase 2: 2.1, 2.3, 2.5 em paralelo; 2.2 depois de 2.1; 2.4 depois de 1.4.

Publicação (só com autorização explícita do dono, fora deste plano): migrações 193-196 **antes** das Edge Functions; Edge Functions antes do frontend (o app antigo recebe
"Atualize o app" no "Confirmar", falha segura). `deno check` do commit enviado; depois GET 405 / POST sem login 401.

## 6. Decisões do dono (só as que não dá para inferir)

- **D1 (passo 1.8)**: a confirmação de uma reserva gravada pelo Arion não chegou ao passageiro (envio falhou). O bot reenvia sozinho a **mesma** mensagem (ex.: até 3
  tentativas em 15 min) e só depois vira pendência, ou vira pendência da equipe na hora? Sem resposta: pendência na hora.
- **D2 (passo 1.2)**: exceção de preço. Quando o próprio admin diz no Assistente um valor fora da tabela, vale como exceção aprovada por ele (com justificativa
  registrada), ou precisa de outra pessoa? Atendente sempre depende de admin. Sem resposta: só admin aprova, inclusive a própria.

## 7. Riscos

- `fn_audit_trigger` e os `check` de `bot_operacoes`/`bot_transicoes` são compartilhados com o Arion: errar a cópia do corpo derruba a gravação do bot. Mitigação: copiar do
  arquivo mais novo, testes 01/02/06 no job SQL.
- Painel/qualidade passam a filtrar `motor`: copiar o corpo errado muda números do dono. Mitigação: diff do corpo antigo × novo = só o filtro.
- PRs #811/#552 em conflito com 1.6/1.7.
- A conferência de preço depende da Edge Function (preço é TS); um chamador `service_role` fora das funções poderia montar `args`. Mitigação: só as duas funções têm a chave;
  exceção de preço exige linha aprovada no banco.
- Voz continua lendo com `service_role` (privacidade, seção 11): só parcialmente coberto em 2.5.
- Concorrência real (duas conexões) não é testável no bloco SQL único; prova por trava + replay.
