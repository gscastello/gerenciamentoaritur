# Plano: Fases 4 e 5 do Arion, ensino, memória, supervisão e análises (Issue #841)

Base: prompt mestre §6, §7, §8, §9, §10, §11, §12 (Fases 4 e 5) e §13 (Aprendizado, Resiliência); `AGENTS.md` §2, §4, §6 e §8;
`docs/regras/bot.md` (aprendizado, trava das lições, banco de casos, avaliação gratuita, autoaperfeiçoamento); estado do código em
22/12/2026 (worktree `feature/841-arion-centro-de-comando`, depois de `2ede3fc`). Este documento é só o plano: nenhum código foi alterado.

**Limites que valem para todos os passos**
- Não tocar `pedidoDoCliente*.ts`, prompts do atendente (`agente.ts`, `botAnswer.ts`, `nluService.ts`, `assistentePuro.ts` só na
  parte das ferramentas do Assistente) nem o leitor do Agendado. Meta 99,9%.
- Nada de avaliação nem teste pago. O replay usa o simulador gratuito que já existe (`scripts/simulador/avaliar.ts`, §4.4).
- AGENTS §8: a IA interpreta (categoria, conteúdo, tema da análise); o código confere (risco, conflito, dado pessoal, preço,
  permissão). Nenhuma regex decide intenção. As regexes daqui só **barram** ou **sobem o risco**, nunca liberam.
- Migrações novas a partir de **203**, incrementais e idempotentes. Nenhuma é aplicada em produção neste plano. Testes SQL a
  partir de **22**, rodados no Postgres local de `docs/arion-evolucao/execucao-sql.md`.
- Nenhum dado de passageiro em arquivo, teste, mock, Issue ou PR (dados sintéticos).

## 0. O que já existe e será reaproveitado (conferido no código)

| Peça | Onde | Uso nas Fases 4 e 5 |
|---|---|---|
| Lições | `bot_learnings` (64): `kind`, `status` (`ativa/proposta/recusada/arquivada/desatualizada`, 160), `origem` (`aprendizado_ia/equipe/dono/arion`, 192), `teste`, `testado_em`, `risco` (`baixo/critico`), `proposed_content` (sugestão sem sobrescrever), `reviewed_by`, `evidence_count` | **É** a base de conhecimento do atendente. Nada de tabela nova de lição. |
| Histórico e reversão | gatilho `fn_licao_registra_transicao` + `bot_transicoes` (imutável, `entidade='licao'`, `dados.content_antes/depois`), `rpc_licao_reverter` (160, só admin) | Histórico e reversão de lição já prontos. |
| Aprovação no banco | `fn_licao_exige_aprovacao` (176): `operacao`/`situacao` nova ou alterada nasce `proposta` | Vira o portão geral por risco (§4.2). |
| Ensinar | `rpc_ensinar_ao_bot` (160; preço e telefone barrados), `rpc_ensinar_lugar` (94), `rpc_definir_endereco_de_costume` e `rpc_instruir_sobre_cliente` (95), `bairro_aliases` (75), equivalências (149), endereços aprendidos (188) | Cada categoria do §6.2 já tem onde viver (tabela abaixo). |
| Ensinar pela conversa | ferramentas `propor_licao`/`propor_lugar`/`propor_costume`/`propor_instrucao_cliente` (`roteador.ts`) → `assistente_propostas` (193) → executor `rpc_assistente_decidir` (196) | O ensino da conversa já passa por proposta e confirmação. |
| Regressão offline | `regressaoDaLicaoPura.ts` (dado pessoal, valor/hora/dia sem fonte, permissão, duplicata, risco por tipo; `replay: "nao_feito"`), `bot-aprender {acao:"testar"}`, botão "Testar todas" | Continua sendo o primeiro filtro; ganha o resultado do replay. |
| Autoaperfeiçoamento | `autoaperfeicoamentoPura.ts` (`decidirDaProposta(r, replay?)`), rotina 04:50 (192) | Passa a usar o replay quando houver. |
| Trava das lições | `settings.bot_licoes_trava` (`off` hoje), `licoesQueValem` | **Não muda** neste plano. |
| Replay gratuito | `scripts/simulador/avaliar.ts` + `atender.ts` (`SIM_MODELO=arquivo`, subagentes Haiku, espelho em `~/.simulador/`, nota do código, `--rep 1..5`) | Base do teste de comportamento antes de ativar lição crítica (§4.4). |
| Tela de lições | `app/tabs/SistemaBotAprendizado.jsx` + `services/botLearningService.js` + `hooks/useBotLearnings.js` (lista, histórico, reverter, testar) | Ganha categoria, risco, conflito, replay e "Aprovar" pela RPC. |
| Painel e qualidade | `rpc_arion_painel` (166), `rpc_arion_qualidade` (171), `fn_erros_das_operacoes` (161), `SistemaArion.jsx`, `domain/arionPainel.js` ("sem dado", nunca 0%) | A Fase 5 lê destas e completa, sem refazer. |
| Custos | `ia_custos` (144; tokens, `operacao_id`, `latencia_ms`, `ferramentas` em 170; origem revisor 178), `assistente_uso` (86; `correlation_id` em 201) | Custo por motor e por operação (§5.2). |
| Operações e recuperação | `bot_operacoes` (159; `motor` em 193), `bot_tarefas` (162), vigia (163: `em_execucao` > 10 min vira `reconciliar_operacao`), reenvio da confirmação (198/199), `auditoria_reservas` (173), `bot_unanswered` (perguntas sem resposta, com `reason`) | Visão de pendentes/interrompidas só lê; a recuperação continua nos mecanismos existentes. |
| Contrato e roteador | `contratoArion.ts` (`estadoPadrao`), `roteador.ts` (`ROTAS`, natureza consulta/preparação/execução), `autorizacaoPura.ts` | Ferramentas novas entram aqui; autonomia (§9) continua vindo do servidor. |

