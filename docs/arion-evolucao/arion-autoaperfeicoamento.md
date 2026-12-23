# Arion que se aperfeiçoa sozinho — viabilidade e projeto (Issue #841)

Projeto, não implementação. Medido no banco de produção em 23/12/2026 só com `select` (contagens, sem dado de cliente).
Regras que valem do começo ao fim: AGENTS.md §8, `docs/regras/bot.md`, `docs/regras/arion.md`, `avaliacao-com-claude.md`
(nenhuma API paga em teste, avaliação ou validação) e as travas do prompt mestre (propostas persistidas 193/196, risco e portão
204, replay 205, memória 206/207, análises 209/210, fila 191, reenvio 199).

**Resposta curta: é viável, e mais da metade do loop já existe.** O que falta não é inteligência nova: é (1) juntar os sinais
de erro que já são gravados em lugares diferentes numa fila só, (2) um executor sem API paga que classifica essa fila toda
noite (rotina do Claude Code disparada pelo pg_cron, padrão que o auditor da 173 já usa) e (3) um portão de autonomia por
risco com desfazer automático. Preço, vaga, horário, mensagem nova ao cliente e o texto fixo do atendente continuam fora do
automático, para sempre.

---

## 1. O que já existe (medido em 23/12)

| Peça | Onde | Estado medido | Papel no loop |
|---|---|---|---|
| Banco de casos reais | `bot_casos` (111, 123, 134, 142, 148, 151); cron `casos-do-bot-gerar` 06:00 | 1.591 casos, **92 verificados** | regressão: cada "Agendado ☑️" vira caso; correção registrada vira caso verificado (`rpc_caso_da_correcao`) |
| Avaliação automática | `avaliar-bot` rodada `auto`, cron `casos-do-bot-avaliar` (*/10 6–9h), `casos-do-bot-avisar` 10:30 | 447 avaliações; última 23/12 06:50; 73 em 30 dias com custo gravado US$ 0 | detecta erro do leitor nos casos novos e abre UMA pendência |
| Base de erros conhecidos | `bot_correcoes` (161: `modulo`, `causa`, `teste`, `resultado`, `caso_id`, `licao_id`, `origem_chave` única) | **52 abertas** (42 `leitura_agendado`, 3 `transcricao`, 3 `app`, 2 `outro`, 1 `revisor`, 1 `resposta_ao_cliente`); última em 21/12 | é a fila de erros. Já tem as colunas que o loop precisa e ninguém preenche `causa` |
| Erros das operações | `fn_erros_das_operacoes()` cron 06:30 (161) | ativo | coletor SQL modelo: operação que falhou ou divergiu vira linha em `bot_correcoes`, sem dado pessoal, uma vez só |
| Autoaperfeiçoamento P3 | `autoaperfeicoamentoPura.ts` / `Run.ts`, `sentinela-pedidos {"autoaperfeicoar":1}`, cron `arion-autoaperfeicoamento` 04:50 (192) | ativo, **0 lições `origem='arion'` geradas** | transforma correção recorrente em lição `proposta`. Agrupa por texto idêntico de `o_certo` (`normalizarTitulo`), e texto livre quase nunca se repete igual. **Por isso nunca disparou.** |
| Lições | `bot_learnings` (64, 80, 160, 176, 204, 205) | 53 ativas, **104 propostas esperando**, 58 recusadas, 845 arquivadas (todas `aprendizado_ia`) | estados, histórico, reversão (`rpc_licao_reverter`), risco (`conhecimentoPuro.ts` = `fn_conhecimento_risco`), portão crítico, replay preso ao md5 do texto |
| Aprendizado com IA | `aprendizadoRun.ts`, `bot-aprender` (usa `ANTHROPIC_API_KEY`) | gerou as 1.060 lições acima | **caminho pago**; não deve crescer, o executor da §5 o substitui |
| Regressão offline | `regressaoDaLicaoPura.ts` | sem rede | confere a lição contra as fontes oficiais (dado pessoal, R$, hora, duplicata) |
| Replay grátis | `scripts/simulador/avaliar.ts --licao`, `replayPuro.ts`, `fn_licao_registrar_replay` (205) | funciona; o dono cola o relatório | valida lição contra os casos com subagentes Claude |
| Rodada completa grátis | `avaliacao-com-claude.md` (lotes, juiz, gate G1–G7) | projeto; P0–P10 em andamento | portão para mudança de instrução e de código do leitor |
| Revisor | `revisor-reservas` (97) | ativo, API paga de produção | corrige reserva com prova literal (`decidirCancelamentos`) e avisa o cliente |
| Sentinela | `sentinela-pedidos` (`sentinelaPura.ts`) | ativo | pedido sem reserva |
| Auditor na nuvem | 173: `fn_auditor_fila`/`fn_auditor_registrar` com token, `fn_auditor_disparar` (pg_cron → `api.anthropic.com/v1/claude_code/routines/<id>/fire`), cron */15 | ativo, 336 conferidas; **52 tarefas `auditor` em `aguardando_humano`** | **precedente do executor sem API paga**: rotina do Claude Code (plano), disparada pelo banco, lê e grava só por RPC com token |
| Conferência em sombra | `conferenciaSombraRun.ts` | só loga `bot_conferencia_reprovaria` | sinal de erro que **não é gravado** em tabela (só log) |
| Mudança depois da marca | `mudancaDepoisDaMarca.ts` (134) | ativo no revisor | separa "cliente mudou de ideia" de "bot leu errado" |
| Acerto | `rpc_bot_acerto` (93, 212) | ativo | correção humana depois do bot (audit_logs) |
| Qualidade e métricas | `rpc_arion_qualidade` (171), `rpc_arion_painel` (166), `rpc_arion_analise` (209), `rpc_arion_metricas` (210), `analisePura.sugestoesDaAnalise` | só leitura, só admin | medem; sugestões só preparam frase para proposta |
| Tarefas da máquina | `bot_tarefas` (162), `fn_vigiar_tarefas` */5 (163) | 52 auditor + 2 mensagem parada + 3 revisor falhou + **93 `rotina_sem_rodar` aguardando humano** (92 sem job identificado, quase certo `http_timeout` hora a hora) | livro-razão; hoje vira ruído que ninguém fecha |
| Auto-cura | fila (191, cron a cada minuto), reenvio (199) | ativo | já fecham o loop sozinhos para a entrega |
| Lugares | OSM (190), lugares aprendidos (188), apelidos (75), equivalências (149, `equivalenciasDeLugar.ts`), `bairros sem mapeamento` (172) | ativo | vocabulário local; 172 mede o que falta |
| Ficha do cliente | 150, 183 (`rpc_ficha_do_cliente`) | ativo | preferência de cliente recorrente (costume), já alimentada pelas reservas |
| Tarefas agendadas locais | `~/.claude/scheduled-tasks` | 5 tarefas, **todas desligadas**; `religar-tarefas-arion` existe porque o **limite semanal do plano acabou** | executor possível, mas depende do PC ligado e disputa o limite do plano |

