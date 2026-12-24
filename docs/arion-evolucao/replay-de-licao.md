# Replay gratuito de lição (plano 4.4)

Mede uma lição candidata no simulador, sem API paga: a MESMA árvore de código roda os casos reais (`bot_casos`) sem a lição e com
ela; as respostas do modelo vêm de subagentes Haiku (ou de leituras já guardadas). Só `aprovado` libera lição crítica.

## Resultado (o que cada veredito significa)

| veredito | saída | libera? | quando |
|---|---|---|---|
| `aprovado` | 0 | **sim** | lição chegou ao pedido do modelo em pelo menos 1 caso, e nenhum caso piorou depois de 5 repetições |
| `erro_novo` | 1 | não (reprovado) | em algum caso a versão com a lição erra mais vezes que a sem ela (`errado`/`faltou`/`falha`) |
| `incompleto` | 2 | não | faltam respostas (`PENDENTE <arquivo>`) ou repetições |
| `sem_efeito_no_simulador` | 3 | **não** | caderno ausente (`caderno_indisponivel`), nenhum caso rodou, ou a lição não apareceu em nenhum pedido (`licao_nao_chegou_ao_pedido`: nenhum caso tocou o assunto dela) |

Caderno ausente nunca passa calado: sem `rpc_caderno_do_atendente` no espelho, `atender.ts` imprime `CADERNO_INDISPONIVEL` e sai com 3.

## Passo a passo (sem custo, sem chave)

1. **Espelho** (só `select` pelo MCP, de preferência à noite): `deno run -A scripts/simulador/atualizar-espelho.ts plano`, `execute_sql`
   de cada `.sql`, `importar <saida>` (README do simulador, passo 1).
2. **Caderno** (obrigatório no replay): `deno run -A scripts/simulador/atualizar-espelho.ts rpcs --caderno`, `execute_sql` em
   `~/.simulador/sql/rpc-*.sql`, `importar <saida>`. Confira `_rpc.json` com a chave `rpc_caderno_do_atendente|{}`.
3. **Lição** em `~/.simulador/licoes/<id>.json` (fora do repo): `{"id","kind","title","content"}` (select da `bot_learnings` pelo MCP).
4. **Rodar** (use `--so` com casos cujo assunto é o da lição, mais alguns de regressão; `--max N` só para teste):
   `deno run -A scripts/simulador/avaliar.ts --licao ~/.simulador/licoes/<id>.json [--so id,id] [--max N]`
5. A cada `PENDENTE <arquivo>`: subagentes Haiku respondem os `*.pedido.txt` (brief do README: `instrucoes-<hash>.txt` + pedido,
   sem gabarito, espelho nem código) gravando `<chave>.resposta.json`. Repita o passo 4 até sair 0, 1 ou 3 (2 = ainda falta).
6. O relatório fica em `~/.simulador/relatorios/licao-<id>.json` (só quando não é `incompleto`).

## Contrato para o registro (migração é de outro passo)

`licao-<id>.json` é o objeto `Replay` (`scripts/simulador/replayPuro.ts`), pronto para ser `p_replay` de `fn_licao_registrar_replay`:
`{veredito, base_sha, rodada, casos, erros_base, erros_nova, rep, em, codigo, motivo?}`. `codigo` é o **código do relatório**: sha256
(64 hex) de lição (id, kind, título, texto) + ids dos casos + versão (`git rev-parse --short HEAD` + hash do `git diff HEAD` de
`supabase/functions` e `scripts/simulador`, vazio se limpa). Não depende do resultado: mesma lição, casos e código = mesmo `codigo`.
A migração 205 (`fn_licao_registrar_replay`) exige `codigo` (64 hex minúsculos), guarda `motivo` e aceita `rep` de 0 a 5 (sem caso diferente não há repetição). Só `aprovado` libera; o replay fica preso ao texto (md5) e sobrevive ao reteste offline do mesmo texto. LIMITE: o banco confere só o formato do `codigo`; quem o calcula é o simulador (lição + casos + versão do código).

## Notas

- A lição entra pelo caderno simulado (`rpc_caderno_do_atendente` + a lição extra, sem duplicar a mesma id) e como `ativa` em
  `bot_learnings`. O caderno só mostra a lição se ela for relevante ao assunto da conversa (`licoesRelevantes`), por isso o
  critério "chegou ao pedido" em vez do hash das instruções (a lição vai no bloco por turno, não no fixo).
- Base e nova usam as mesmas chaves de resposta quando o pedido é igual: só os turnos que a lição muda precisam de resposta nova.
- Teste sem rede: `deno test --allow-env --allow-read scripts/simulador` (`replayPuro.test.ts`).

## Gravar o replay em produção (decisão do dono, 23/12)

O agente **não** grava em produção. O dono cola o relatório na tela; o servidor grava com `fn_licao_registrar_replay` (só `service_role`).

1. Rode o replay (passos acima) até sair `0` (aprovado). O relatório fica em `~/.simulador/relatorios/licao-<id>.json`.
2. No app: **Sistema > Bot > Aprendizado**, ache a lição crítica pelo título (o botão só aparece para admin e só em lição de risco crítico).
3. Toque em **Colar relatório do replay**, cole o conteúdo **inteiro** do arquivo (de `{` até `}`) e toque em **Enviar relatório**.
4. A tela mostra o veredito que o **banco** gravou (não o que veio no texto) e a lista é relida. Só `aprovado` libera a lição crítica; o replay
   fica preso ao texto da lição (md5). Se editar o texto, repita o replay.
5. Erro de formato, relatório maior que 256 KB ou recusa do banco aparecem em português no próprio campo, que continua aberto com o texto colado.
   Outro veredito (`erro_novo`, `incompleto`, `sem_efeito_no_simulador`) é gravado, mas **não libera**; `motivo` (ex.: `caderno_indisponivel`) é explicado na tela.

Servidor: modo `registrar_replay` da Edge Function `assistente` (`{licao_id, relatorio}`), só admin (403 para os outros), ator = sessão verificada
(o corpo nunca traz ator). Módulo puro `supabase/functions/_shared/replayDaLicao.ts` (testado em Deno): relatório = objeto, até 256 KB, só os 10
campos do contrato, tipos e faixas conferidos antes de chamar o banco.

**O que o banco revalida** (migração 205): os 9 campos obrigatórios, veredito entre os 4 conhecidos, contagens numéricas >= 0, `rep` de 0 a 5,
`codigo` = 64 hex minúsculos, `aprovado` exige `casos > 0` e `erros_nova <= erros_base`, e a lição existir. **O que ninguém revalida:** se o
relatório veio de uma rodada real do simulador. `codigo` é só formato, então um admin poderia colar um "aprovado" inventado; aceito porque quem cola
é o dono, e cada registro gera o evento `assistente_replay_registrado` (ator, lição, veredito) no log da função.