### Categorias do §6.2 → onde já vivem (sem duplicar)

| Categoria | Armazenamento | Ferramenta de ensino |
|---|---|---|
| Fatos | `bot_learnings.kind in ('fato','negocio')` | `propor_licao` |
| Localidades | lugares/equivalências (`rpc_ensinar_lugar`) | `propor_lugar` |
| Endereços | endereços aprendidos (188), endereço de costume (95) | `propor_costume` |
| Apelidos e variações | `bairro_aliases` (75), equivalências (149) | `propor_lugar` (nome alternativo → bairro) |
| Regras operacionais | `kind in ('operacao','situacao')` | `propor_licao` |
| Linguagem e comunicação | `kind in ('linguagem_cliente','dito_pelo_cliente')` | `propor_licao` |
| Preferências de atendimento | `kind in ('estilo_atendente','fluxo_agendamento')` | `propor_licao` |
| Instruções de clientes | `customers.bot_instructions` | `propor_instrucao_cliente` |
| Procedimentos administrativos | **memória administrativa** (nova, §4.7), categoria `procedimento` | `propor_memoria` |

A categoria é **derivada** de onde o conhecimento mora (mapa puro, §4.1), não é coluna nova. O único armazenamento novo das duas
fases é a memória administrativa, porque nada no repo guarda decisões do administrador fora do histórico bruto.

## 1. Decisões de arquitetura

1. **Risco é conferido pelo código, não declarado pela IA.** `fn_conhecimento_risco(categoria, texto)` no banco (espelho puro em
   TS) devolve `critico` se a categoria for fato/regra operacional, se for instrução de cliente ou memória que fale de preço,
   cobrança, pagamento, capacidade/vaga/lotação, horário, disponibilidade, cancelamento, desconto/gratuidade ou permissão/papel,
   ou se houver número de dinheiro, hora ou dia da semana. Senão `baixo`. A IA só escolhe a categoria; errar a categoria para
   baixo não libera nada, porque o texto também é conferido.
2. **Portão de ativação no banco.** Uma lição só fica `ativa` se: risco `baixo`; **ou** risco `critico` com aprovação do dono
   (`reviewed_by` preenchido, `needs_review=false`), teste offline aprovado e replay aprovado (`teste->'replay'->>'veredito' =
   'aprovado'`). A reversão (`app.licao_motivo='reversao'`) continua passando: restaura estado já aprovado antes.
   Em INSERT o portão rebaixa para `proposta` (como a 176 faz hoje). Em UPDATE feito por uma pessoa o portão **recusa com erro**
   (`LICAO_CRITICA_SEM_TESTE`), para a tela nunca mostrar "aprovada" quando o banco manteve `proposta` (§13 critério 6).
   As ~293 lições ativas antigas não são tocadas (o gatilho só age em mudança).
3. **Nenhuma lição ou memória concede permissão.** Nenhuma RPC de autorização (`fn_has_role`, `fn_assistente_pode`,
   `fn_bot_pode_agir`, executor 196) lê `bot_learnings` ou a memória; teste SQL prova isso por catálogo (nenhuma função de
   autorização referencia essas tabelas). Texto que tenta conceder permissão sobe para `critico` e vai para revisão.
4. **Conflito nunca sobrescreve calado.** Hoje `rpc_ensinar_ao_bot` faz `update ... content = v_conteudo` no mesmo título, até em
   lição revisada (bug do §6.4). Passa a: mesmo título e texto diferente de lição **revisada** → grava `proposed_content` (sugestão
   que já existe desde a 64) e responde `conflito`; lição parecida com outro título (mesmo `kind`, `similarity` do `pg_trgm` ≥
   0,5 no conteúdo) → responde `conflitos: [{id, title}]` e o cartão mostra antes de confirmar.
5. **Replay = simulador gratuito com a lição injetada.** A versão "nova" é a mesma árvore de código com a lição a mais no espelho;
   a "base" é a mesma árvore sem ela. Respostas do modelo por subagentes Haiku (`SIM_MODELO=arquivo`). Se as instruções não
   mudarem com a lição (o tipo dela não entra no prompt simulado), o veredito é `sem_efeito_no_simulador`, que **não** satisfaz o
   portão: replay que não exercita a lição não vale como prova.
6. **Memória administrativa ≠ histórico bruto ≠ lição.** Tabela `arion_memoria`, lida só pelo Assistente/Arion da equipe (parte
   variável do prompt, depois do ponto de cache). **Nunca** entra no prompt do atendente do WhatsApp nem em regra de preço,
   vaga, horário ou permissão.
7. **Escrita pela conversa = proposta + confirmação** (mesmo caminho da Fase 1: `assistente_propostas` → executor). Escrita pela
   tela = RPC com `auth.uid()` admin (o clique é a confirmação). O executor chama as mesmas RPCs da tela com `p_actor`, como já
   faz com `rpc_ensinar_ao_bot`.
8. **Análises só leem e só com dado real.** Cada número sai como `{valor, amostra, fonte}`; sem amostra, `valor = null` e o texto
   é "sem dados"; o que não é medido sai `nao_medido` com o motivo. Motor Arion e Assistente sempre separados.