### 1.1 Mapa: onde o loop fecha e onde está aberto

```
atendimento ──► sinal de erro ──► fila única ──► causa raiz ──► correção ──► validação ──► aplicação ──► monitor/desfazer
   [OK]          [PARCIAL]          [ABERTO]       [ABERTO]       [PARCIAL]     [PARCIAL]      [MANUAL]       [ABERTO]
```

| Etapa | Fecha hoje | Aberto |
|---|---|---|
| Capturar | conversas, operações (`bot_operacoes`), audit_logs, revisões, auditoria | — |
| Sinal de erro | correção da equipe no Assistente, operação divergente, caso avaliado errado, achado do auditor | conferência em sombra só no log; cancelamento em 24 h, transferência e "cliente corrigiu" só contados (171/210), nunca viram item; mudança depois da marca não vira correção |
| Fila única | `bot_correcoes` serve (161) | cada sinal mora numa tabela; 52 correções + 52 achados + 93 tarefas sem dono |
| Causa raiz | colunas existem | ninguém preenche `causa`/`modulo` |
| Propor correção | lição recorrente (P3) | agrupamento por texto idêntico não acha recorrência; não propõe lugar, equivalência nem caso |
| Validar | regressão offline, replay grátis, rodada grátis (projeto) | ninguém dispara o replay; o relatório depende do dono colar |
| Aplicar | portão do banco (176/204/205) | 104 propostas paradas: o único caminho é o dono tocar uma por uma |
| Monitorar | histórico e reversão das lições (160) | nenhuma medida por lição; ninguém desfaz sozinho |

