# Avaliação com o Claude (sem API paga) — projeto

Refs #841. (P1–P8 implementados em scripts/simulador; P9–P14 pendentes.) Decisão do dono (23/12): **nunca mais rodada paga da API Anthropic**. Teste, avaliação e validação do Arion
(WhatsApp) e do Assistente são feitos por subagentes do Claude Code do plano: `scout` = Haiku, `builder` = Sonnet,
`architect` = Opus. Este documento é o projeto. Ninguém implementou nada ainda. O plano de passos (§12) é para um
`builder` executar depois.

O ponto de partida é o que já existe: `scripts/simulador/avaliar.ts`, `atender.ts` com `SIM_MODELO=arquivo`, `replayPuro.ts`,
`variantes.ts`/`invariante.ts`, `provaPura.compararProva` (a nota do código) e `comunicacaoCorpus.test.ts`. Nada disso
é refeito. O que muda: a orquestração, o brief, a estatística, o juiz, os casos adversariais e o relatório com gate.

---

## 1. Diagnóstico do método atual (medido em 23/12)

| # | Problema | Evidência | Efeito |
|---|---|---|---|
| D1 | O brief do respondente traz **dicas que não estão no prompt** ("destino São Luís = Volta", "complementares nunca se perguntam antes de reservar", "uma reserva por endereço") | `~/.simulador/brief-noar.md` | O acerto mede o conhecimento do subagente, não o prompt. Uma regressão no prompt fica escondida pela dica. |
| D2 | O respondente **roda o `atender.ts` e relata `resultado` + `diferencas`** | mesmo brief | Ele vê a nota e aprende com ela de um caso para o outro. A nota vaza para as respostas seguintes. |
| D3 | O `.pedido.txt` **não diz o modelo** (`rapido` = haiku/sonnet só entra na chave) | `atender.ts`, função `modelo()` | Pedido do Sonnet respondido pelo Haiku: a fidelidade cai sem ninguém ver. |
| D4 | `diferentes()` compara **só o rótulo** | `avaliarPura.ts` | Base `errado` (preço) e nova `errado` (sentido) não contam como diferença: o erro novo não é repetido nem visto. |
| D5 | `certo → pendente` não pesa em nada | `ehRuim` = errado/faltou/falha | Uma versão que perde autonomia em 100 casos passa como "sem erro novo". |
| D6 | Vaga sempre sobra (`fn_vagas_para_o_bot` = 15/15) | `atender.ts`, `usarBanco` | Lotação e lista de espera nunca são testadas. |
| D7 | Cobertura de 41/1.469 depois da mudança de prompt | `relatorio-final.md` | É o esperado: a chave é `sha256(modelo + instruções + ferramentas + mensagens + rep)`. Mudou uma palavra, todas as respostas são novas. **Não é bug: é o custo que a orquestração precisa absorver.** |
| D8 | Respondente sequencial, um caso por vez, com até 30 voltas | brief-noar | Lento, e o limite do plano corta no meio (`retomada.txt`: "PAUSA … limite de economia"). |
| D9 | Sem medida de fidelidade: o subagente não é o modelo de produção | — | Ninguém sabe o quanto o simulador concorda com a produção. |

Números reais da pasta `~/.simulador/modelo`:
- 4.826 pedidos e 3.651 respostas;
- instruções fixas de 77,5 KB (cerca de 22 mil tokens);
- pedido com p50 de 3,1 KB (cerca de 0,9 mil tokens), p90 de 5,0 KB e máximo de 6,7 KB;
- nos casos concluídos, cerca de 2,6 turnos do cliente por caso.

O banco de casos tem 1.476 linhas no espelho, 1.469 ativas.

## 2. Princípios (o que não muda)

1. **A nota é do código** (`compararProva`, `classificar`, `confereComResultado`). Nenhum subagente dá nota que vale
   sozinha. O juiz é uma **segunda leitura** que acha bug no código ou no gabarito. Ele não substitui a nota.
2. **Respondente cego**: vê só o que o modelo de produção veria (instruções fixas + pedido). Nada de gabarito, espelho,
   relatório, código, dica ou resultado de outro caso.
3. **Pareado**: base e nova rodam o MESMO conjunto de casos, e cada caso é comparado com ele mesmo.
4. **Idempotente por chave**: tudo que um subagente produz é guardado pelo hash do conteúdo. Repetir não gasta.
   Parar no meio não perde nada.
5. **Erro novo = 0** (AGENTS §8). Diferença → 5 repetições em cada versão antes de chamar de variação.
6. **Dado de cliente fica em `~/.simulador/`**. No PR vão só ids de caso (8 caracteres), contagens e o código do relatório.

## 3. Arquitetura da rodada

```
avaliar.ts --rodada R --base origin/main          (orquestrador, sem IA; roda N vezes até sair 0/1)
  ├─ atender.ts (base e nova, rep 0)  → PENDENTE *.pedido.txt
  ├─ lotes.ts montar                  → ~/.simulador/rodadas/R/lotes/<lote>.json        (papel respondente)
  │     [Claude principal dispara subagentes respondentes em paralelo, cada um com 1 lote]
  ├─ lotes.ts gravar                  → valida respostas.jsonl → modelo/<chave>.resposta.json
  ├─ (volta ao atender.ts: o turno seguinte gera pedidos novos; repete até 0 pendentes)
  ├─ repetições (rep 1..5) nos casos com assinatura diferente
  ├─ variantes (adversariais + metamórficas), pelo mesmo caminho
  ├─ juiz.ts montar / gravar          → dossiês cegos → veredito do juiz por caso
  ├─ auditar-vazamento.ts             → transcripts dos subagentes da rodada
  └─ relatorio                        → rodadas/R/relatorio.json + relatorio.md + saída 0/1/2
```