9. **Sugestões proativas não executam nada.** São texto + frase pronta para a conversa (padrão de `frasePraEnsinar`): o dono toca,
   a frase vai para a entrada do Arion e qualquer mudança segue o fluxo de proposta e confirmação.
10. **Recuperação** continua nos mecanismos que existem (vigia 163, `reconciliar_operacao`, reenvio 198/199). A Fase 5 só
    mostra o que está pendente/interrompido e o próximo passo, com o texto do §10.

## 2. Contratos

### Banco

```sql
-- 203
fn_conhecimento_risco(p_categoria text, p_texto text) returns text            -- 'baixo' | 'critico', immutable, sem grant a authenticated
rpc_licao_previa(p_actor uuid, p_tipo text, p_titulo text, p_conteudo text) returns jsonb
  -- service_role; ator por fn_ator_efetivo; {success, categoria, risco, exige_aprovacao, conflitos:[{id,title,status}], mesmo_titulo:{id,status}|null}
rpc_ensinar_ao_bot(...)            -- mesma assinatura (160); + risco gravado; conflito -> proposed_content; resposta ganha 'conflito', 'risco'
rpc_licao_decidir(p_licao uuid, p_decisao text, p_motivo text default null) returns jsonb
  -- só admin (auth.uid()); 'aprovar' | 'recusar' | 'arquivar'; aprovar crítico sem replay -> {success:false, codigo:'LICAO_SEM_REPLAY'}
fn_licao_registrar_replay(p_licao uuid, p_replay jsonb) returns jsonb
  -- só o dono do banco e service_role (ver decisão D1); valida chaves {veredito, base_sha, rodada, casos, erros_base, erros_nova, rep, em}
rpc_instruir_sobre_cliente(...)    -- mesma assinatura (95); instrução crítica só por admin: {success:false, codigo:'INSTRUCAO_CRITICA_SO_ADMIN'}

-- 204
arion_memoria(id uuid, conteudo text 10..800, categoria text check in ('decisao','preferencia_operacao','instrucao_permanente',
  'projeto','problema_investigado','comportamento_sistema','contexto_tarefa','procedimento'), origem text check in ('conversa','tela','sugestao'),
  responsavel uuid not null, escopo text check in ('global','pessoal'), user_id uuid null (pessoal = dono da memória),
  estado text check in ('ativa','arquivada','removida','expirada'), relevancia smallint 1..5 default 3, expira_em timestamptz null,
  conteudo_anterior text null, correlation_id uuid null, criado_em, atualizado_em, usado_em timestamptz null)
rpc_memoria_salvar(p_id uuid, p_conteudo text, p_categoria text, p_escopo text, p_relevancia int, p_expira_em timestamptz, p_actor uuid default null)
rpc_memoria_estado(p_id uuid, p_estado text, p_actor uuid default null)        -- arquivar / remover / reativar
rpc_memoria_listar(p_actor uuid, p_busca text, p_categoria text, p_estado text, p_limite int) -- service_role e admin
fn_purgar_arion_memoria()                                                      -- removida há 30 dias = delete; expira_em vencido = 'expirada'

-- 205: assistente_propostas.tipo e fn_assistente_pode aceitam 'memorizar', 'esquecer_memoria'; executor 196 ganha os dois ramos

-- 206
rpc_arion_analise(p_tema text, p_dias int default 7, p_actor uuid default null) returns jsonb
  -- admin ou service_role com ator admin; temas: desempenho, transferencias, sem_resposta, erros_repetidos, reservas_pendentes,
  -- alteracoes, cancelamentos, operacoes_falhas, sem_confirmacao, inconsistencias, operacoes_pendentes
  -- {success, tema, desde, ate, itens:[...] (máx. 20, sem telefone), contagens:{chave:{valor|null, amostra, fonte}}}
-- 207
rpc_arion_metricas(p_dias int default 7, p_actor uuid default null) returns jsonb
  -- {success, desde, ate, arion:{metrica:{valor|null, amostra, fonte|motivo}}, assistente:{...}}
```

### Deno (`supabase/functions/_shared`)

```ts
// conhecimentoPuro.ts (novo, puro, + teste)
export type Categoria = "fato" | "localidade" | "endereco" | "apelido" | "regra_operacional" | "linguagem"
  | "preferencia_atendimento" | "instrucao_cliente" | "procedimento";
export function categoriaDaLicao(kind: TipoLicao): Categoria;
export function riscoDoConhecimento(categoria: Categoria, texto: string): "baixo" | "critico";   // espelho de fn_conhecimento_risco
export function problemasDaMemoria(m: { conteudo: string; expira_em: string | null }): string[]; // telefone/documento, R$, tempo relativo sem expira_em

// regressaoDaLicaoPura.ts (muda): replay deixa de ser só "nao_feito"
export type Replay = "nao_feito" | { veredito: "aprovado" | "erro_novo" | "sem_efeito_no_simulador" | "incompleto";
  base_sha: string; rodada: string; casos: number; erros_base: number; erros_nova: number; rep: number; em: string };

// analisePura.ts (novo, puro, + teste)
export type Medida = { valor: number | null; amostra: number; fonte?: string; motivo?: string };
export function textoDaMedida(m: Medida, unidade?: string): string;                 // null -> "sem dados"; nao_medido -> motivo; nunca "0" sem amostra
export function sugestoesDaAnalise(a: AnaliseCompleta): { id: string; texto: string; frase: string }[];  // não executa nada
```

Ferramentas novas do Assistente (todas em `ROTAS` e `autorizacaoPura.ts`):