**Conclusão do mapa:** as pontas existem e são seguras. O loop está aberto no meio (fila, classificação, decisão por risco) e no
fim (monitorar e desfazer). Por isso a melhoria hoje depende de uma pessoa ler 52 + 52 + 104 itens.

---

## 2. O loop central

### 2.1 Capturar e detectar (SQL puro, pg_cron, US$ 0)

Um coletor por sinal, todos no padrão de `fn_erros_das_operacoes` (161): escreve em `bot_correcoes` com `origem='arion'` e
`origem_chave = '<fonte>:<id>'` (índice único parcial já existe, então rodar duas vezes não duplica), texto **sem dado pessoal**
(só ids, nomes de campo, códigos). Nada de tabela nova para a fila.

| Sinal | Fonte (já gravada) | `origem_chave` | Força |
|---|---|---|---|
| Equipe corrigiu o que o bot gravou | `audit_logs` via a lógica de `rpc_bot_acerto` (93), só `correcao`, nunca `complemento` | `acerto:<audit_id>` | forte |
| Reserva mudou depois do "Agendado ☑️" e o motivo foi leitura | `mudancaDepoisDaMarca` (134) | `marca:<reservation_id>:<versao>` | forte |
| Caso avaliado `errado`/`faltou` | `bot_avaliacoes` rodada `auto` (já vira pendência em 123) | `caso:<caso_id>:auto` | forte |
| Achado do auditor | `auditoria_reservas` resultado `erro` | `auditor:<reservation_id>` | médio (sombra) |
| Conferência reprovaria | hoje só log; passa a gravar direto aqui (1 insert no `conferenciaSombraRun.ts`) | `conferencia:<wa_message_id>` | médio |
| Reserva do bot cancelada em até 24 h | `bot_operacoes` + reservas (mesma conta da 171) | `cancel24:<reservation_id>` | fraco (cliente desiste muito) |
| Transferência para humano | `audit_logs` (166/210) | `transfer:<conversation_id>:<dia>` | fraco |
| Cliente repete ou corrige depois da confirmação | **não existe sinal**; só a IA percebe ("não, é sexta") | gerado pelo classificador (§2.2) | forte quando achado |
| Pendência aberta pelo bot | `support_tickets` do bot | `pendencia:<ticket_id>` | fraco: mede autonomia, não erro |
| Operação falhou/divergiu | já coberto (161) | já existe | forte |

Sinal fraco **não** vira proposta sozinho: entra só como contagem na deriva (§3.3). Isso segue a memória "Erros próprios do bot":
pendência por dado que falta é efeito do modo sombra, não erro de leitura.

### 2.2 Classificar a causa raiz (executor Claude, §5)

Toda noite o classificador pega as correções abertas sem `causa` (fila por RPC com token, igual `fn_auditor_fila`), lê a conversa
**mascarada** (o mesmo `fn_arion_limpar`/pseudônimo do simulador) e grava por `fn_arion_registrar_classificacao(p_token, ...)`:

| `causa` | Exemplo | Destino da correção |
|---|---|---|
| `leitura` | entendeu "sexta" como "sábado" | caso de regressão + (se repetir 2+ vezes por semelhança) lição |
| `regra` | código conferiu errado | **bug de código** → issue + PR (§3.10) |
| `conhecimento_ausente` | não sabia que um condomínio fica num bairro | lição de risco baixo ou memória |
| `lugar_desconhecido` | grafia/referência nova | apelido, lugar aprendido ou equivalência (§3.2) |
| `ferramenta` | RPC falhou, timeout | tarefa de auto-cura ou bug |
| `dado` | cadastro/tabela errados | pendência da equipe (nunca corrige preço) |
| `transcricao` | áudio mal transcrito | vocabulário do transcritor (lista de bairros, 807) |
| `nao_e_erro` | cliente mudou de ideia | fecha como `descartada` com o motivo |

Regras: a IA **escolhe** a causa; o código **confere** (causa fora da lista é recusada; `nao_e_erro` exige citar a mensagem do
cliente que prova a mudança, igual `mudancaDepoisDaMarca`). Recorrência passa a ser **por semelhança decidida pelo
classificador** (grupo = `grupo_id` gravado na correção), não por texto idêntico: isso conserta o P3 que nunca disparou, sem
mexer em `decidirDaProposta`.

### 2.3 Propor