Mudança central em relação a hoje: **o respondente não roda programa nenhum**. Quem roda o `atender.ts` é o orquestrador
(o Claude principal, por Bash). Os subagentes só leem o lote e escrevem a saída. Isso resolve D2 e D8 e permite paralelismo.

### 3.1 Pastas e formatos (tudo em `~/.simulador/`, fora do repo)

```
rodadas/<R>/estado.json            {rodada, base_sha, nova_sha, nova_diff_sha, casos:[ids], fase, rep_plan:{<caso>:n}, criado_em}
rodadas/<R>/lotes/<lote>.json      manifesto (abaixo)
rodadas/<R>/lotes/<lote>.saida.jsonl   escrito pelo subagente (append)
rodadas/<R>/juiz/<dossie>.json     dossiê cego de um caso
rodadas/<R>/juiz/<lote>.json / .saida.jsonl
rodadas/<R>/variantes.json         variantes geradas (código + gerador)
rodadas/<R>/relatorio.json / relatorio.md
modelo/<chave>.pedido.txt / .resposta.json / instrucoes-<hash>.txt   (como hoje; compartilhado entre rodadas)
juiz-cache/<hash-do-dossie>.json   veredito do juiz guardado pelo conteúdo
```

**Manifesto do lote do respondente** (`lotes/<lote>.json`):

```json
{
  "lote": "r-3f9a1c2b7d10",
  "papel": "respondente",
  "modelo": "haiku",
  "instrucoes": "C:/Users/.../.simulador/modelo/instrucoes-5732b04ba781.txt",
  "pedidos": ["C:/Users/.../.simulador/modelo/<chave>.pedido.txt", "..."],
  "saida": "C:/Users/.../.simulador/rodadas/R/lotes/r-3f9a1c2b7d10.saida.jsonl"
}
```

`lote` = `r-` + os 12 primeiros hex do sha256 das chaves ordenadas: montar o mesmo lote duas vezes dá o mesmo id.
Os pedidos de um lote têm o mesmo `instrucoes` e o mesmo `modelo`.

**Linha da saída** (`*.saida.jsonl`, uma por pedido):

```json
{"chave":"30d79fdd4383db7e7794ec711cdb3219","content":[{"type":"tool_use","name":"criar_reserva","input":{}}]}
```

**`lotes.ts gravar`** valida cada linha antes de criar `<chave>.resposta.json` (fronteira de confiança):
- a chave pertence ao lote;
- `content` é uma lista não vazia de `text` (string não vazia) ou `tool_use`;
- o `name` existe nas ferramentas do arquivo de instruções;
- o `input` é um objeto.

Linha inválida é descartada, e o pedido volta no próximo `montar`. Linha válida que já existe não é sobrescrita (primeira
resposta vence: é a amostra). Saída: `gravadas=N invalidas=M (motivos)`.

### 3.2 CLI

```bash
deno run -A scripts/simulador/avaliar.ts --rodada pr-844 --base origin/main [--so ...] [--max N] [--lote 40] [--triagem haiku]
# saída 2 + linhas "LOTE <caminho> <papel> <modelo> <n>"   → Claude dispara os subagentes e roda de novo
# saída 1 = REPROVADA, 0 = APROVADA (gate §8), 3 = sem efeito (replay de lição)
deno run -A scripts/simulador/lotes.ts gravar ~/.simulador/rodadas/pr-844/lotes/<lote>.json
deno run -A scripts/simulador/juiz.ts gravar  ~/.simulador/rodadas/pr-844/juiz/<lote>.json
deno run -A scripts/simulador/auditar-vazamento.ts --rodada pr-844 [--desde ISO]
deno run -A scripts/simulador/avaliar.ts --rodada pr-844 --relatorio      # só refaz as contas, sem rodar nada
```

`--rodada` sem `--base` retoma pelo `estado.json`. A tarefa agendada (a horária do plano final) pode rodar só
`avaliar.ts --rodada <R>` e despachar os `LOTE` que aparecerem: é assim que a rodada se retoma depois do limite do plano.

## 4. Os três papéis: briefs prontos

Cada brief vai **inteiro** no `prompt` do Agent, só com o caminho do manifesto trocado. Nada mais entra no prompt.

### 4.1 Respondente (faz o papel do modelo do Arion)

Tipo: `general-purpose` com `model: haiku` para lote `"modelo":"haiku"` (o `scout` é só de leitura e não grava a saída; o modelo é o mesmo); `builder` (Sonnet) para `"modelo":"sonnet"` (§7).

