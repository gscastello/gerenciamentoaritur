# Porta de cruzamento: dossiê antes, conferência depois (Issue #841)

Projeto, sem código. Data: 24/12/2026. Números e ids em `auditoria-retroativa-cruzamento.md`.

**Ordem do dono, antiga:** antes de qualquer ação, cruzar todos os dados (mapeamento de lugares, histórico do cliente,
histórico do app, base de conhecimento). **Diretriz nova (24/12):** "cruzar as evidências é fundamental; o cérebro do
Arion precisa de uma mente para raciocinar e não agir cegamente".

O desenho tem **duas camadas**:

1. **Antes de decidir:** o servidor monta um **dossiê de evidências** do pedido. A IA raciocina com ele e devolve uma
   **justificativa por campo**.
2. **Depois:** uma **porta determinística** na gravação confere a justificativa contra as mesmas fontes, lidas de novo
   do banco. A IA interpreta; o código só confere (AGENTS §8).

## 0. Por que as correções anteriores não bastaram

Hoje cada motor tem o seu remendo, e cada remendo cobre um caso:

| Remendo | Onde | Furo |
|---|---|---|
| `CIDADE_A_CONFIRMAR` (#274) | `agenteFerramentas.ts:736` | Só no atendente. Só dispara se o lugar for conhecido **só** na outra cidade (a rua do caso de 24/12 está no mapa das duas, então passou). E a liberação é `cidade_confirmada=true`, um booleano que **a própria IA** preenche: ela confirma o próprio palpite. |
| Pistas da cidade da Volta (#852/#853) | `rascunhoPuro.ts` / `rascunhoReserva.ts` | Só no leitor do Agendado, e só "sem cidade e sem costume". |
| Costume vence a cidade deduzida (#830) | leitor | Só quando há costume. |
| Revisor, corretor, Assistente, app | — | **Nenhuma** conferência de cidade. O revisor trocou a cidade de a8636e92 contra 25 votos de lugar. |

Resultado em 90 dias: 26 reservas com a cidade trocada depois de gravadas, 17 delas vindas do leitor (§2 da
auditoria).

## 1. Mapa de todos os caminhos que gravam ou alteram reserva

Toda gravação termina numa RPC `security definer` ou num `update` direto. Todas passam pela tabela `reservations`, que
já tem 25 gatilhos; um deles, `fn_trava_da_autonomia` (BEFORE INSERT), já é uma trava de vaga do bot. A lista de
funções do banco que escrevem em `reservations`/`reservation_passengers` foi conferida em `pg_proc` em 24/12 (22
funções).

| Caminho (`extra_data.origem`) | Arquivo que decide | Gravação | Onde decide cidade/ponto · sentido · endereço · quantidade · data |
|---|---|---|---|
| Leitor do Agendado (`agendado_equipe`, criado pelo usuário "Bot WhatsApp") | `_shared/rascunhoReserva.ts` (`lerEGravar`), regras em `rascunhoPuro.ts`, `pedidoDoCliente.ts`, `marcaDaEquipe.ts` | `rpc_create_reservation` (:1444), `rpc_move_reservation` (:1849), `rpc_edit_reservation` (:1876) | A IA lê a conversa (Haiku/Sonnet). O código aplica as pistas da cidade da Volta, o costume, a data (`dataOperacao`), o sentido pela ordem das paradas (`ladoDaRota`) e a quantidade do pedido. |
| Atendente Arion (`agente`) | `_shared/agente.ts` (prompt e contexto), `agenteFerramentas.ts` (:1186, :1598), `conferenciaDoAtendente.ts`, `lugarConhecidoPura.ts`, `sentidoConferidoPura.ts`, `provaPorCampoPura.ts` | `whatsappService.ts` → `rpc_bot_criar_reserva` (:300) → `rpc_create_reservation`; `rpc_bot_alterar_reserva` (:501) → `rpc_edit_reservation`; `rpc_move_reservation` (:437); `rpc_bot_cancelar_reserva` (:408) | A IA escolhe na ferramenta `criar_reserva`. O código confere `CIDADE_A_CONFIRMAR`, o sentido pelo lugar (#426), a prova por campo e o preço do banco. |
| Revisor (sem origem própria; quem altera é o bot) | `_shared/revisor.ts`, regras em `revisaoPura.ts` | `rpc_move_reservation` (:298), `rpc_edit_reservation` (:320, :356), `rpc_cancel_reservation` (:570, :658, :1153) | A IA relê a conversa e propõe a mudança; `decidirCancelamentos` trava o cancelamento. Não há conferência de cidade. |
| Corretor | `functions/corretor/index.ts` → `fn_corretor_corrigir` (`database/218-…sql:275`) | `rpc_edit_reservation` | A correção da fila. **Não está no banco de produção** (`pg_proc` em 24/12); entra coberto quando a migração for aplicada. |
| Assistente / voz (`assistente`) | `_shared/assistente.ts` (:974, :1023) monta a proposta com `propostaPura.argsDeCriacao/argsDeMudanca`; `assistenteDecidir.ts` executa | `rpc_create_reservation`, `rpc_edit_reservation`, `rpc_move_reservation` | A IA da equipe (texto ou voz) propõe; uma pessoa aprova. |
| App, Agenda (`anotacao_agenda`, `agendamento_manual`) | `frontend/src/app/tabs/AgendaTab.jsx` (:418, :458, :506, :2219) | `services/reservationsService.js`: create :105, move :286, edit :318, qty :371, dropoff :396, extra :232 e **`update` direto em `reservations` (:355)** | A pessoa digita. A cidade sai do campo que ela escolheu. |
| Skill `agendar` (`claude_agendar`) | `.claude/skills/agendar/SKILL.md:135` | `rpc_create_reservation` por SQL | O Claude de terminal, a pedido do dono. |
| Outras RPCs que escrevem, mas não decidem cidade/sentido/data | — | `rpc_set_passengers_status`, `rpc_set_pickup_transport(_many)`, `rpc_reorder_*`, `rpc_registrar_presenca`, `rpc_baixa_por_comprovante`, `rpc_juntar_cadastros`, `rpc_confirm/restore/cancel_reservation`, `fn_sync_reservation_quantity` | Ficam fora do veredito. Não mexem nas colunas que a porta vigia (§3.3). |

**Consequência:** o único ponto por onde **nenhum** caminho passa ao largo é o gatilho em `reservations`. Uma regra
posta numa RPC seria contornada pelo `update` direto do app; uma regra posta em TypeScript, pela skill de SQL.

## 2. Camada 1: o dossiê de evidências (antes da decisão)

### 2.1 Quem monta e onde entra

- Monta: uma RPC só de leitura, `rpc_dossie_do_pedido(p_conversation_id, p_customer_id, p_sentido, p_texto_do_lugar,
  p_excluir_reserva)`, que devolve JSON. **É a mesma função de evidências que a porta usa** (§3.1): o dossiê e a
  conferência nunca divergem.
- Entra: na **parte variável** do contexto, depois do último ponto de cache. No atendente, é o bloco "o que o banco já
  sabe do cliente" (`agente.ts:203`, que já junta costume e ficha). No leitor, é o contexto por conversa de
  `lerComMemoria`. No Assistente, é o contexto da proposta. A parte fixa e a ordem das instruções não mudam (regra
  de cache, AGENTS §8). A única mudança fixa é uma vez só: o campo `justificativa` no esquema das ferramentas
  (`criar_reserva`, `FERRAMENTA_PEDIDOS`, a proposta do Assistente). Ela entra pela rodada de avaliação (§5).

### 2.2 Formato

Fatos com id, sem "resposta sugerida". O dossiê não diz "a cidade é X"; diz quantas vezes cada coisa aconteceu.

```json
{"dossie":"v1","campo_principal":"cidade_volta","itens":[
 {"id":"F1","fonte":"fala_cliente","msg":"<id>","trecho":"<até 120 car.>"},
 {"id":"F2","fonte":"fala_equipe","msg":"<id>","trecho":"..."},
 {"id":"K1","fonte":"cadastro_costume","volta":"pirapemas","desde":"2026-11"},
 {"id":"H1","fonte":"historico_cliente","volta":{"pirapemas":4,"cantanhede":0},"ida_destino":{"pirapemas":3}},
 {"id":"L1","fonte":"lugar","nome":"<rua>","tipo":"rua","reservas":{"pirapemas":23,"cantanhede":0},"mapa":["pirapemas","cantanhede"]},
 {"id":"B1","fonte":"licao","texto":"<lição aprovada pelo dono, até 200 car.>"}
],"cortado":0}
```

### 2.3 Ordem de prioridade das fontes e limite

O teto é de **1.500 tokens** (cerca de 6.000 caracteres). Passou do teto, corta-se de baixo para cima e `cortado`
conta o que saiu:

1. **Fala do cliente nesta conversa** que cita lugar ou cidade (até 5 trechos). É a única fonte que pode "dizer".
2. **Fala da equipe nesta conversa** (até 3).
3. **Endereço de costume do cadastro** (`customer_habitual_addresses`, manual).
4. **Histórico do cliente:** Voltas por cidade e Idas por destino (`dropoff_area`), só as **assentadas** (§2.4).
5. **Lugares citados:** votos por cidade, só reservas assentadas, e a presença no mapa (OSM/dono) separada dos votos.
   No máximo 5 lugares; a rua vem primeiro.
6. **Lições e base de conhecimento aplicáveis:** `equivalencias_de_lugar`, lugares ensinados (`rpc_ensinar_lugar`),
   `bot_knowledge` categoria lugar. Só as aprovadas pelo dono, no máximo 3.
7. **Histórico geral do app** (as cidades mais comuns daquele bairro/povoado), só quando 1 a 6 estão vazios.

### 2.4 Como impedir que a IA "confirme" o próprio palpite

- **Evidência assentada.** Só conta voto de reserva com status `embarcado`, ou criada/alterada por uma pessoa, ou de
  viagem já feita sem troca de cidade depois. Uma reserva do bot ainda não conferida **não vota**. Hoje
  `fn_aprender_lugares_da_reserva` aprende de toda reserva confirmada, inclusive as do bot: um erro gravado reforça o
  próximo erro.
- **Deixa-um-fora:** a reserva sendo alterada e as reservas da mesma conversa nunca entram como evidência.
- **A justificativa cita ids do dossiê.** A porta não lê a justificativa como fato: ela recalcula as evidências do
  banco (§3) e só usa a justificativa para conferir se a IA **viu** o que existe.
- **"Cliente disse" só com citação literal.** `msg` e `trecho` são conferidos na mensagem do cliente dessa conversa
  (`whatsapp_messages`, por `fn_normalizar_local`), e o trecho tem que conter a cidade ou um lugar exclusivo dela. O
  booleano `cidade_confirmada` deixa de liberar.
- **Contra omitido = justificativa incompleta.** Se o banco tem evidência contra e a IA não listou em `contra`, a porta
  barra, mesmo que o veredito fosse "concorda". Isso mede se a IA leu o dossiê.

### 2.5 Formato da justificativa (por campo decidido pela IA)

```json
{"campo":"cidade_volta","valor":"pirapemas","base":"cliente_disse|evidencia|costume|nao_sei",
 "citacao":{"msg":"<id>","trecho":"..."},"a_favor":["L1","H1"],"contra":[],
 "certeza":"alta|media|baixa","acao":"gravar|perguntar",
 "pergunta":{"texto":"Seu embarque é em Pirapemas ou em Cantanhede?","opcoes":["pirapemas","cantanhede"]}}
```

A regra de perguntar é a mesma para a IA e para a porta, escrita nas instruções como critério, não como lista de
frases:

- **Grava** quando o cliente disse (com citação), ou quando o cliente não disse e a evidência é unânime (veredito
  "concorda"). Nesse segundo caso, `base` registra a fonte.
- **Pergunta**, com as opções reais, quando o cliente não disse e há evidência contra, ou a evidência é ambígua, ou
  não há evidência.
- **Pergunta uma vez para confirmar**, mesmo com a citação, quando a fala diz uma cidade e a evidência discorda com
  força (`lx ≥ 10` e `lo = 0`). Em 3 dos 25 erros reais o nome da cidade aparecia no endereço e a cidade estava errada.

## 3. Camada 2: a porta (depois, na gravação)

### 3.1 Peças (todas no banco)

| Peça | Tipo | O que faz |
|---|---|---|
| `fn_evidencias_da_cidade(p_texto, p_customer_id, p_excluir uuid, p_antes timestamptz) → jsonb` | `stable` | Junta as fontes 3 a 6 da §2.3 com deixa-um-fora e só evidência assentada. Reusa `fn_lugares_no_texto`, `fn_endereco_de_costume`, `customer_habitual_addresses`, `equivalencias_de_lugar`. |
| `fn_veredito_da_cidade(p_evid jsonb, p_escolhida text, p_prova jsonb) → jsonb` | `immutable`, **pura** | Devolve `{veredito: concorda / discorda / ambiguo / sem_evidencia, cliente_disse, motivo, opcoes[], fontes[]}` pelos limiares da §1 da auditoria: lugar `concorda` se `lx=0 ∧ lo≥2` ou `lo≥3 ∧ lo≥3·lx`; `discorda` se `lx≥2 ∧ lx≥3·lo`; costume `concorda`/`discorda` por 3×. |
| `trg_1_porta_de_cruzamento` | BEFORE INSERT OR UPDATE OF `route_point_id, trip_id, pickup_detail, street, reference_point, extra_data` | Roda depois de `trg_0_limpa_reserva` (ordem alfabética) e antes dos gatilhos que aprendem lugar. Vale para passagem confirmada/pendente cuja viagem é Volta em Pirapemas/Cantanhede (v1). |
| `portaDeCruzamentoPura.ts` | módulo puro Deno | Espelho de `fn_veredito_da_cidade`, para o motor **perguntar antes** de tentar gravar. Fixtures compartilhadas em `database/tests/porta-casos.json`; o teste SQL e o Deno rodam as mesmas. |

### 3.2 Comportamento por quem grava

- **Bot** (`created_by`/`updated_by` = usuário "Bot WhatsApp", ou `origem` em `agente`/`agendado_equipe`; também o
  revisor e o corretor):
  - veredito `concorda`, ou o cliente disse com citação válida e sem discordância forte: **grava**, e carimba
    `extra_data.cruzamento = {v:1, veredito, base, fontes}`;
  - qualquer outro caso: `raise exception 'PORTA_CRUZAMENTO'` com `errcode P0001` e `detail` em JSON
    (`campo, escolhida, opcoes, motivo`). **Não grava, então não há confirmação.** Quem chamou converte o erro:
    - o atendente pergunta ao cliente com as opções;
    - o leitor deixa o rascunho aberto e manda a "pergunta de dúvida" (já autorizada; AGENTS §8); sem como
      perguntar, abre pendência;
    - o revisor e o corretor não mudam nada e abrem pendência.
- **Pessoa** (app, Assistente aprovado, skill `agendar`): "o que uma pessoa mudou à mão vence" continua valendo, com
  um toque a mais. `discorda`/`ambiguo` também barram, **a não ser** que venha `extra_data.cruzamento_aceito = true`.
  A tela mostra o aviso com as evidências ("essa rua tem 23 reservas em Pirapemas e 0 em Cantanhede") e o botão
  "Gravar mesmo assim". `sem_evidencia` não pede nada à equipe. A troca errada de 90179a8f teria parado nesse aviso.
- **Modo:** uma linha de configuração `porta_cruzamento` em `sombra` / `ativa` (o mesmo padrão das travas que já
  existem). Em `sombra`, só carimba o veredito e emite o evento, sem barrar. Começa em sombra por 3 dias e mede o
  atrito real.
- **Observabilidade (AGENTS §4):** no bot, uma linha JSON `bot_porta_cruzamento` (`veredito, campo, origem, acao`); no
  app, o evento `EVENTS.PORTA_CRUZAMENTO` em `observability/events.js`.

### 3.3 Campos, em fases (o mesmo gatilho, uma lista de `campos`)

| Versão | Campo | Evidência | Peça pura que já existe |
|---|---|---|---|
| v1 | cidade da Volta (`route_point` pirapemas/cantanhede) | §2.3 | `fn_lugares_no_texto`, `fn_endereco_de_costume` |
| v2 | ponto da Ida (busca, retorno, rodoviária, Carone, outro) pelo bairro | `equivalencias_de_lugar`, `bairro_aliases`, `sao_luis_lugares` | `lugarConhecidoPura.ts` |
| v3 | sentido pela ordem das paradas (embarque e desembarque do lado certo) | `ladoDaRota` / `sentidoConferidoPura.ts` | 21 trocas de sentido no leitor em 90 dias |
| v4 | data ("hoje" nunca vira amanhã calado; dia da semana × data) | `provaPorCampoPura` (`CAMPO_DIA`), `dataOperacao` | 20 das 28 trocas de data do revisor foram de 1 dia |

A quantidade fica fora do gatilho: ela é derivada dos passageiros. Ela é conferida pela prova por campo no motor e
medida no corpus.

### 3.4 Teste de contrato: "todo caminho de gravação passa pela porta"

Três testes. Cada um falha se surgir um caminho novo que grava sem a porta:

1. **SQL** (`database/tests/53-porta-de-cruzamento.sql`):
   - o gatilho existe, está `enabled`, é BEFORE e cobre as colunas da §3.1;
   - a lista de funções de `pg_proc` que escrevem em `reservations`/`reservation_passengers` (a mesma busca desta
     auditoria) é **igual** a uma lista fixa no teste. Função nova que escreve obriga a atualizar a lista, e isso
     aparece na revisão;
   - nenhuma função usa `session_replication_role`, `disable trigger` ou um `set_config` que desligue a porta;
   - as fixtures de `porta-casos.json` produzem o veredito esperado. Inclui um caso que reproduz 4ae9f03a: a rua com
     23 votos em Pirapemas e 0 em Cantanhede, sem cidade dita, Cantanhede escolhida, tem que dar `PORTA_CRUZAMENTO`.
2. **Deno** (`supabase/functions/_shared/portaContrato.test.ts`): varre `supabase/functions`, `frontend/src`,
   `scripts` e `.claude/skills` atrás de `.rpc("<RPC que grava>")` e `.from("reservations").insert|update|upsert`.
   Cada achado tem que estar em `_shared/portaCaminhos.json` com o tratamento de `PORTA_CRUZAMENTO` (pergunta,
   pendência ou aviso). Chamada nova sem entrada falha.
3. **Vitest** (`frontend/src/services/__tests__/portaNoApp.test.js`): `reservationsService` traduz `PORTA_CRUZAMENTO`
   em aviso com o botão "Gravar mesmo assim", e não engole o erro.

## 4. Custo (o dono quer saber antes de publicar)

Os preços são os de `_shared/custoPuro.ts`, em US$ por milhão de tokens: Sonnet 5.5 2 entrada / 10 saída; Haiku 5.5
0,1 / 0,5. Os volumes são os de `ia_custos` dos últimos 30 dias.

O dossiê **não cria chamada nova**: ele vai na chamada que já existe, como entrada sem cache (até 1.500 tokens). A
justificativa acrescenta cerca de 150 tokens de saída por campo. A montagem do dossiê é SQL, sem custo de IA.

| Motor | Chamadas/30 dias | Acréscimo por chamada | US$/mês |
|---|---|---|---|
| Leitor do Agendado (Sonnet) | 553 | 1.500 entrada + 150 saída = US$ 0,0045 | 2,49 |
| Leitor do Agendado (Haiku) | 3.352 | US$ 0,000225 | 0,75 |
| Atendente (Sonnet + Haiku, em teste) | 415 | — | 0,20 |
| **Total no volume de hoje** | | | **≈ US$ 3,50/mês** (os gastos registrados nos 30 dias somam cerca de US$ 21) |
| Atendente autônomo para todos (estimativa: cerca de 5.000 chamadas Sonnet/mês) | | US$ 0,0045 | **+≈ US$ 22/mês** |

Teto, assumindo o dossiê cheio em toda chamada. Na prática ele só vai cheio quando o pedido tem lugar da Volta, e a
pergunta a mais custa uma troca de mensagem (cerca de US$ 0,003 no Haiku).

## 5. Como validar sem API paga (avaliação com Claude)

O método é o de `scripts/simulador/README.md` e `docs/arion-evolucao/avaliacao-com-claude.md`: espelho local do
banco; o modelo é desviado (`SIM_MODELO=arquivo`); subagentes Claude respondem os `.pedido.txt`; `avaliar.ts`
compara a versão nova com a que está no ar.

1. **Corpus** (§6 da auditoria): os 17 casos verificados de cidade, os 8 trocados pelo bot, as 20 "discorda" não trocadas
   (depois que o dono conferir), 100 "concorda" de controle e os casos de sentido e data do `audit_logs`. Entram em
   `bot_casos` com `origem='auditoria_cruzamento'` e a conversa ligada. No repositório, só os ids.
2. **Porta sozinha, sem IA:** replay determinístico dos 1.341 casos de Volta pelo `fn_veredito_da_cidade` no espelho.
   Metas: 25 de 25 erros barrados e atrito do leitor abaixo de 20%. É o número desta auditoria, refeito com a
   evidência "no momento da criação" (`p_antes = created_at`).
3. **Dossiê + justificativa, com Claude:** `atualizar-espelho.ts` (com `rpc_dossie_do_pedido` no espelho), depois
   `avaliar.ts --base origin/main` sobre o corpus. Medir:
   - erros de cidade (0 nos verificados);
   - taxa de pergunta, dividida entre "certa" (sem evidência ou ambíguo de verdade) e "à toa";
   - justificativas incompletas (contra omitido);
   - `feitos = ativos` nos casos antigos;
   - os tokens do dossiê (caracteres/4), para confirmar a §4.

   Diferença entre as versões: repetir o caso 5 vezes na nova e 5 na antiga antes de chamar de variação (AGENTS §8).
4. **Publicação:** a porta entra primeiro em `sombra` (sem mudar as instruções). As instruções do atendente e do
   leitor (dossiê + justificativa) **só entram depois da rodada de avaliação completa aprovada**. Depois de 3 dias de
   sombra com o atrito medido, `ativa`.

## 6. Plano em passos

| # | Passo | Arquivos | Agente |
|---|---|---|---|
| 1 | Confirmar a lista de escritores, o caminho de execução do Assistente (`assistenteDecidir.ts`) e os pontos de entrada do contexto variável nos três motores | os da §1 | scout |
| 2 | Evidência assentada + `fn_evidencias_da_cidade` + `fn_veredito_da_cidade` (puras/estáveis) e as fixtures | `database/237-porta-de-cruzamento.sql`, `database/tests/porta-casos.json`, `database/tests/53-porta-de-cruzamento.sql` | builder |
| 3 | Gatilho `trg_1_porta_de_cruzamento` em modo `sombra` + configuração + carimbo `extra_data.cruzamento` | o mesmo `.sql` | builder; revisão do architect (risco: trava toda gravação) |
| 4 | Espelho puro + teste de paridade com as fixtures | `_shared/portaDeCruzamentoPura.ts` (+ `.test.ts`), lista de módulos puros no AGENTS §2 | builder |
| 5 | Teste de contrato dos caminhos | `_shared/portaCaminhos.json`, `_shared/portaContrato.test.ts` | builder |
| 6 | Tratar `PORTA_CRUZAMENTO` em cada motor: pergunta / pendência / aviso | `agenteFerramentas.ts` (troca o booleano `cidade_confirmada` pela citação), `rascunhoReserva.ts`, `revisor.ts`, `corretor/index.ts`, `assistente.ts`, `reservationsService.js` + `AgendaTab.jsx` (aviso, motion §5), `.claude/skills/agendar/SKILL.md` | builder (um por motor, em paralelo) |
| 7 | Corpus `auditoria_cruzamento` em `bot_casos` (só no banco) | migração de dados ou RPC de casos | builder; o dono confere os não verificados |
| 8 | Replay determinístico (passo 2 da §5) | `scripts/simulador/` | scout roda e reporta |
| 9 | `rpc_dossie_do_pedido` + injeção na parte variável + campo `justificativa` nos esquemas | `agente.ts:203`, `lerComMemoria` em `rascunhoReserva.ts`, `assistente.ts` | builder; **não publicar** |
| 10 | Rodada de avaliação com Claude (§5.3) e relatório ao dono com custo medido | `scripts/simulador/avaliar.ts` | scout + subagentes; architect revisa o resultado |
| 11 | Publicar: porta `ativa` depois de 3 dias de sombra; instruções só com a rodada aprovada | — | dono autoriza |
| 12 | v2 a v4 (ponto da Ida, sentido, data) no mesmo gatilho | §3.3 | builder, uma fase por PR |

## 7. Decisões de desenho (resumo)

- **A porta fica no gatilho de `reservations`.** É o único lugar que nenhum caminho contorna, inclusive o `update`
  direto do app e o SQL da skill.
- **O veredito é uma função pura (SQL `immutable`) com espelho em TS e fixtures compartilhadas.** O motor pergunta
  antes; o banco garante depois.
- **O dossiê e a porta usam a mesma função de evidências.** Os limiares foram calibrados nos 25 erros reais: com eles,
  os 25 ficam certos.
- **Só vota evidência assentada, com deixa-um-fora.** Assim o bot não aprende com o próprio erro.
- **"Cliente disse" só com citação literal conferida.** O booleano da IA não libera mais nada.
- **A pessoa vence com um toque.** O bot nunca grava contra a evidência; pergunta ou abre pendência.
- **Entra em sombra.** Atrito máximo previsto de 19,5% de perguntas no leitor, para medir antes de ativar.
  Instruções novas só depois da rodada aprovada. Custo previsto: cerca de US$ 3,50/mês hoje e cerca de US$ 22/mês com
  o atendente autônomo para todos.