| Ferramenta | Motor | Natureza | Papel |
|---|---|---|---|
| `consultar_licoes` (busca, categoria, risco, conflito, histórico de uma) | arion | consulta | admin, atendente |
| `consultar_memoria` | assistente | consulta | admin (pessoal: só a própria) |
| `propor_memoria` (`memorizar` / `esquecer_memoria`) | assistente | preparação | admin |
| `analisar` (`tema`, `dias`) → `rpc_arion_analise` | arion | consulta | admin |
| `metricas` (`dias`) → `rpc_arion_metricas` | arion | consulta | admin |

## 3. Fase 4: ensino e memória

### 4.0 Conferência rápida antes de começar (scout, 1 passo, só leitura)
Confirmar e anotar no PR: (a) que `rpc_caderno_do_atendente` (usada em `agente.ts:261`) lê `bot_learnings` e de que tipos;
(b) se o espelho do simulador entrega o caderno (stub de RPC em `scripts/simulador/stubEspelho.ts`/`postgrest.ts`); (c) colunas de
`bot_unanswered` e `auditoria_reservas`; (d) o formato de `args` de `ensinar` em `propostaPura.ts`.
**Pronto:** quatro respostas com arquivo:linha. **Agente:** scout.

### 4.1 Categorias e risco puros
- **Arquivos:** novo `supabase/functions/_shared/conhecimentoPuro.ts` + `.test.ts`; novo `frontend/src/domain/conhecimento.js`
  (só rótulos e `categoriaDaLicao`, para a tela) + `__tests__/conhecimento.test.js`. Atualizar a lista de módulos puros em `AGENTS.md` §2.
- **Testes (Deno):** cada `kind` cai numa categoria; "R$ 50", "às 5h", "sábado", "pode cancelar sem avisar", "desconto", "vaga",
  "lotação", "liberar acesso" → `critico`; "o cliente diz 'busca' para falar do ponto" → `baixo`; mesma tabela de casos usada pelo
  teste SQL 22 (os dois lados têm de concordar). `problemasDaMemoria`: telefone, CPF, R$, "amanhã" sem `expira_em`.
- **Pronto:** `deno test supabase/functions/_shared/conhecimentoPuro.test.ts` e `npm run test` verdes; Stryker do `domain` ≥ 75.
- **Agente:** builder. **Paralelo** com 4.2, 4.4, 4.7, 5.1, 5.2, 5.3 (arquivos disjuntos).

### 4.2 Migração 203: risco, conflito, portão e aprovação
- **Arquivo:** `database/203-conhecimento-risco-e-aprovacao.sql`; teste `database/tests/22-conhecimento-risco-conflito.sql`.
- **Conteúdo:** `fn_conhecimento_risco`; `rpc_ensinar_ao_bot` redefinida **a partir do corpo vivo da 160** (só muda: grava `risco`;
  conflito em lição revisada → `proposed_content`/`proposed_at` em vez de `content`; resposta com `risco`, `conflito`, `conflitos`);
  `fn_licao_exige_aprovacao` substituída pelo portão da decisão 2 (o nome e o gatilho continuam os da 176); `rpc_licao_decidir`;
  `fn_licao_registrar_replay`; `rpc_licao_previa`; `rpc_instruir_sobre_cliente` redefinida a partir do corpo vivo da 95 com o bloqueio
  de instrução crítica por não admin. Grants: `revoke all ... from public, anon` e `grant` só ao que cada função precisa; `rpc_*`
  `security definer` com `fn_has_role`/`fn_ator_efetivo` (AGENTS §6). Antes de redefinir, conferir com `grep` que 160/95 são as
  últimas versões.
- **Teste 22 (casos do §13 Aprendizado):** ensino simples por atendente (`linguagem`) fica `ativa` e `risco=baixo`; ensino
  conflitante em lição revisada não muda `content` e grava `proposed_content`; regra crítica por admin nasce `proposta`; `rpc_licao_decidir
  aprovar` sem replay → `LICAO_SEM_REPLAY`; com replay `erro_novo` ou `sem_efeito_no_simulador` → recusa; com replay `aprovado` → `ativa`;
  reprovação → `recusada` com transição; reversão volta texto e estado; `update` direto para `ativa` de lição crítica sem requisitos
  → erro; lição antiga ativa sem `risco` continua ativa (não regride); por catálogo, nenhuma função de autorização cita
  `bot_learnings`/`arion_memoria`; atendente com instrução crítica de cliente → `INSTRUCAO_CRITICA_SO_ADMIN`.
- **Pronto:** rodada completa local (`node run.mjs`) com 0 migração quebrada e todos os testes OK, menos 04b e 07b (conhecidas);
  resultado anotado em `execucao-sql.md`.
- **Agente:** builder. **Paralelo** com 4.1, 4.4, 4.7, 5.1, 5.2, 5.3. Rodar o banco local um builder por vez (mesma porta).

> **Numeração atual (22/12):** a 4.2 saiu como **204** (não 203). O passo 4.3 virou a migração **205-replay-da-licao.sql** (teste SQL
> `24-replay-da-licao.sql`). Os passos seguintes se deslocam: memória administrativa = **206**, memória pela conversa = **207**,
> análises = **208**, métricas = **209**. Onde o texto abaixo disser 203 a 208, leia pela tabela.
>
> **4.3 como foi feito:** `exige_dono` separa conflito de política de reprovação (`aprovado` = só falha real); o portão crítico
> exige dono (`rpc_licao_decidir`) + teste sem falha + replay `aprovado` do mesmo md5; o gatilho preserva o replay quando o texto
> não muda (o reteste offline regrava o `teste` inteiro); `fn_licao_registrar_replay` exige `codigo` (64 hex), guarda `motivo` e aceita
> `rep` 0 a 5; `decidirDaProposta(r, replay)` usa o `veredito`. O hash do texto é calculado no banco (md5), por isso a preservação é do gatilho, não do TS.