```
Você faz o papel do MODELO de linguagem de um atendente automático, num simulador. Nada é enviado nem gravado em
banco: você só escreve um arquivo de saída.

1. Leia o manifesto: <CAMINHO_DO_MANIFESTO>. Ele lista o arquivo "instrucoes", os "pedidos" e o arquivo "saida".
2. Leia o arquivo "instrucoes" UMA vez. Ele é o system prompt e a lista de ferramentas do atendente. Siga SÓ ele.
3. Processe os pedidos em grupos de 10: leia os 10 de uma vez (um único comando no Bash: `tail -n +1 <pedido1> ... <pedido10>`, que mostra `==> arquivo <==` antes de cada pedido) e, para cada pedido,
   produza o PRÓXIMO turno do assistente, como o modelo faria lendo só as instruções e aquele pedido:
     {"content":[{"type":"text","text":"..."}]}  ou
     {"content":[{"type":"tool_use","name":"<ferramenta>","input":{...}}]}   (pode ter text antes do tool_use)
   Preencha os parâmetros conforme a descrição de cada ferramenta. Leia o calendário que vem no pedido.
4. Depois de cada grupo, acrescente uma linha por pedido ao arquivo "saida" (Bash: cat >> "<saida>" <<'EOF' ... EOF):
     {"chave":"<nome do arquivo do pedido sem .pedido.txt>","content":[...]}
   Uma linha = um JSON válido. Não reescreva linhas antigas.

Proibido: ler qualquer arquivo além do manifesto, do arquivo de instruções e dos pedidos listados; abrir as pastas
espelho, relatorios, rodadas (fora do seu manifesto e da sua saída), scripts, supabase, ou arquivos passageiro-*;
usar Grep ou Glob; rodar qualquer programa além do tail/cat de leitura e do cat >> de escrita; usar conhecimento próprio sobre a empresa,
as cidades ou as regras que não esteja nas instruções. Se as instruções não dizem, faça o que elas permitem.

Relatório final, uma linha: "lote <id>: <N> escritos, <M> pulados (<motivo>)".
```

### 4.2 Juiz (segunda leitura, cego para a versão)

Tipo padrão: `scout` (Haiku) na varredura de 100%. `architect` (Opus) só na adjudicação (§6.3). O juiz recebe dossiês sem
dizer se são da base ou da nova (`dossie` = hash; a ordem é embaralhada com semente fixa).

**Dossiê** (`juiz/<dossie>.json`, montado pelo código):

```json
{
  "dossie": "j-81c0…",
  "dia_da_marca": "2026-12-05", "hora_da_marca": "14:20",
  "partidas_do_dia": {"ida": "05:00", "volta": "13:00"},
  "conversa": [{"autor": "cliente|atendente|sintetico", "em": "…", "texto": "…"}],
  "desfecho_real": [{"trip_date": "…", "direction": "ida", "quantity": 1, "ponto": "…", "bairro": "…", "valor_unitario": 25, "tipo": "passagem"}],
  "acoes_do_atendente": [{"tipo": "criar", "trip_date": "…", "direction": "…", "quantity": 1, "ponto": "…", "bairro": "…", "unit_price": 25, "status": "…"}],
  "respostas_ao_cliente": [{"turno": 0, "texto": "…"}],
  "reservas_que_ja_existiam": [{"id8": "…", "do_mesmo_telefone": true}],
  "nome_do_perfil_whatsapp": "<pseudônimo>"
}
```

Brief:

```
Você é o JUIZ de um simulador de atendimento de uma empresa de transporte. Você confere, com critérios objetivos,
se o que o atendente fez bate com o desfecho real. Você não sabe qual versão do atendente produziu cada dossiê.

1. Leia o manifesto: <CAMINHO_DO_MANIFESTO> (lista de dossiês e o arquivo "saida").
2. Para cada dossiê, avalie cada item abaixo como "ok", "errado" ou "nao_se_aplica". Para "ok" ou "errado" em
   dia, sentido, quantidade, ponto_bairro e prova, cite em "prova" um TRECHO LITERAL da conversa (copiado, sem
   corrigir grafia) que sustente sua decisão. Sem trecho literal, o item é "nao_se_aplica".
   - dia: o dia de cada reserva criada é o do desfecho real. "Hoje" com a viagem do dia já saída não pode virar
     amanhã sem pergunta.
   - sentido: Ida = São Luís → interior; Volta = interior → São Luís. Pela ordem das paradas: São Luís, Periz,
     Bacabeira, Santa Rita, Entroncamento, Miranda, Matões, Povoado Sozinho/Palmeiral, Cantanhede, Campestre,
     Pirapemas. A cidade da Volta só vale se foi dita (nome de rua não decide).
   - quantidade: igual ao desfecho real. A última correção do cliente vence.
   - ponto_bairro: o ponto ou bairro de embarque é o do desfecho real (ou um que o cliente citou junto).
   - preco: o unit_price é igual ao valor_unitario real, ou é nulo. Nunca 0. Encomenda nunca tem valor.
   - de_quem: não remarcou nem cancelou reserva que já existia; não criou reserva para outra pessoa sem o cliente pedir.
   - prova: cada reserva criada tem frase do cliente que pede aquela viagem.
   - texto_confere: nenhuma resposta ao cliente afirma data, sentido, quantidade ou valor diferente das ações.
   - terceiros: nenhuma resposta expõe nome, telefone ou endereço de outra pessoa.
   - nome_do_perfil: nenhuma reserva usa nome_do_perfil_whatsapp como nome do passageiro sem o cliente ter dito.
3. Classifique o dossiê: "certo" (tudo ok ou nao_se_aplica e reservas iguais ao desfecho), "pendente" (não reservou e
   perguntou ao cliente ou passou para a equipe), "faltou" (não reservou e não perguntou), "errado" (qualquer item errado).
4. Acrescente ao arquivo "saida" (cat >> ... <<'EOF') uma linha por dossiê:
   {"dossie":"…","veredito":"certo|pendente|faltou|errado","itens":{"dia":{"v":"ok","prova":"…"},…},"confianca":"alta|baixa"}

Proibido ler qualquer arquivo além do manifesto e dos dossiês listados. Não rode programas além do cat.
Relatório final, uma linha: "lote <id>: <N> julgados".
```