| Proposta | Grava em | Já existe? |
|---|---|---|
| Caso de regressão | `rpc_caso_da_correcao` (142/148/151) | sim |
| Lição | `bot_learnings` `proposta`, `origem='arion'` (192) | sim |
| Lugar, apelido, grafia | tabelas da 75/88/188 e `lugares com erro de escrita` (78) | tabelas sim; escrita pela rotina não |
| Equivalência de lugar | `equivalencias_de_lugar` (149) | tabela sim |
| Ajuste de instrução | arquivo de PR (nunca no banco) | via PR |
| Bug de código | issue + branch + PR | via `gh` |

### 2.4 Validar

1. **Regressão offline** (`regressaoDaLicaoPura`): sempre, US$ 0, já roda no P3.
2. **Replay grátis** (`avaliar.ts --licao`, subagentes Haiku): toda lição e equivalência antes de sair de `proposta`.
3. **Casos adversariais** (gerador do §4.3 de `avaliacao-com-claude.md`): para equivalência e lição de lugar, 5 variantes com
   grafia errada, cidade da Volta omitida, "hoje"/"amanhã", nome de rua repetido em Pirapemas/Cantanhede.
4. **Rodada completa** (gate G1–G7): só para instrução e código do leitor (AGENTS §8, "feitos = ativos").

Quem registra o replay: hoje o dono cola (decisão de 23/12). Para N1 (§2.5) é preciso que a rotina registre sozinha. Isso é uma
**decisão do dono** (§8, D2). Sem ela, o N1 fica preso ao toque do dono, e o loop continua útil, só mais lento.

### 2.5 Aplicar por nível de autonomia

| Nível | O que | Condição para aplicar | Quem desfaz |
|---|---|---|---|
| **N0 automático, sem portão** | sinais, classificação, agrupamento, casos `verificado=false`, relatórios, fechar tarefa de ruído duplicada (`http_timeout` já resolvido), grafia/lugar que só ajuda a **entender** (OSM, lugares aprendidos: "não decide bairro, cidade nem preço", 190) | idempotente, sem dado pessoal | a própria rotina ou o dono |
| **N1 automático com portão** | lição de risco `baixo` de tipo **não** `situacao`/`operacao` (176 já segura essas); apelido de bairro sem ambiguidade; equivalência **não ambígua** apontando para ponto existente, com 2+ correções humanas concordando | regressão ok + replay `aprovado` (mesmo md5) + adversariais sem erro novo + chave da categoria ligada (§3.8) + canário (§2.6) | desfazer automático por medida |
| **N2 dono aprova (1 toque)** | lição `situacao`/`operacao`, lição crítica, ajuste de instrução, PR de código do leitor, caso `verificado=true` gerado pela IA, mudança de equivalência existente | tudo do N1 + rodada completa quando for instrução/código | dono ou rollback |
| **N3 nunca automático** | preço, valor, vaga, capacidade, horário; cancelar/alterar reserva por inferência; mensagem nova ao cliente; ligar o modo `ia`; nome do perfil do WhatsApp; mexer nas travas, na lista de risco, nos limites do gate ou no próprio portão; secrets; dado de cliente no GitHub | — | — |

Tudo o que é N2 chega ao dono como **proposta persistida** (193/196): uma frase, risco, evidência (contagem e id8 dos casos) e o
resultado do replay. Ele confirma no Arion ou no Sistema; o banco executa uma vez só.

### 2.6 Monitorar, canário e desfazer

- **Rastro de uso:** o atendente passa a logar `bot_licoes_usadas` (ids das lições e equivalências que entraram no pedido) por
  turno. Sem isso não dá para medir uma lição (hoje não há como saber em quais conversas ela pesou).
- **Canário:** lição N1 vale primeiro em **sombra** por 72 h: entra no pedido do modo sombra/simulação e não no atendimento real.
  Depois, ativa. Equivalência N1 ativa direto, porque o atendente sempre confirma o lugar com o cliente antes de reservar.
- **Desfazer automático** (pg_cron, SQL): se nas conversas que usaram a lição/equivalência a taxa de sinal forte nos 7 dias
  seguintes passar da base + 2 desvios, ou houver **1 erro grave** (reserva no dia, sentido ou ponto errado) ligado a ela, o
  banco a põe em `desatualizada` pelo caminho de `rpc_licao_reverter` (histórico em `bot_transicoes`), desliga a chave da categoria
  e avisa o dono (`app_notifications`).
- **Amnésia controlada:** lição N1 sem uso em 60 dias ou contradita por lição mais nova vira `desatualizada` (não apaga).

