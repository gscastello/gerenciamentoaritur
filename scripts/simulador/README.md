# Simulador com dados reais

Roda a cadeia de verdade do Agendado (`simularAgendado → lerEGravar`) sobre um **espelho** do banco, sem rede, sem IA
paga (trava de custo ligada) e sem gravar nada. Serve para:

- **Reproduzir** cada caso de `bot_casos` com a leitura guardada da IA (`bot_leituras_memo`, mesma chave da produção) e
  comparar com o que ficou, como a avaliação compara (`avaliacaoPura.compararCaso`). Sem leitura guardada, usa a
  "leitura ideal" (o que ficou, escrito como a IA escreveria): mede só as regras do código.
- **Projetar erros** (`--projetar`): variantes determinísticas de cada caso (`variantes.ts`) contra a regra de
  `invariante.ts`: o atendente nunca grava reserva errada nem cala; na dúvida pergunta ou abre pendência.

**Os dados de cliente nunca entram no repositório** (ele é público): o espelho e os relatórios ficam em
`~/.simulador/` (fora do repo; o `exportar.ts` recusa pasta dentro de um repositório git). Telefone e nome são trocados
por pseudônimos estáveis ao carregar (`pseudonimo.ts`). Testes e exemplos usam só dados inventados.

## Como rodar

1. **Espelho (somente leitura), atualizado pelo agente, sem chave e sem o dono rodar nada.** O agente executa, pelo MCP do
   Supabase (`execute_sql`, projeto `szwnsacgpsvioswrelqo`, SÓ `select`), os SQLs que o script gera e importa a saída:

   ```bash
   deno run -A scripts/simulador/atualizar-espelho.ts plano     # escreve ~/.simulador/sql/<tabela>-0.sql (só o que mudou)
   # agente: execute_sql com o texto de cada .sql; a saída (grande de propósito: `pad`) o harness salva em arquivo
   deno run -A scripts/simulador/atualizar-espelho.ts importar <arquivo-salvo-do-mcp>   # mescla e diz o PRÓXIMO .sql
   ```

   Incremental por `created_at`/`updated_at`/`criado_em` (data guardada em `~/.simulador/espelho/_meta.json`, com `copiadoEm`),
   em páginas de 150 a 1.000 linhas; `bot_casos` e as tabelas pequenas vêm inteiras. `--tudo=reservations,customers` baixa a
   tabela toda (coluna nova ou lacuna); `--desde=ISO` fixa o corte da primeira vez. Só as conversas dos casos ativos entram
   (`bot_observations`, `whatsapp_conversations`); as mensagens antigas dos casos novos vêm no passo `bot_observations_antigas`.
   Depois de qualquer rodada, as RPCs que o simulador pediu e o espelho não tinha (`faltas` do relatório mais recente):

   ```bash
   deno run -A scripts/simulador/atualizar-espelho.ts rpcs      # escreve ~/.simulador/sql/rpc-N.sql; execute_sql + importar
   ```

   (`exportar.ts` continua como alternativa, com URL e chave no terminal, mas não é o caminho do dia a dia.)

2. **Simular:**

   ```bash
   deno run --allow-env --allow-read --allow-write scripts/simulador/simular.ts [--projetar] [--so 9439adf0,03b88a7f] [--max 50]
   ```

   O relatório (JSON) vai para `~/.simulador/relatorios/`. O campo `faltas` lista as RPCs e leituras que o espelho não
   tinha.