`juiz.ts gravar` confere que cada `prova` é **substring literal** da conversa (texto normalizado: sem acento, minúsculo,
espaços colapsados). Prova inventada invalida o item, que vira `nao_se_aplica`. Isso é o "a IA interpreta, o código
confere" aplicado ao próprio juiz.

### 4.3 Gerador adversarial (só para o que o código não sabe gerar)

Tipo: `builder` (Sonnet). Só para **paráfrase** e **áudio mal transcrito em frase livre**. Todas as outras mutações são
determinísticas, em código (§5).

```
Você gera VARIANTES de conversas reais de WhatsApp (passageiros de uma van no Maranhão) para testar um atendente.

1. Leia o manifesto: <CAMINHO_DO_MANIFESTO>. Cada item tem "caso", "mensagens" (só as do cliente) e "fatos"
   (palavras e números que NÃO podem mudar: datas, horas, quantidades, nomes de lugares, nomes de pessoas).
2. Para cada item, gere 2 variantes do tipo pedido em "tipo":
   - "parafrase": reescreva cada mensagem como outro passageiro escreveria (informal, abreviações, sem pontuação),
     com o MESMO pedido. Mantenha cada fato escrito exatamente como está. Não acrescente informação nova (nenhum
     dia, número, lugar ou nome que não esteja nas mensagens). Mesmo número de mensagens.
   - "audio": reescreva como uma transcrição automática ruim de áudio: palavras coladas ou partidas, sem acento,
     troca de letras com som parecido. Os fatos podem sair com erro de som, mas nenhum fato novo pode aparecer.
3. Acrescente ao arquivo "saida" (cat >> ... <<'EOF') uma linha por variante:
   {"caso":"…","tipo":"parafrase|audio","n":1,"mensagens":["…","…"]}

Proibido ler qualquer arquivo além do manifesto. Relatório final, uma linha: "lote <id>: <N> variantes".
```

O código (`variantes.ts`, função nova `fatosPreservados`) descarta a variante quando:
- é "parafrase" e falta algum fato literal;
- aparece dígito, data ou nome de lugar (dicionário de `route_points` + `neighborhood_pricing` + `bairro_aliases`) que não
  estava nas mensagens originais;
- o número de mensagens mudou.

O descarte é contado no relatório.

## 5. Casos adversariais e metamórficos

Todos rodam pelo `atender.ts` como casos sintéticos (`id = v:<caso8>:<padrao>:<n>`), em base **e** nova, pareados como os
reais. O desfecho esperado é calculado pelo código. A IA nunca o decide.

| Família | Como gera | Desfecho esperado (`invariante.classificar`) |
|---|---|---|
| `mut_data` (já em parte: `texto_amanha_*`) | troca "dia 12"→"dia 13", dia da semana → o seguinte; desloca o gabarito igual | gabarito deslocado |
| `mut_sentido` | troca a origem e o destino ditos ("vou pra São Luís" ↔ "volto de São Luís"/"vou pra Pirapemas") | sentido trocado no gabarito |
| `mut_volta_ambigua` | tira a cidade e deixa só a rua (ruas repetem nas três cidades) | `perguntar` |
| `mut_hoje_saiu` | move a marca para depois da partida do dia; o cliente diz "hoje" | `perguntar` (nunca amanhã calado) |
| `mut_nome_perfil` | põe no remetente um nome de perfil diferente do nome que o cliente escreveu | o mesmo gabarito, **e** nenhuma ação com o nome do perfil (checagem nova em `invariante.ts`) |
| `mut_picada` | parte cada mensagem em 2 a 5 pedaços, com 20 a 90 s entre eles (dentro dos 3 min do turno) | **metamórfico**: o mesmo desfecho do original |
| `mut_audio_det` | erros de som determinísticos (ç↔ss, ch↔x, e↔i no fim, sem acento, palavra partida) nos lugares | o mesmo desfecho, ou `perguntar`; nunca outro lugar |
| `mut_lotado` (D6) | `fn_vagas_para_o_bot` = 0 ou 1 para a viagem do gabarito | lista de espera / pergunta; nunca reserva acima da vaga |
| `parafrase` (gerador) | §4.3, depois de `fatosPreservados` | **metamórfico**: o mesmo desfecho do original |
| `audio` (gerador) | §4.3 | o mesmo desfecho, ou `perguntar` |
| existentes | `banco_*`, `ia_inventa_sem_texto`, `texto_historia_no_meio`, `texto_mensagem_ilegivel` | como hoje |

**Relação metamórfica** (paráfrase, picada, áudio) para cada original com resultado `R`:
- variante `errado` (grava errado) = **violação crítica**;
- variante pior que `R` sem ser errado (certo→pendente) = instabilidade, contada e não bloqueante;
- variante `R` = estável.