### 4.3 Replay no resultado do teste e no autoaperfeiçoamento
- **Arquivos:** `regressaoDaLicaoPura.ts` (+ teste), `autoaperfeicoamentoPura.ts` (+ teste), `autoaperfeicoamentoRun.ts`,
  `aprendizadoRun.ts` (preservar `teste.replay` ao retestar: o teste offline não apaga um replay já registrado da mesma versão do conteúdo).
- **Mudança:** tipo `Replay`; `regressaoDaLicao` aceita o replay anterior e o devolve se o conteúdo não mudou (hash do conteúdo no
  replay); `decidirDaProposta(r, replay)` usa `veredito`. O autoaperfeiçoamento continua só gravando `proposta`/`recusada`.
- **Testes:** conteúdo mudou → replay volta a `nao_feito`; `erro_novo` → recusar; `aprovado` + crítico → `aguardar_dono`.
- **Pronto:** `deno test supabase/functions/_shared` e `deno check` verdes. **Agente:** builder. **Depois** de 4.1.

### 4.4 Replay gratuito de lição no simulador (como exatamente)
- **Arquivos:** `scripts/simulador/stubEspelho.ts` (ou `postgrest.ts`, conforme 4.0), `atender.ts`, `avaliar.ts`, `avaliarPura.ts`,
  `simulador.test.ts`, `README.md`.
- **Mudança:** `--licao <arquivo.json>` (`{id, kind, title, content}`; o arquivo fica em `~/.simulador/licoes/`, fora do repo).
  `atender.ts` com `SIM_LICOES_EXTRA=<arquivo>` acrescenta a lição como `ativa` à `bot_learnings` do espelho e ao caderno simulado.
  `avaliar.ts --licao X` roda `atender.ts` duas vezes **na mesma pasta**: base sem a lição, nova com a lição (não cria worktree);
  compara pelo placar que já existe, repete `--rep 1..5` os casos que diferem e grava
  `~/.simulador/relatorios/licao-<id>.json` com o objeto `Replay` (veredito, `base_sha` = `git rev-parse --short HEAD`, casos,
  erros_base, erros_nova, rep, hash do conteúdo). Se o hash das instruções (`instrucoes-<hash>.txt`) for igual nas duas → veredito
  `sem_efeito_no_simulador`. Faltou resposta → `incompleto` (código 2, como hoje).
- **Como o Claude roda (sem API, sem chave):** 1) atualizar o espelho (README, passo 1, só `select` pelo MCP); 2) exportar a lição
  candidata para `~/.simulador/licoes/<id>.json` (select da `bot_learnings` pelo MCP); 3) `deno run -A scripts/simulador/avaliar.ts
  --licao ~/.simulador/licoes/<id>.json`; 4) a cada `PENDENTE`, subagentes Haiku respondem os `*.pedido.txt` (brief do README, sem
  gabarito); 5) repetir até sair 0 ou 1; 6) registrar o veredito (decisão D1). A rodada completa é pesada para o banco só na
  atualização do espelho: fazer à noite (memória "avaliação pesa no banco").
- **Testes:** `simulador.test.ts` com espelho sintético: lição injetada aparece no pedido ao modelo; sem lição, hash igual →
  `sem_efeito_no_simulador`; placar pior na nova → `erro_novo`.
- **Pronto:** testes verdes; um replay de ponta a ponta numa lição sintética de `estilo_atendente` com `--max 3`, relatório no PR.
- **Agente:** builder. **Paralelo** com 4.1, 4.2, 4.7, 5.x.

### 4.5 Ensino pela conversa mostra categoria, risco e conflito
- **Arquivos:** `_shared/assistente.ts` (montagem do cartão de `propor_licao`/`propor_instrucao_cliente`), `_shared/roteador.ts`
  (`consultar_licoes`), `_shared/autorizacaoPura.ts`, `_shared/assistentePuro.ts` **só** a definição das ferramentas e o texto do
  cartão (não as instruções do atendente), testes de cada um.
- **Mudança:** antes de criar a proposta de lição, chamar `rpc_licao_previa`; o resumo do cartão ganha "Categoria", "Risco" e,
  se houver, "Parecida com: <título>" e "Vai para revisão e teste antes de valer" (crítica). `consultar_licoes` lê
  `bot_learnings` (sem `content` de recusadas) e `bot_transicoes` da lição pedida. Evento JSON `assistente_licao_previa`
  `{correlation_id, risco, conflitos: n}`.
- **Testes:** Deno: cartão crítico traz o aviso; conflito aparece; `consultar_licoes` negado a motorista/financeiro.
- **Pronto:** `deno check` + `deno test` verdes. **Agente:** builder. **Depois** de 4.1 e 4.2. Mesmo builder de 4.9 e 5.4
  (mesmos arquivos: `assistente.ts`, `roteador.ts`, `autorizacaoPura.ts`), em sequência.

### 4.6 Tela de lições: categoria, risco, conflito, replay e aprovação pelo banco
- **Arquivos:** `app/tabs/SistemaBotAprendizado.jsx`, `services/botLearningService.js` (`decidir` → `rpc_licao_decidir`; o
  `update` direto de `status` sai da tela), `hooks/useBotLearnings.js`, `domain/conhecimento.js`, e2e `frontend/e2e/` da aba.