---

## 3. Além do loop de erros

| # | Ideia | Como, com o que já existe | Nível | Valor |
|---|---|---|---|---|
| 3.1 | Caso de regressão de todo erro real | `rpc_caso_da_correcao` chamado pelo classificador; caso nasce `verificado=false`; vira `true` quando a correção foi humana (a reserva corrigida é a prova) | N0/N2 | o banco de casos para de ser circular (142) e cresce com o que de fato erra |
| 3.2 | Lugares novos e vocabulário local | 172 lista bairro sem mapeamento → classificador procura no OSM (190) e nos lugares aprendidos (188) → apelido N1 ou pergunta ao dono | N0/N1 | menos "não conheço esse lugar" |
| 3.3 | Deriva e anomalia | SQL diário: pendências/dia, taxa de correção (`rpc_bot_acerto`), transferências, custo/reserva (171) contra média móvel de 14 dias; z ≥ 3 vira tarefa `deriva` e linha no relatório | N0 | pega regressão de deploy em 1 dia, não em 1 semana |
| 3.4 | Simulação noturna de clientes sintéticos | `clienteSimulado.ts`/`gerador.ts` + subagentes Haiku contra o código da `main`, 50 conversas por noite, famílias rotativas (cidade da Volta, "hoje", vários endereços, encomenda) | N0 | acha erro antes do cliente |
| 3.5 | Preferência do cliente recorrente | já existe (ficha 150/183, costume). O loop só mede: costume que a equipe corrigiu 2 vezes vira item arquivado | N0 | evita repetir costume errado |
| 3.6 | Demanda e lembrete proativo | `domain/` já tem previsão; lembrete na véspera já autorizado (14/11). Nada novo para o cliente sem o dono | N3 para mensagem nova | — |
| 3.7 | Auto-cura da operação | fila (191) e reenvio (199) já fecham; falta: `fn_vigiar_tarefas` agrupar `http_timeout` por dia e fechar sozinho o que voltou a rodar; divergência de vagas só vira tarefa | N0 | 93 tarefas de ruído viram 1 linha |
| 3.8 | Orçamento de erro e freio | `settings.arion_autonomia` = `{lugares, equivalencias, licoes_baixo, simulacao}` (bool cada). Orçamento: 1 erro grave por 1.000 reservas (meta 99,9%) em janela de 14 dias; estourou → todas as chaves N1 desligam sozinhas | N0 | a autonomia nunca piora a meta |
| 3.9 | A/B de instrução em sombra | duas versões no simulador (rodada completa), nunca em produção com cliente; vence quem passa o gate | N2 | instrução muda com número |
| 3.10 | PR automático por agente | classificador abre issue (`bug`, sem dado de cliente, só id8 e causa) → `builder` faz branch `fix/N-slug` + teste de regressão → CI é o portão → PR do leitor espera a rodada; o resto pode auto-merge (autorização de 09/11) | N2 | bug de código vira PR sem a sessão do dono |
| 3.11 | Conhecimento Arion ⇄ Assistente | um só vocabulário de risco (204) e uma só base de erros, com `motor` separado (193). O Assistente **sugere** lição ao atendente por proposta; nunca escreve no caderno dele direto | N2 | sem misturar motores |
| 3.12 | Painel e relatório ao dono | `rpc_arion_saude(p_dias)` só leitura junta 171 + 210 + backlog + autonomia; relatório diário curto em português no app (notificação), semanal com tendência | N0 | o dono vê o loop sem abrir nada |
| 3.13 | Revisão pós-mudança | 3 dias antes × 3 depois de cada deploy (`rpc_arion_qualidade`), já previsto como canário de graça no `avaliacao-com-claude.md` §11 | N0 | todo deploy tem nota |

---

## 4. Executor sem API paga

Três camadas, cada uma faz só o que pode fazer de graça:

| Camada | Faz | Custo | Já provado |
|---|---|---|---|
| **pg_cron + SQL** | coletores (§2.1), deriva (§3.3), desfazer automático (§2.6), relatório em números (§3.12), fila de trabalho para a rotina | US$ 0 | 30+ crons no ar |
| **Rotina do Claude Code na nuvem, disparada pelo banco** | classificar, agrupar, propor, gerar casos e adversariais | limite do plano, US$ 0 de API | auditor (173): `fn_*_disparar` chama `/v1/claude_code/routines/<id>/fire`; a rotina lê `fn_*_fila(p_token)` e grava `fn_*_registrar(p_token, ...)`. Sem conectores e sem chave do banco |
| **Sessão local do Claude Code (tarefa agendada ou o dono)** | replay e rodada completa (precisam do espelho em `~/.simulador` e de subagentes em paralelo), PRs | limite do plano | `avaliar.ts`, `lotes.ts`, `replay-de-licao.md` |