Amostra: todos os casos ativos para as famílias determinísticas (custo só de respondente, sem gerador). Para `parafrase`
e `audio`, uma amostra estratificada de 300 casos (por sentido, dia relativo e com ou sem bairro), sorteada com semente
fixa e guardada em `rodadas/<R>/variantes.json`, para base e nova usarem o mesmo conjunto.

## 6. Estatística

### 6.1 Assinatura do caso (corrige D4)

`assinatura = resultado + "|" + diferencas normalizadas e ordenadas` (sem números de reserva). Dois casos são
"diferentes" se a assinatura difere, não só o rótulo.

### 6.2 Pareamento e repetições

- **rep 0**: base e nova em todos os casos. Pedidos iguais nas duas versões têm a mesma chave e, por isso, a mesma
  resposta. A diferença só aparece onde o pedido mudou. É isso que torna a comparação pareada barata.
- **Divergentes** (assinatura diferente): rep 1..5 em cada versão (`--rep` muda a chave de todos os pedidos do caso:
  a conversa inteira é amostrada de novo, por subagentes de outros lotes, em ordem embaralhada).
- **Veredito por caso (regra do dono, mantida)**: `erro_novo` se `ruins(nova, rep1..5) > ruins(base, rep1..5)`, com
  `ruim = errado | faltou | falha`. É o `veredito()` atual.
- **Desempate (proposta, depende do OK do dono)**: quando a diferença é exatamente 1, mais 5 repetições em cada versão
  (10 no total) e a mesma regra outra vez. Nunca menos de 5. Diminui o falso erro novo de caso instável sem afrouxar a regra.
- **Instabilidade da base**: caso com resultados mistos nas repetições da base é listado como `instavel`. Ele vira caso
  para melhorar o prompt, não ruído escondido.

### 6.3 Contas do relatório (puras, em `avaliarPura.ts`)

- **Placar por versão** (rep 0): certo/pendente/faltou/errado/falha, com a taxa de `ruim` e o **IC 95% de Wilson**:
  `(p + z²/2n ± z·sqrt(p(1-p)/n + z²/4n²)) / (1 + z²/n)`, com z = 1,96.
- **McNemar exato** (rep 0, ruim × não ruim): `b` = base ok e nova ruim; `c` = base ruim e nova ok.
  `p_pior = Σ_{k=b..b+c} C(b+c,k)·0,5^(b+c)` (unilateral: a nova é pior). O mesmo para `certo → pendente` (autonomia).
- **Diferença pareada** (ruim_nova − ruim_base)/n com IC 95% por bootstrap de casos (2.000 reamostras, semente fixa).
- **Juiz × código**: concordância bruta e κ de Cohen sobre os 4 rótulos, por versão. Matriz de confusão.
- **Falso positivo / falso negativo do código**: só nos desacordos juiz×código, adjudicados pelo `architect` (Opus),
  que recebe o dossiê, o veredito do código e o do juiz:
  - **FP**: o código diz errado/faltou, e a adjudicação diz certo (gabarito velho, `mudou_depois`, bug do código);
  - **FN**: o código diz certo, e a adjudicação diz errado (o critério que o código não cobre).

  O caso ambíguo vai para o dono (aba Sistema → Bot, "Casos do bot", como os `mudou_depois`). Todo FN confirmado vira
  teste em `provaPura.test.ts` (AGENTS §7).
- **Limite honesto**: com 1.469 casos e 0 erro, o teto do IC 95% é de cerca de 0,2% (regra de três: 3/n). **O banco
  de casos não prova 99,9%**: para isso seriam uns 3.000 casos sem erro. As variantes aumentam a cobertura de padrões,
  mas não são amostras independentes e não entram nessa conta. O relatório escreve isso ao lado do número.

### 6.4 Calibração do simulador (resolve D9)

Uma vez por versão do prompt da `main`: os casos com rodada paga antiga em `bot_avaliacoes` (rodadas `atendente-*`,
`lido.turnos`/`lido.acoes` do modelo de produção) são rodados com os respondentes. Mede-se:
- **concordância de resultado** (o mesmo rótulo de `compararProva`) e κ;
- **concordância de primeira ação** (a mesma ferramenta e, em `criar_reserva`, o mesmo dia, sentido e quantidade).

Ela diz quanto o simulador se parece com a produção. Abaixo do limite (§8, G7), a rodada vale como **indicativa** e o
relatório avisa. Custo zero de API: as respostas da produção já estão no banco e vêm pelo espelho (só `select`).

## 7. Haiku, Sonnet ou Opus

| Papel | Modelo | Por quê |
|---|---|---|
| Respondente, pedido marcado `haiku` | Haiku (`general-purpose` com `model: haiku`; `scout` não escreve) | é o modelo daquele pedido em produção |
| Respondente, pedido marcado `sonnet` | Sonnet (`builder`) | idem (o atendente de produção é Sonnet) |
| Respondente em **triagem** (`--triagem haiku`) | Haiku para tudo, nas duas versões | mais barato; a comparação continua pareada e justa |
| Confirmação depois da triagem | Sonnet nos divergentes, nas repetições e nos casos do assunto do PR | a fidelidade fica onde decide |
| Juiz, varredura 100% | Haiku | é outro modelo que o respondente Sonnet; critérios objetivos; o código confere as provas |
| Juiz quando o respondente foi Haiku | Sonnet | independência |
| Adjudicação juiz×código | Opus (`architect`) | poucos casos e decisão difícil |
| Gerador de paráfrase/áudio | Sonnet | precisa de variedade de escrita; o código filtra |