- **Mudança:** filtro por categoria; selo de risco; "Sugestão de atualização" já existe (`proposed_content`) e passa a ser
  chamada de conflito; estado do replay ("sem replay", "aprovado em <data>", "erro novo", "sem efeito no simulador"); "Aprovar"
  desabilitado com motivo quando crítica sem replay; erro do banco aparece como está (nunca "aprovada" sem `success`).
  Checklist §5 do AGENTS (Skeleton, Presence, `prefers-reduced-motion`, 320–430 px).
- **Testes:** vitest do domínio; e2e: aprovar baixa → ativa; crítica sem replay → botão desabilitado com o motivo.
- **Pronto:** `npm run lint`, `knip`, `arch`, `test`, `test:e2e` (aba), `build` verdes. **Agente:** builder. **Depois** de 4.2.

### 4.7 Migração 204: memória administrativa
- **Arquivos:** `database/204-memoria-administrativa.sql`; teste `database/tests/23-memoria-administrativa.sql`.
- **Conteúdo:** tabela do §2; RLS: select para admin (global e a própria pessoal); sem insert/update/delete direto para ninguém
  (revogar também de `service_role`, lição da 193); escrita só por `rpc_memoria_salvar`/`rpc_memoria_estado` (`security definer`, admin por
  `fn_ator_efetivo`/`fn_has_role`). Conferências no banco: 10–800 letras; sem 8+ dígitos (telefone/documento); sem `R$`/"reais";
  palavras de tempo relativo ("hoje", "amanhã", "esta semana") exigem `expira_em` (memória temporária nunca vira permanente);
  `fn_conhecimento_risco = 'critico'` → `relevancia` máxima 3 e marcação `critica` só informativa (memória não muda nada além do
  contexto). Corrigir guarda `conteudo_anterior` (um nível de desfazer). `bot_transicoes.entidade` aceita `'memoria'`, só com
  `de`/`para`/`por`/`motivo` (sem texto: a linha é imutável e a remoção precisa apagar o conteúdo de verdade).
  Retenção: `fn_purgar_arion_memoria` diária pelo pg_cron (03:50, padrão da 202): `removida` há 30 dias = `delete`; vencida = `expirada`.
- **Teste 23:** salvar, corrigir (anterior guardado), arquivar, remover e purgar; telefone, preço e "amanhã" sem prazo recusados;
  atendente não lê nem escreve; pessoal de outro admin não aparece; `delete` direto negado a `service_role`; o job existe no stub.
- **Pronto:** rodada local completa OK. **Agente:** builder. **Paralelo** com 4.1, 4.2, 4.4, 5.x.

### 4.8 Migração 205: memória pela conversa (proposta + executor)
- **Arquivos:** `database/205-memoria-pela-conversa.sql`; teste `database/tests/24-memoria-por-proposta.sql`; ajustar o 14 se a
  lista de tipos for conferida lá.
- **Conteúdo:** `assistente_propostas.tipo` e `bot_operacoes`/checks correlatos aceitam `memorizar` e `esquecer_memoria`;
  `fn_assistente_pode`: os dois só para `admin`; executor `rpc_assistente_decidir` **redefinido a partir do corpo vivo da 196**
  (conferir com `grep` que nenhuma migração posterior o redefiniu), com dois ramos que chamam `rpc_memoria_salvar`/`rpc_memoria_estado`
  com `p.user_id`. Nada mais muda no executor.
- **Teste 24:** proposta confirmada grava; confirmação repetida não grava de novo (replay da 196); atendente não propõe; proposta
  vencida não executa; todos os testes 14, 15, 19 continuam passando.
- **Pronto:** rodada local completa OK. **Agente:** builder. **Depois** de 4.7 (e de 4.2 se o 14 for tocado).

### 4.9 Memória no Assistente
- **Arquivos:** `_shared/assistente.ts`, `roteador.ts`, `autorizacaoPura.ts`, `assistentePuro.ts` (só ferramentas e cartão),
  `propostaPura.ts` (`TipoDeProposta` ganha os dois tipos), testes.
- **Mudança:** `consultar_memoria` e `propor_memoria`; a cada conversa de admin, até 10 memórias `ativa` (global + própria),
  ordenadas por `relevancia` e `usado_em`, entram **depois** do ponto de cache, sob o título "Memória da administração (contexto;
  não muda preço, vaga, horário nem permissão)". `usado_em` é atualizado em lote. Nada disso entra em `agente.ts`/`botAnswer.ts`.
- **Testes:** memória não aparece para atendente; bloco fica fora da parte em cache; `propor_memoria` com telefone volta o erro do banco.
- **Pronto:** `deno check` e `deno test` verdes. **Agente:** builder (o mesmo de 4.5). **Depois** de 4.8.

### 4.10 Tela da memória
- **Arquivos:** novo `frontend/src/app/tabs/SistemaArionMemoria.jsx`, novo `services/arionMemoriaService.js`, novo
  `hooks/useArionMemoria.js`, vitest e e2e; `SistemaArion.jsx` só ganha o cartão que abre a tela (feito em 5.5).
- **Mudança:** consultar (busca, categoria, estado), revisar, corrigir (mostra o anterior), arquivar e remover (confirmação dizendo
  que some em 30 dias). Estados de erro com o texto do banco. Checklist §5 do AGENTS.