Por que a rotina na nuvem e não a tarefa agendada local: a local só roda com o PC ligado, e as 5 que existem estão desligadas.
A da nuvem é disparada pelo banco **só quando há fila** (`fn_auditor_disparar` já faz isso), então noite sem sinal não gasta nada.

**Orçamento do plano** (o limite semanal já acabou uma vez, por isso existe `religar-tarefas-arion`):

| Tarefa | Modelo | Volume estimado | Frequência |
|---|---|---|---|
| Classificar correções | Sonnet | 5–15 por noite, ~3k tokens de entrada cada | diária, só com fila |
| Replay de lição/equivalência | Haiku (lotes do §9 de `avaliacao-com-claude.md`) | só os casos onde o assunto chega ao pedido: dezenas de pedidos | por proposta N1 |
| Simulação sintética | Haiku | 50 conversas × ~3,5 pedidos ≈ 5 lotes | 3 noites por semana |
| Rodada completa | Haiku + Sonnet | ~128 lotes | só quando a instrução ou o leitor mudam |
| Revisão semanal do loop | Opus | 1 sessão | semanal |

Teto: `settings.arion_orcamento_plano` (lotes por semana, sugestão inicial 60). A rotina conta o que gastou em `bot_tarefas`
(tipo `aperfeicoamento`, `dados.lotes`); passou do teto, para e escreve no relatório "parado por orçamento". A rodada completa nunca
disputa com o atendimento: ela não toca produção (espelho local), e o espelho só é atualizado à noite (lição de 24/11).

---

## 5. O que não é viável ou é perigoso

| Ideia | Por quê não |
|---|---|
| Arion reescreve a própria instrução fixa e publica | AGENTS §8: uma frase muda tudo; exige rodada completa sem erro novo; e o cache das instruções quebra. Só por PR com gate e merge depois da rodada |
| Aprender com o nome do perfil do WhatsApp | proibido (§8); o pseudônimo do simulador e o `fn_arion_limpar` existem por isso |
| Ensinar preço, vaga, horário ou valor | vêm do banco na hora (`calcular_valor`, `rpc_create_reservation`); `validarLicao` e a 204 barram R$ e dígitos. Lição não concede permissão |
| Corrigir reserva real a partir do que o loop aprendeu | só o revisor, com prova literal na conversa e `decidirCancelamentos`; o loop corrige o **atendente**, nunca a reserva |
| Avisar o cliente de algo que o loop achou | mensagem nova depende do dono. O loop só abre pendência |
| Marcar caso como `verificado` sozinho quando a IA inventou o esperado | o gate passaria a medir a IA contra ela mesma (o defeito circular da 142) |
| A rotina gravar replay "aprovado" sem rodar | o banco só confere formato do `codigo` (205). Mitigação: a rotina que grava não é a que roda; o `codigo` é recalculado pela sessão local e conferido por um segundo subagente antes do registro. Mesmo assim, só para N1 de risco baixo |
| Usar `bot-aprender`/`aprendizadoRun` (API paga) como motor do loop | regra do dono: nada pago em teste/aprendizado; o executor Claude o substitui |
| Subagente com acesso ao gabarito, ao espelho ou ao código durante o replay | invalida a medida (G6 vazamento) |
| Dado de cliente em issue/PR automático | repo público; issue leva só id8, causa e módulo |
| Loop que mexe na própria régua (limites do gate, lista de risco, chaves N1) | o freio deixaria de frear. Isso é N3 |

---

## 6. Métricas de sucesso e critérios de parada

Todas saem de SQL já existente ou do novo `rpc_arion_saude`. Medida sem amostra é "sem dados", nunca 0 (209).