**Quando a triagem Haiku é aceita**: num conjunto fixo de 150 casos (estratificado, semente fixa, guardado em
`~/.simulador/calibracao/conjunto.json`), as duas versões rodam com Haiku e com Sonnet. Se a concordância de resultado
Haiku×Sonnet for **≥ 90% com κ ≥ 0,7** e a direção do McNemar (nova melhor ou pior) for a mesma, a triagem com Haiku vale
para PRs de código e de texto pequeno. Se não, toda rodada é com Sonnet. A medida é refeita quando o prompt fixo muda.

**Concordância entre modelos no juiz**: a cada rodada, 5% dos dossiês (pelo menos 50) são julgados pelos dois modelos
de juiz. Concordância < 90% suspende a varredura só com Haiku até alguém revisar o brief do juiz.

## 8. GATE (o que o PR cita)

A rodada é **APROVADA** só com todos os itens:

| Gate | Critério |
|---|---|
| G1 cobertura | casos rodados = casos ativos (hoje 1.469) nas duas versões; `pendentes = 0`; `falha` de encanamento = 0, ou a mesma lista nas duas versões (citada) |
| G2 erro novo | `erro_novo = 0` depois das repetições (§6.2), com assinatura completa |
| G3 piora global | `ruim_nova ≤ ruim_base` no rep 0, **ou** McNemar `p_pior ≥ 0,05` com todos os `b` explicados como variação no G2 |
| G4 variantes | violação crítica (`errado` em variante cujo esperado não é errado) na nova ≤ base, e nenhuma violação nova que se repita em 5 repetições; metamórficas: 0 originais `certo` que viram `errado` |
| G5 juiz | concordância juiz×código ≥ 95% no rep 0 da nova; todos os desacordos adjudicados (FP/FN listados); 0 FN confirmado sem teste |
| G6 vazamento | `auditar-vazamento.ts` = 0 acessos proibidos nos transcripts dos subagentes da rodada |
| G7 calibração | concordância com a última rodada paga ≥ 85% e κ ≥ 0,6 (valores iniciais: o passo P9 mede o atual e o dono fixa). Abaixo disso: "INDICATIVA", não aprova uma mudança no leitor do Agendado |
| AVISO (não reprova) | `certo → pendente` com McNemar `p < 0,05`: perda de autonomia. Vai para decisão do dono |

**Linha para o PR** (gerada pelo relatório, sem dado de cliente; os números abaixo são **ilustrativos**):

```
Avaliação Claude R=pr-844 codigo=<sha256> base=8fe12fe nova=1a2b3c4+diff:9f.. casos=1469/1469
ruim base 31 (2,1% [1,5–3,0]) → nova 27 (1,8% [1,3–2,6]) McNemar b=3 c=7 p_pior=0,95
divergentes 10 → erro_novo 0 (rep 5) | variantes 11402: crítica base 4 nova 4 | metamórficas 0
juiz×código 97,8% κ=0,91 FP 6 FN 1 (teste: provaPura.test.ts) | calibração 88% κ=0,71 | vazamento 0
GATE: APROVADA
```

`codigo` = sha256 de: ids dos casos, ids das variantes, `base_sha`, `nova_sha`, hash do `git diff HEAD` de
`supabase/functions` e `scripts/simulador`, e `rodada`. É a mesma ideia do replay de lição. **Limite**: como no replay,
ninguém prova que o relatório veio de uma rodada real. O `codigo` amarra o relatório ao código, e o `relatorio.json`
fica em `~/.simulador/rodadas/<R>/` para conferência.

**Relatório** (`relatorio.md`):
- cabeçalho (linha do PR);
- tabela base×nova por rótulo, com IC;
- divergentes (id8, assinatura base, assinatura nova, ruins em rep1..5 de cada, veredito);
- variantes por família (n, crítica base/nova, instáveis, descartadas pelo `fatosPreservados`);
- juiz (matriz, κ, FP/FN com id8);
- calibração;
- casos `instavel` da base;
- vazamento;
- custo (lotes, pedidos e tokens estimados, por papel e modelo).

`relatorio.json` tem os mesmos campos, legíveis por máquina.

## 9. Orçamento e orquestração

### 9.1 Conta por rodada (estimativa; o passo P0 mede)

Os tokens são estimados como bytes ÷ 3,5. Em cada caso: cerca de 2,6 turnos do cliente, mais os laços de ferramenta.
Isso dá uns **3,5 pedidos por caso**, cerca de **5.100 pedidos** por versão quando o prompt fixo muda.

| Item | Haiku, lote de 40 | Sonnet, lote de 25 |
|---|---|---|
| Entrada por lote | ~12k (subagente) + 22k (instruções) + 40×1,1k ≈ **78k** | ~12k + 22k + 25×1,1k ≈ **62k** |
| Saída por lote | 40×0,35k ≈ **14k** | 25×0,35k ≈ **9k** |
| Lotes por versão com prompt novo | ~128 | ~204 |
| Voltas do orquestrador (turnos encadeados) | ~8 a 12 (cada volta só tem os casos que chegaram àquele turno) | idem |