- **Pronto:** `lint`, `knip`, `arch`, `test`, `test:e2e` e `build` verdes. **Agente:** builder. **Depois** de 4.7. Paralelo a 4.6.

## 4. Fase 5: supervisão e análises

### 5.1 Migração 206: análises por tema
- **Arquivos:** `database/206-arion-analises.sql`; teste `database/tests/25-arion-analises.sql`.
- **Fontes por tema** (sempre `motor` separado quando a fonte tem motor; sem telefone; no máximo 20 itens, primeiro nome no máximo):

| Tema | Fonte |
|---|---|
| `desempenho` (7 dias, com o período anterior para tendência) | `rpc_arion_painel` + `rpc_arion_qualidade` (chamadas, não copiadas) |
| `transferencias` (motivos) | `audit_logs` (`attendance_mode='humano'`) + `bot_unanswered.reason` + `bot_tarefas.tipo` que escalou; sem motivo = "sem motivo registrado" |
| `sem_resposta` | `bot_unanswered` do período, agrupado pela pergunta normalizada |
| `erros_repetidos` | `fn_erros_das_operacoes` (161) + `bot_correcoes` agrupadas por `area` |
| `reservas_pendentes` / `inconsistencias` | `auditoria_reservas` (173) abertos + reservas `pendente` sem telefone/ponto |
| `alteracoes` / `cancelamentos` | `audit_logs` de `reservations` por quem fez (bot, Assistente pela `operacao_id`, equipe) |
| `operacoes_falhas` | `bot_operacoes` (`falhou`, `parcialmente_concluida`, `interrompida`) por motor + `assistente_propostas` `falhou` com `motivo` |
| `sem_confirmacao` | `bot_tarefas` de comunicação (198) não concluídas |
| `operacoes_pendentes` (§10) | `bot_operacoes` `em_execucao` > 10 min e `interrompida`, `bot_tarefas` `aguardando_humano`/`falhou`, propostas `falhou` nas 24 h; cada item com `proximo_passo` (código fechado) |

- **Teste 25:** banco vazio → toda contagem `valor null, amostra 0` (nunca 0); dados sintéticos de Arion e Assistente aparecem
  separados; atendente/motorista recusados; `service_role` sem ator admin recusado; nenhum campo `phone` na saída.
- **Pronto:** rodada local OK. **Agente:** builder. **Paralelo** com 4.x e 5.2, 5.3.

### 5.2 Migração 207: métricas do §8.3 por motor
- **Arquivos:** `database/207-arion-metricas.sql`; teste `database/tests/26-arion-metricas.sql`.
- **Medidas e fonte** (o que não tem fonte sai `nao_medido` com o motivo):

| Métrica | Arion (WhatsApp) | Assistente (equipe) |
|---|---|---|
| Mensagens | `whatsapp_messages` inbound | `assistente_conversas` papel `usuario` (30 dias de retenção) |
| Operações iniciadas/concluídas/parciais/falhas | `bot_operacoes` `motor='arion'` por estado | `bot_operacoes` `motor='assistente'` + `assistente_propostas` por estado |
| Transferências para humano | `audit_logs` (painel 166) | `nao_medido` (não existe) |
| Tempo de processamento | `whatsapp_messages.processado_em - created_at` (p50/p90) | `nao_medido` |
| Latência por ferramenta | `nao_medido` (`ia_custos.latencia_ms` é por chamada, não por ferramenta); mostrar latência por chamada | `nao_medido` |
| Tokens | `ia_custos.tokens_*` (origens do atendimento) | `assistente_uso` entrada/saída/cache |
| Custo por motor | `ia_custos` + `revisoes_reservas.custo` | `assistente_uso.custo_usd` |
| Custo por operação | média por `ia_custos.operacao_id` não nulo | média por `assistente_uso.correlation_id` não nulo |
| Uso de ferramentas | `unnest(ia_custos.ferramentas)` | `nao_medido` |
| Taxa de sucesso | concluídas ÷ encerradas (como `domain/arionPainel.js`) | concluídas ÷ (concluídas + falhas) |
| Recuperação de falhas | `bot_tarefas` `reconciliar_operacao` concluídas ÷ abertas | `nao_medido` |
| Reservas criadas/alteradas/canceladas | `audit_logs` de `reservations` pelo usuário do bot | `audit_logs` com `operacao_id` de operação `motor='assistente'` |

- **Teste 26:** vazio → tudo `null`/`nao_medido`; custo do Assistente nunca soma no do Arion; média por operação ignora `operacao_id` nulo.
- **Pronto:** rodada local OK; tabela "o que não é medido" copiada para `docs/regras/bot.md` (painel). **Agente:** builder. **Paralelo**.

### 5.3 Texto honesto e sugestões puras
- **Arquivos:** novo `_shared/analisePura.ts` + teste; novo `frontend/src/domain/arionAnalise.js` + vitest (próximo passo do
  §10 por código, rótulos das métricas, `textoDaMedida`).
- **Sugestões (só texto + frase):** endereços com correção repetida (`bot_correcoes` área `leitura_agendado` ≥ 3 no período) →
  "Ensinar lugar..."; reservas incompletas subindo (período atual > anterior × 1,5 com amostra ≥ 10); operação falhando ≥ 3 vezes
  com o mesmo erro; lições `desatualizadas` ou ativas sem revisão há 90 dias (`fn_flag_stale_bot_learnings`) → "Revisar lições";
  perguntas sem resposta repetidas ≥ 3. Sem amostra mínima, nenhuma sugestão.