| Métrica | Hoje | Meta em 30 dias | Fonte |
|---|---|---|---|
| Correções abertas sem causa | 52 | ≤ 5, nenhuma com mais de 48 h | `bot_correcoes` |
| Sinal forte → classificado | não medido | p90 ≤ 24 h | `bot_correcoes.created_at` × `updated_at` |
| Erro real → caso de regressão | manual | 100% dos sinais fortes em ≤ 48 h | `bot_correcoes.caso_id` |
| Casos verificados | 92 | ≥ 300 | `bot_casos` |
| Mesmo erro de novo depois de corrigido | não medido | 0 em 14 dias por `grupo_id` | `bot_correcoes` |
| Propostas paradas | 104 | ≤ 20; nenhuma com mais de 14 dias (expira) | `bot_learnings` |
| Tarefas `aguardando_humano` | 147 | ≤ 15 | `bot_tarefas` |
| Mudança N1 desfeita | — | ≤ 10% das aplicadas | `bot_transicoes` |
| Erro grave do bot | `rpc_bot_acerto` | ≤ 1 por 1.000 reservas (99,9%) | 93/171 |
| Consumo do plano | não medido | ≤ teto semanal | `bot_tarefas.dados.lotes` |

**Parada automática:**
- 1 erro grave ligado a mudança N1 → desliga a categoria e reverte a mudança.
- 2 reversões numa categoria em 14 dias → categoria desligada até o dono religar.
- Orçamento de erro estourado (> 1/1.000 em 14 dias) → todas as chaves N1 desligam.
- Vazamento (G6) > 0 numa rodada → o replay da rodada não vale; nada dela é registrado.
- Orçamento do plano no teto → rotina para; relatório diz.

**Parada do projeto (critério de "chega"):** se depois da F3 a taxa de correção humana não cair em 30 dias, o loop volta a ser só
N0 (fila + casos + relatório) e o resto é descartado.

---

## 7. Roteiro em fases pequenas

Cada fase entra por issue + PR (`Closes #N`), migração aplicada pelo agente (autorizado em 09/11) depois de testada sem gravar.

| Fase | Entrega | Prova | Depende de | Prazo | Quem |
|---|---|---|---|---|---|
| **F0 Higiene** | `fn_vigiar_tarefas` agrupa `http_timeout` por dia e fecha sozinho o que voltou a rodar; expirar `proposta` de lição com mais de 30 dias sem decisão (vira `arquivada`, não apaga); `rpc_arion_saude` (só leitura) | tarefas `aguardando_humano` de 147 para ~55; propostas de 104 para o que é recente | nada | 1 dia | builder |
| **F1 Fila única (primeira fatia)** | coletores SQL da §2.1 (acerto, marca, caso, auditor, cancel24, transferência) escrevendo em `bot_correcoes` com `origem_chave`; `conferenciaSombraRun.ts` grava em vez de só logar; relatório diário no app com números | rodar 2 vezes não duplica (teste SQL); 7 dias de contagem por fonte | F0 | 2–3 dias | builder |
| **F2 Classificador na nuvem** | `fn_arion_fila`/`fn_arion_registrar_classificacao`/`fn_arion_disparar` (padrão 173, token próprio no Vault); rotina Sonnet sem conectores; prompt em `docs/regras/aperfeicoamento.md`; grava `causa`, `modulo`, `grupo_id`, caso via `rpc_caso_da_correcao`; P3 passa a agrupar por `grupo_id` | 52 correções antigas classificadas; amostra de 20 conferida pelo dono (concordância ≥ 90%) | F1 + **D1** (dono cria rotina e token) | 3–4 dias | builder + architect revisa o prompt |
| **F3 Propostas com validação** | classificador propõe lição, apelido, equivalência; sessão local roda replay + adversariais por proposta; resultado chega ao dono como proposta persistida de 1 toque | ≥ 5 propostas com replay `aprovado` e 0 `erro_novo` em produção depois de aplicadas | F2 + rodada grátis P0–P10 | 1 semana | builder |
| **F4 Canário e desfazer** | log `bot_licoes_usadas`; cron de reversão automática; `settings.arion_autonomia` e orçamento de erro | teste SQL: lição com sinal acima do limite é revertida e a categoria desliga | F3 | 3 dias | builder + architect revisa |
| **F5 N1 ligado** | registro do replay pela máquina (se **D2** = sim); aplicação N1 automática por categoria, uma de cada vez: lugares → apelidos → equivalências → lições baixo | 14 dias por categoria sem reversão antes de ligar a próxima | F4 + D2 | 4–6 semanas | — |
| **F6 Além** | deriva (§3.3), simulação noturna (§3.4), PR automático (§3.10), relatório semanal | cada item com sua métrica da §6 | F2 | contínuo | builder |