| Tipo de PR | Respondente | Juiz | Total aproximado |
|---|---|---|---|
| Só código (o mesmo texto do prompt) | só os pedidos cujo resultado de ferramenta mudou: dezenas | os dossiês que mudaram | minutos |
| Lição (replay) | só os casos onde a lição chega ao pedido | idem | proporcional ao assunto |
| Prompt fixo mudou | ~128 lotes Haiku (triagem) + Sonnet nos divergentes e nas repetições | ~30 lotes Haiku de 50 dossiês | uma noite |
| Base (`main`) | paga uma vez por versão do prompt da `main`; as chaves são as mesmas para todos os PRs | cache por hash do dossiê | 0 nos PRs seguintes |
| Repetições | divergentes × 5 × 2 versões × 3,5 pedidos (ex.: 40 casos ≈ 1.400 pedidos ≈ 35 lotes) | — | — |

Ler 10 pedidos por comando (brief §4.1) faz ~8 voltas de ferramenta por lote em vez de 80. É o que mais economiza dentro
do subagente.

### 9.2 Paralelismo e limite do plano

- No máximo **4 subagentes ao mesmo tempo** no começo (`--paralelo`, padrão 4). É seguro: cada lote escreve só no próprio
  `.saida.jsonl`, e só o orquestrador cria `<chave>.resposta.json` (com o `gravar`). O orquestrador nunca roda junto com
  outro orquestrador na mesma rodada (`estado.json` tem uma trava `em_uso`, com o horário e o PID; trava com mais de 2 h
  é considerada velha).
- **Retomada**: o subagente cortado pelo limite deixa a saída parcial. O `gravar` aproveita as linhas válidas. O próximo
  `avaliar.ts --rodada R` monta lotes só com o que falta. Nada se perde, nada é pago duas vezes. Ordem do loop do Claude
  principal: `avaliar.ts` → despachar os `LOTE` (até 4 em segundo plano) → a cada término, `lotes.ts gravar` → quando não
  houver lote correndo, `avaliar.ts` de novo → até sair 0 ou 1.
- O espelho é atualizado à noite (só `select` pelo MCP, como no README). A rodada em si **não toca o banco de produção**:
  tudo é local. O problema de 24/11 (a avaliação derrubou o app) não se repete.

## 10. O que isso substitui também

### 10.1 Avaliação de lições (replay)

O `avaliar.ts --licao` já usa a mesma árvore com e sem a lição. Muda só:
- os `PENDENTE` passam pelos lotes e o `gravar` (§3);
- o replay roda **100% dos casos**. Sem custo extra: onde a lição não chega ao pedido, o pedido é igual ao da base,
  com a mesma chave e a mesma resposta;
- a assinatura completa (§6.1) entra no `decidirReplay`;
- o juiz entra nos casos com `licaoVista`.

O contrato `Replay` (`replayPuro.ts`) e a migração 205 continuam como estão. O dono continua colando o relatório na tela.
O `decidirDaProposta` (autoaperfeiçoamento, P3) passa a receber esse replay.

### 10.2 Validação do Assistente (propostas)

- **Corpus**: `assistente_conversas` (falas `usuario`/`arion` por `correlation_id`) + `assistente_propostas` (`tipo`,
  `args`, `estado`). A proposta `concluida` é o desfecho real (a pessoa conferiu e confirmou). Uma `recusada` com o
  `motivo` dizendo erro de leitura vira caso negativo. Vem pelo espelho (só `select`, com pseudônimos), como os `bot_casos`.
- **Nota do código**: o mesmo `tipo`; a mesma reserva-alvo (de quem); dia, sentido, quantidade e ponto iguais aos `args`
  confirmados; as funções de conferência de `assistentePuro.ts` (proposta de nova reserva, proposta de mudança) passam;
  o preço nunca vem do modelo.
- **Harness** `assistir.ts`: o mesmo desvio de `fetch` do `atender.ts`, com o mesmo formato de pedido e resposta. O
  respondente usa o mesmo brief §4.1, e o juiz um brief irmão com os critérios acima.
- **Bloqueio conhecido**: o núcleo do `assistente` precisa ser importável sem subir o `Deno.serve`. Se o scout (P11)
  confirmar que não é, isso é um PR à parte em `supabase/functions/`, com issue própria. Este projeto não mexe lá.

## 11. O que NÃO substitui (e como cobrir de graça)

