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

O agente **não** grava em produção (`fn_licao_registrar_replay` fica para o dono). Passo a passo:

1. Rode o replay (passos acima) até sair `0` (aprovado). Abra `~/.simulador/relatorios/licao-<id>.json`.
2. Copie o campo `codigo` (64 caracteres hexadecimais) e confira `veredito`, `casos` e `rep`.
3. No app, abra a tela de lições (Sistema), escolha a lição pelo título e cole o código no campo do replay; confirme o veredito mostrado.
4. Só `aprovado` libera a lição crítica; o replay fica preso ao texto da lição (md5). Se editar o texto, repita o replay.
5. Qualquer outro veredito (`erro_novo`, `incompleto`, `sem_efeito_no_simulador`): não cole; a lição continua bloqueada.