**Primeira fatia que entrega valor em dias: F0 + F1.** Em 3–4 dias, sem IA nenhuma, o dono passa a ter uma fila só com todo erro
real do bot, sem duplicata e sem ruído, e um relatório diário em números. É o pré-requisito de tudo e já reduz o trabalho dele.

---

## 8. Respostas diretas

**É viável?** Sim, dentro das travas. O que dá para automatizar de verdade: perceber o erro, achar a causa, virar caso de teste,
propor a correção, validá-la de graça e aplicar sozinho o que só ajuda a **entender** (lugares, grafias, apelidos, lições de risco
baixo), com desfazer automático. O que não vira automático nunca: preço, vaga, horário, mensagem nova ao cliente, reserva alterada
por inferência e a instrução fixa do atendente. Com isso o Arion melhora sozinho no que mais erra hoje (leitura e lugares: 42 das
52 correções abertas são `leitura_agendado`), e o dono passa de revisor de tudo a aprovador do que é crítico.

**O que já existe?** Banco de casos que cresce sozinho, avaliação automática, base de erros com as colunas certas, autoaperfeiçoamento
P3 (ligado, mas nunca disparou), lições com risco/portão/replay/reversão, replay e rodada grátis com Claude, revisor, sentinela,
auditor na nuvem disparado pelo banco, auto-cura da fila e do reenvio, métricas por motor. Detalhe na §1.

**Qual a primeira fatia?** F0 + F1 (§7): higiene das tarefas e propostas paradas, fila única de sinais e relatório diário. Sem IA,
US$ 0, 3–4 dias.

**Decisões do dono:**

| # | Decisão | Recomendação |
|---|---|---|
| D1 | Criar a rotina "Aperfeiçoamento do Arion" na nuvem e os dois segredos (token da fila e de disparo), como fez no auditor | sim, depois da F1 |
| D2 | A máquina pode registrar o replay de lição/equivalência de risco baixo (hoje só o dono cola) | sim, só para N1, com o segundo subagente conferindo o `codigo` |
| D3 | Ligar N1 por categoria, nesta ordem: lugares → apelidos → equivalências → lições baixo | sim, uma por vez, 14 dias cada |
| D4 | Teto semanal do plano para o loop (lotes/semana) | começar com 60 e ajustar pelo relatório |
| D5 | O que fazer com as 104 propostas e 845 arquivadas do aprendizado pago | expirar as propostas antigas (F0); desligar o `bot-aprender` automático quando a F2 estiver no ar |
| D6 | As 52 tarefas do auditor em `aguardando_humano` | deixar o classificador da F2 lê-las como sinal médio e fechar as `nao_e_erro` |
| D7 | Relatório diário: hora e formato (notificação no app) | 07:30, depois dos crons de 06:00–06:50 |

---

## 9. Arquivos e objetos citados

- Fila e classificação: `database/161-base-de-erros-conhecidos.sql`, `database/173-auditor-de-reservas.sql` (padrão do executor),
  `database/192-autoaperfeicoamento-do-arion.sql`, `supabase/functions/_shared/autoaperfeicoamentoPura.ts` e `autoaperfeicoamentoRun.ts`.
- Casos: `database/111`, `123`, `134`, `142`, `148`, `151`; `supabase/functions/avaliar-bot/index.ts`.
- Lições: `database/160`, `176`, `204`, `205`; `supabase/functions/_shared/conhecimentoPuro.ts`, `regressaoDaLicaoPura.ts`, `replayDaLicao.ts`.
- Validação grátis: `scripts/simulador/` (`avaliar.ts`, `replayPuro.ts`, `geradorPuro.ts`, `clienteSimulado.ts`),
  `docs/arion-evolucao/avaliacao-com-claude.md`, `docs/arion-evolucao/replay-de-licao.md`.
- Medidas: `database/93`, `166`, `171`, `209`, `210`, `212`; `supabase/functions/_shared/analisePura.ts`, `painelDoArion.ts`.
- Tarefas e auto-cura: `database/162`, `163`, `191`, `199`.
- Lugares: `database/75`, `78`, `88`, `149`, `172`, `188`, `190`; `supabase/functions/_shared/equivalenciasDeLugar.ts`.
- Sinais a ligar: `supabase/functions/_shared/conferenciaSombraRun.ts`, `mudancaDepoisDaMarca.ts`.