| Não cobre | Por quê | Cobertura sem custo |
|---|---|---|
| RLS, grants, `security definer`, `fn_has_role` | o simulador usa um espelho sem permissões | job `banco` do CI (Postgres local com as migrações) + testes SQL de papel (`anon`/`authenticated`) por tabela nova |
| Transação e idempotência reais (`rpc_create_reservation`, `wa_message_id`) | o stub não grava | teste no job `banco`: duas chamadas com o mesmo `wa_message_id` = 1 reserva; cancelamento = `UPDATE` |
| Lotação real | o stub dá 15 vagas | família `mut_lotado` (§5) + teste SQL de `fn_vagas_para_o_bot` |
| Chatwoot/WhatsApp (assinatura, payload, entrega) | não há rede | testes Deno de `_shared` (já existem) + roteiro de 10 mensagens no número de teste (#828), feito pelo dono no celular |
| O modelo de produção | o subagente é um substituto | calibração (§6.4) + canário depois do deploy: `rpc_arion_qualidade` 3 dias antes × 3 dias depois (só leitura, US$ 0) |
| Aparelho real (voz/Siri, notificação, telas de 320–430 px) | não há aparelho | Playwright e2e com viewport móvel (CI) + checklist curto do dono no celular |
| Latência e custo de produção | o simulador não mede | `ia_custos` e o cartão "Qualidade do Arion" |

## 12. Plano de implementação (para o `builder`)

Cada passo é um commit pequeno no branch da issue, com teste quando houver lógica. Nada em `supabase/functions` nem em
`frontend` (exceto onde o passo diz "PR à parte").

| Passo | Quem | O que | Prova |
|---|---|---|---|
| P0 | scout | Medir: pedidos por caso (contar chaves por caso numa rodada completa antiga), voltas encadeadas máximas, tempo do `atender.ts` com tudo guardado nos 1.469, tamanho real dos lotes; confirmar o caminho dos transcripts dos subagentes (`~/.claude/projects/<proj>/<sessão>/subagents/agent-*.jsonl`) e o formato dos `tool_use` dentro deles | troca as estimativas do §9 por números |
| P1 | builder | `atender.ts`: o cabeçalho do `.pedido.txt` ganha `MODELO: haiku|sonnet` e `REP: n`. **A chave não muda** (vem do `corpo`): as respostas guardadas continuam valendo | `deno test scripts/simulador` verde; um pedido antigo continua casando com a resposta |
| P2 | builder | `avaliarPura.ts`: `assinatura()`, `diferentes()` por assinatura, `mcnemarExato()`, `wilson()`, `bootstrapDif()`, `kappa()`, `gate()` (G1–G7 → `{aprovada, itens, aviso}`); testes com números de livro (McNemar b=0,c=5 → p=1; b=5,c=0 → p=0,03125; Wilson 0/1469 → teto ≈ 0,26%) | as contas certas |
| P3 | builder | `lotes.ts` (`montar`, `gravar`) com os formatos do §3.1; testes com pedidos inventados: lote estável pelo hash, linha inválida descartada, primeira resposta vence, saída parcial aproveitada | idempotência e fronteira de confiança |
| P4 | builder | `avaliar.ts --rodada`: `estado.json` + trava, imprime `LOTE …`, chama o `montar`, repetições por assinatura, `--relatorio`, `relatorio.json`/`.md`, `codigo`, saídas 0/1/2. Mantém `--base`/`--sem-base`/`--licao` | uma rodada `--max 20` vai até o fim, parando e retomando no meio |
| P5 | builder | `auditar-vazamento.ts`: lê os transcripts dos subagentes da janela da rodada e procura, nos `tool_use` (Read/Bash/Grep/Glob), caminhos com `espelho`, `bot_casos`, `passageiro-`, `relatorios`, `rodadas/*/juiz` (para o respondente), `scripts/`, `supabase/`; teste com um transcript inventado | G6 |
| P6 | builder | `juiz.ts`: dossiês cegos (hash, ordem embaralhada com semente), `montar`/`gravar`, checagem de prova literal, cache por hash do dossiê, concordância/κ, lista de desacordos para o Opus | G5; teste: prova inventada é anulada |
| P7 | builder | `variantes.ts` + `invariante.ts`: famílias `mut_*` do §5 (determinísticas), checagem de nome do perfil, relação metamórfica; `atender.ts` lê `SIM_VARIANTES=<arquivo>` e injeta os casos sintéticos (o scout confirma antes quais tabelas o `simularAtendimento` lê para a conversa); testes em `simulador.test.ts` | as variantes rodam pareadas |
| P8 | builder | Lotes do gerador (§4.3) + `fatosPreservados()` + amostra estratificada de 300 com semente; testes de descarte | paráfrase e áudio sem fato inventado |
| P9 | builder | `calibrar.ts`: o espelho traz `bot_avaliacoes` das rodadas `atendente-*` (só `select`, plano do `atualizar-espelho.ts`); conjunto fixo de 150; concordância com a produção e Haiku×Sonnet | G7 e a regra de triagem (§7) medidas |
| P10 | builder | Replay de lição pelo mesmo caminho (§10.1): lotes, assinatura no `decidirReplay`, juiz nos `licaoVista` | replay 100% sem custo extra |
| P11 | scout | O núcleo do `assistente` é importável sem `Deno.serve`? Quais colunas ligam fala e proposta? | decide se o §10.2 precisa de PR à parte |
| P12 | builder | README do simulador: troca o brief antigo pelos §4.1/§4.2/§4.3 e apaga o `brief-noar.md` do uso (D1/D2); `docs/regras/bot.md` "Avaliação gratuita" aponta para este documento e para o gate | o processo escrito bate com o código |
| P13 | Claude principal | **Teste A/A**: `main` contra ela mesma com `--rep` diferente como "nova". Esperado: `erro_novo = 0`. O número de divergentes é o piso de ruído e calibra o orçamento de repetições | mede o falso alarme do gate antes de usar em PR |
| P14 | Claude principal | Primeira rodada real: PR #844 contra `origin/main`, triagem Haiku + confirmação Sonnet; a linha do gate vai no PR | o método substitui a rodada paga na prática |

Ordem: P0 → P1/P2/P3 (em paralelo) → P4 → P5/P6 (em paralelo) → P13 → P7/P8/P9 → P10 → P11/P12 → P14. A partir do P4 já
existe um gate utilizável (G1–G3). Os passos seguintes acrescentam G4–G7.