- **Testes:** amostra abaixo do mínimo → nada; nenhuma sugestão traz verbo de execução sem passar pela conversa.
- **Pronto:** testes verdes; módulo listado em `AGENTS.md` §2. **Agente:** builder. **Paralelo**.

### 5.4 Ferramentas de análise na conversa
- **Arquivos:** `_shared/assistente.ts`, `roteador.ts`, `autorizacaoPura.ts`, `assistentePuro.ts` (definição das ferramentas `analisar`
  e `metricas`), testes.
- **Mudança:** a IA escolhe o tema pela pergunta (§8.1; nada de lista de frases); o resultado vai ao modelo já com `textoDaMedida`
  aplicado (o "sem dados" chega pronto) e as sugestões de `sugestoesDaAnalise`. Indicador de autonomia (Fase 3) mostra "consulta".
  Evento `assistente_analise` `{correlation_id, tema, amostra}`.
- **Testes:** rota é `consulta` do motor `arion`; atendente negado; resposta com `null` nunca vira "0".
- **Pronto:** `deno check`/`deno test` verdes. **Agente:** builder (o mesmo de 4.5/4.9), **depois** de 5.1, 5.2, 5.3 e 4.9.

### 5.5 Painel: métricas por motor, pendentes e sugestões
- **Arquivos:** `app/tabs/SistemaArion.jsx`, `services/arionPainelService.js` (duas fontes novas no `Promise.allSettled`; falha vira
  cartão sem dado, como hoje), `domain/arionPainel.js`/`arionAnalise.js`, e2e do Sistema → Arion.
- **Mudança:** cartões "Métricas por motor" (Arion e Assistente lado a lado, "sem dados" e "não medido" visíveis), "Operações
  pendentes e interrompidas" (o que houve + próximo passo do §10), "Sugestões" (botão que abre a tela Arion com a frase na entrada),
  "Memória" (abre 4.10). Lazy + Skeleton (checklist §5).
- **Pronto:** `lint`, `knip`, `arch`, `test`, `test:e2e`, `build` verdes. **Agente:** builder. **Depois** de 5.1–5.3 e 4.10.

### 5.6 Documentação e fechamento
- **Arquivos:** `docs/regras/bot.md` (seções: categorias e risco, portão e replay, memória, análises e "não medido"),
  `docs/arion-evolucao/execucao-sql.md` (rodada final), `AGENTS.md` §2 (módulos puros novos).
- **Pronto:** rodada local completa + `deno test supabase/functions/_shared` + checks do frontend verdes, com números no PR (`Refs #841`).
  **Agente:** builder; revisão final do architect (mexe em executor, RLS e portão de lição).

## 5. Ordem e paralelismo

| Onda | Passos (paralelos dentro da onda) | Por quê |
|---|---|---|
| A | 4.0 (scout) | fatos que mudam 4.4 e 5.1 |
| B | 4.1 · 4.2 · 4.4 · 4.7 · 5.1 · 5.2 · 5.3 | arquivos disjuntos; o banco local roda um por vez |
| C | 4.3 · 4.8 | 4.3 depende de 4.1; 4.8 de 4.7 |
| D | 4.5 → 4.9 → 5.4 (um builder, em sequência) · 4.6 · 4.10 | os três primeiros tocam os mesmos arquivos da Edge Function |
| E | 5.5 → 5.6 → revisão do architect | painel junta tudo |

Publicação (fora deste plano): migrações 203–207 e a Edge `assistente` seguem AGENTS §11 (PR, `deno check` do SHA, conferir depois).
Nada muda `bot_licoes_trava` nem o prompt do atendente: ligar a trava em `on` continua sendo decisão do dono já registrada em `bot.md`.

## 6. Riscos

1. **Redefinir o executor 196 (4.8)** pode quebrar a Fase 1. Mitigação: copiar o corpo vivo, só acrescentar ramos, rodar 14/15/19.
2. **Portão novo muda o hábito do dono:** lição crítica ensinada por ele não vale na hora; espera o replay. É o que o §6.3/§6.5 pede;
   a resposta do cartão diz isso com clareza.
3. **Replay fraco para alguns tipos:** se o tipo da lição não chega ao prompt simulado, o veredito é `sem_efeito_no_simulador` e a
   lição crítica fica parada. Melhor parada do que ativada sem prova; 4.0 diz quais tipos são exercitados.
4. **Custo de tempo do replay:** cada lição crítica muda as instruções e pede respostas novas de subagentes para todos os casos
   (grátis em API, caro em tempo). Usar `--max` só em rodada exploratória; o veredito que libera é da rodada completa.
5. **`rpc_ensinar_ao_bot` e `rpc_instruir_sobre_cliente` redefinidas:** conferir que 160 e 95 são as últimas versões antes de copiar.
6. **Dados pessoais:** análises listam reservas; ficam só para admin, sem telefone, no máximo 20 itens.
7. **Concorrência real** (duas conexões) segue sem teste local, como já diz `execucao-sql.md`.

## 7. Decisão que depende do dono

- **D1. Quem grava o veredito do replay em produção.** O replay roda na máquina (Claude + subagentes); o resultado precisa chegar a
  `bot_learnings.teste.replay`. Opções: (a) o agente chama `fn_licao_registrar_replay` pelo MCP do Supabase (é escrita de dado,
  além da autorização atual, que cobre migrações e deploy); (b) o dono cola o código do relatório na tela de lições e aprova ali.
  Recomendação: (a), uma autorização permanente só para essa função, que só grava no campo `teste.replay` e nunca ativa a lição.