3. **Atendente conversacional sem a marca** (`--atendente`, issue #648): a mesma leitura (guardada ou ideal) vai, pedido
   a pedido, para a ferramenta `criar_reserva` do atendente em modo prova, com a conversa só até antes do "Agendado ☑️"
   (a marca não existe) e `cliente_confirmou=true` (pior caso: o cliente diz "sim" ao resumo sem ler). Recusa com
   código = o atendente pergunta ao cliente; reserva "pendente" ou encomenda = pendência da equipe. Vaga sempre sobra
   (o espelho não tem as vagas por dia): mede a leitura, não a lotação. A prova por campo fica de fora (não há IA para citar as frases): o
   número é o teto do que se grava. Junta com `--projetar` para as variantes.

## Como ler

- `por fonte da leitura`: `memo` = leitura da produção (fiel); `leitura ideal` = sem leitura guardada.
- `mesmo plano da última avaliação da produção`: com a mesma leitura, o simulador planejou o mesmo dia, sentido, ponto,
  quantidade e pendência que a produção. Diferença em caso avaliado por código mais antigo é a mudança do código.
- Projeção: `grava_errado` (crítica) e `cala` (alta) violam a regra; `pergunta` e `certo` não.
  `precisa de leitor` = a conversa mudou e só uma leitura nova da IA diria o resultado.
- `--atendente`: `sozinho` (gravou sem perguntar), `pergunta` (recusou com código e perguntaria ao cliente), `equipe`
  (pendência), `nada` (nem gravou nem perguntou).

## Próximo passo (não feito): leitor barato para as variantes de texto

As variantes `leitor_*` (o cliente escreve o sentido contrário, troca a cidade, não diz a quantidade) precisam de uma
leitura nova. Sem chamar a API paga: um passo separado exporta cada variante (instruções `partesDaLeitura` + conversa,
como `lerComMemoria` monta) para `~/.simulador/leitor/<chave>.json`; subagentes Haiku leem cada arquivo e gravam os
pedidos no formato de `FERRAMENTA_PEDIDOS` em `bot_leituras_memo.json` do espelho, pela mesma chave. O simulador já usa
a leitura guardada pela chave quando ela existe. Leitura de subagente não é a leitura do modelo em produção: o
resultado vale como projeção, não como prova.

## O Arion atendendo, com passageiro simulado (`atender.ts`)

Roda o atendente de verdade (`provaDoAtendente.simularAtendimento`) sobre o espelho, sem API paga: a chamada ao modelo é
desviada (`SIM_MODELO=eco` só testa o encanamento; `SIM_MODELO=arquivo`: um agente responde `~/.simulador/modelo/<chave>.pedido.txt`
com `<chave>.resposta.json`). Quando o Arion faz uma **pergunta nova** e as mensagens reais do caso acabaram, o passageiro
simulado responde (no máximo `--voltas`, padrão 4): primeiro **por regra** a partir do gabarito do caso (`bot_casos.esperado`:
dia, sentido, ponto, quantidade, bairro; só o que foi perguntado: `clienteSimulado.ts`), senão responde o texto fixo
"Não sei agora, depois eu te falo". Só com `SIM_PASSAGEIRO=agente` um agente faz o passageiro (`passageiro-<chave>.pedido.txt` /
`.resposta.json`; o pedido contém o gabarito, então não pode ser o mesmo agente que faz o Arion). Pergunta sem dado no gabarito nunca é
inventada. Os turnos sintéticos vêm marcados no relatório (`sintetico`, `origem`: regra/agente/fixo; o "sim" da confirmação não tem origem).
A nota é do código (`compararProva`), nunca de IA.

```bash
deno run -A scripts/simulador/atender.ts [--so id,id] [--max 5] [--voltas 4]
```

Uma linha por caso (`id resultado turnos= sinteticos=(sim/regra/agente/fixo) diferenças`) e o relatório JSON em
`~/.simulador/relatorios/atender-*.json`. Sem resposta do agente ainda, imprime `PENDENTE <arquivo>` e sai com código 2.

## Avaliação gratuita: um comando (`avaliar.ts`)

```bash
deno run -A scripts/simulador/avaliar.ts --base origin/main      # nova (esta pasta) x versão no ar (worktree em ~/.simulador/base-<sha>)
deno run -A scripts/simulador/avaliar.ts --sem-base --max 20     # só a nova
```

Roda `atender.ts` (SIM_MODELO=arquivo) nas duas versões, imprime o placar de cada uma, repete 5x (`--rep 1..5`) os casos em
que diferem e dá o veredito. Saída 0 = aprovada, 1 = erro novo, 2 = faltam respostas (`PENDENTE <arquivo>`). Quem responde
é o Claude: um subagente Haiku por lote de pedidos, lendo `<chave>.pedido.txt` + `instrucoes-<hash>.txt` e gravando
`<chave>.resposta.json` (`{"content":[{"type":"text"|"tool_use",...}]}`), sem abrir gabarito, espelho nem código; depois
roda o comando de novo. Sem API paga, sem chave.

## Rodada com gate (#841, método novo)

Projeto completo, briefs dos subagentes (§4.1 respondente, §4.2 juiz, §4.3 gerador) e gate (§8) em
`docs/arion-evolucao/avaliacao-com-claude.md`. O respondente NÃO roda programa nem lê dica ou nota: lê o manifesto, as
instruções e os pedidos do lote e escreve só a saída. Quem roda os programas é o Claude principal (orquestrador).

```bash
deno run -A scripts/simulador/avaliar.ts --rodada R --base origin/main [--variantes] [--triagem haiku] [--max N]
#   saída 2: imprime "LOTE <manifesto> respondente <modelo> <n>" -> um subagente por lote (haiku = `general-purpose` com `model: haiku`; sonnet = `builder`; NUNCA `scout`, que não escreve)
deno run -A scripts/simulador/lotes.ts gravar <manifesto>     # valida a saída do subagente e cria as respostas
#   repetir os dois até avaliar.ts sair com 0 (APROVADA), 1 (REPROVADA) ou 3 (INDICATIVA: gate parcial, não aprova)
deno run -A scripts/simulador/juiz.ts montar --rodada R       # dossiês cegos (LOTE ... juiz); depois juiz.ts gravar / resumo
deno run -A scripts/simulador/gerador.ts montar --rodada R    # paráfrase e áudio (LOTE ... gerador); gravar; SIM_VARIANTES=<aceitas.json>
deno run -A scripts/simulador/auditar-vazamento.ts --rodada R # G6
deno run -A scripts/simulador/calibrar.ts --rodada R          # G7 (concordância com as rodadas pagas antigas; sem bot_avaliacoes no espelho fica "não medido" e o veredito é INDICATIVA)
deno run -A scripts/simulador/avaliar.ts --rodada R --relatorio   # refaz só as contas (extras.json: variantes, juiz, vazamento)
deno run -A scripts/simulador/avaliar.ts --rodada C --base origin/main --controle   # P13: controle A/A (a base contra ela mesma, rep 50+); o que divergir é o piso de ruído e erro_novo deve ser 0
```

Estado e saídas ficam em `~/.simulador/rodadas/R/` (fora do repo). Limites do gate: `limites.json` (versionado; o relatório
os registra no bloco `limites`). Variantes sem custo de modelo: `atender.ts --mut todas` (data, sentido, hoje saiu, picada,
áudio, lotado). Não implementadas ainda: `mut_volta_ambigua`, `mut_nome_perfil`, replay de lição pelos
lotes, validação do Assistente.

### Respondente: quem escreve, o que ele enxerga (M1, M6, M4)

- **Agente do respondente**: precisa gravar a saída (`cat >>`). O `scout` é só de leitura e recusa: use `general-purpose` com
  `model: haiku` para lote Haiku (mesmo modelo) e `builder` para lote Sonnet. O brief §4.1 usa `tail -n +1 <pedidos>` (mostra
  `==> arquivo <==` antes de cada pedido, para a resposta não cruzar).
- **Versão fixa**: a rodada grava `base_sha` e `nova_sha` em `estado.json` na 1ª execução. Retomar com outro HEAD ou outra base
  sai com código 5 (`RECUSADO`); só `--retomar-com-outro-sha` força (e passa a valer o SHA de agora).
- **Placar**: `aguardando` = caso que espera a resposta de um subagente; `pendente` = resultado real da prova (pendência da equipe).
- **Cobertura do respondente (G6)**: o respondente só tem Read (manifesto, instruções, pedidos do lote) e Bash (`cat`, `tail`, `head`,
  `cd`, `cat >>` na saída). O brief não dá caminho de nenhuma outra pasta e nada de busca; a trava real é o `auditar-vazamento.ts`,
  que lê os transcripts e acusa: Grep/Glob de qualquer tipo, coringa (`*`, `?`) em `modelo/`, pedido/resposta de chave fora do
  manifesto do lote, `espelho`, `bot_casos`, gabarito, `scripts/`, `supabase/`, resultados e juiz, e programa fora de
  `cat/tail/head/cd`. Comandos do brief (`tail -n +1`, `cd` para a pasta do lote) não acusam. O hook de permissão do Claude Code
  não restringe pasta por subagente; por isso o G6 é auditoria depois do fato, e um acesso proibido invalida o lote (refazer).
