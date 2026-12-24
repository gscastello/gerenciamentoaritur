# Avaliação com Claude: rodada 1 (resultado)

Refs #841. Método: `docs/arion-evolucao/avaliacao-com-claude.md`. Sem API paga: os respondentes são subagentes do Claude
Code (Haiku para pedidos `haiku`, Sonnet para pedidos `sonnet`). Nada foi gravado em banco. Ids de caso com 8 caracteres;
nenhum dado de passageiro aqui.

- **Base**: `12884fd` (no ar).
- **Nova**: `9886fc0`, fixada numa worktree solta (`~/.simulador/nova-9886fc0`). O HEAD da branch mudou três vezes durante a
  rodada (outra sessão comitando), então a nova foi congelada nesse commit. Ela contém 5ade648 (datas), a confirmação
  conferida, o preço nulo "valor a confirmar", a encomenda trocada, a fila/agrupamento (desligada) e a retomada (9886fc0).
- **Prompt fixo**: igual nas duas versões (`instrucoes-828689bea350`). Por isso, pedido igual tem a mesma chave e a mesma
  resposta. A diferença só aparece onde o código muda o resultado de uma ferramenta ou o contexto do turno.

## Conclusão

**Não publicar.** Há **1 erro novo determinístico no Agendado**, causado por 5ade648 (`datasEscritas`). A regra é zero
erro novo, e esse erro não depende de amostragem: a mesma leitura dá o mesmo erro sempre.

| Caso | Base | Nova | Causa |
|---|---|---|---|
| b18a7bc6 | certo | **errado**: lançaria uma Volta em 12/01/2027 que não foi pedida | "ida … dia 26/12 à tarde e a volta domingo à tarde": a nova lê o "12" de "26/12" como outro dia da lista ("dia 23 e 27") e gera 2027-01-12 |
| 548b60f7 | certo | pendente (perde autonomia, não é erro) | "rua 1º de Maio" (nome de rua) lido como a data 01/05 |

Prova direta na função pura, sem simulador: `datasEscritas` na nova devolve `["2026-12-20","2026-12-26","2027-01-12"]`
para a primeira frase e `["2027-05-01"]` para a segunda. Na base, devolve `["2026-12-20","2026-12-26"]` e `[]`.

**Correção mínima sugerida** (não feita aqui, porque é código de produção):

1. Em `diasNumerados`/`datasEscritas`, o número logo depois de `/` faz parte de `dd/mm`, nunca é outro dia da lista.
2. "N de <mês>" logo depois de "rua", "avenida", "travessa" ou "praça" é nome de logradouro, não data.

Cada correção precisa de um teste com a frase do caso. Depois, basta rodar de novo o `simular.ts` nas duas versões:
custa zero e cobre os 1.469 casos.

Das outras mudanças do atendente, a amostra concluída não mostra piora (abaixo), mas a cobertura não basta para aprovar.

## Cobertura alcançada (exata)

| Parte | Casos | Repetições | Situação |
|---|---|---|---|
| Agendado (`simular.ts`, leitura guardada ou ideal, sem IA) | **1.469 / 1.469 (100%)** nas duas versões | determinístico (repetir dá o mesmo) | completo |
| Controle A/A (`c1`, base × base com rep 50+) | 30 / 1.469 (2,0%) | rep 0 + **5 repetições** nos 7 divergentes | completo |
| Rodada real do atendente (`r1`) | 125 escolhidos; **96 terminados nas duas versões (6,5% de 1.469)**; 29 ainda em andamento (28 do grupo datas, 1 de encomenda) | só rep 0 (as repetições começam quando o rep 0 fecha) | parcial |
| Amostra estratificada do corpus | 0 | — | não iniciada (orçamento) |

Composição dos 125 casos da `r1`: os 30 do controle, os **74 casos em que `datasEscritas` muda de resultado** entre base e
nova (achados rodando a função pura nas mensagens dos 1.469 casos) e os **22 casos com encomenda** no gabarito (há 1
sobreposição). Confirmação conferida, preço nulo e retomada não têm marcador próprio no gabarito: entram só pelos casos
acima. A conferência da véspera e o teto do agrupamento estão desligados por padrão e não foram ligados nesta rodada.

## Gate

| Gate | Resultado |
|---|---|
| G1 cobertura | **FALHOU**: atendente com 96/1.469 terminados (Agendado 1.469/1.469) |
| G2 erro novo | **FALHOU**: Agendado b18a7bc6 (determinístico). No atendente, 0 entre os 96 terminados (sem repetições ainda) |
| G3 piora global | ok no parcial: ruim base 27 → nova 26 (96 casos); Agendado errado 12 → 13, faltou 6 → 6 |
| G4 variantes | não medido |
| G5 juiz | não medido |
| G6 vazamento | **1 acesso proibido real**: um respondente da `c1` usou Grep na pasta `modelo` e viu trechos de outros pedidos. O `auditar-vazamento.ts` não pegou esse caso (ver "Bugs do método") |
| G7 calibração | não medido (`calibrar.ts` não existe) |

**Status: REPROVADA** (G2), com G1 incompleto.

### Atendente: rodada real parcial (96 casos terminados nas duas versões, rep 0)

| | certo | pendente | faltou | errado | ruim |
|---|---|---|---|---|---|
| base | 46 | 23 | 17 | 10 | 27 |
| nova | 48 | 22 | 17 | 9 | 26 |

Os 2 divergentes por assinatura são melhorias da nova:

- 6292ec26 (controle): pendente/faltou → certo.
- d86efde0 (datas): base errado ("lançaria Ida 22/12 que não foi pedida") → nova certo.

Nenhum caso piorou. Isso vale como indício, não como aprovação: são 96 casos, sem repetições, e o controle mostra que o
ruído é alto (abaixo).

## Ruído (controle A/A, `c1`)

- 30 casos com a mesma versão nos dois lados: **7 divergentes (23%)** no rep 0, e `ruim` foi de 9 para 6 só por
  amostragem.
- Depois de 5 repetições, sobrou **1 falso erro novo** (5111e49d: base 0 ruins, "nova" 1 ruim em 5). Com 5 repetições, o
  gate dá falso alarme em cerca de 1 caso a cada 30 com o respondente Haiku. Um erro novo isolado no atendente precisa do
  desempate de 10 repetições (§6.2, depende do OK do dono) ou de uma leitura manual antes de reprovar.
- Esse ruído está **subestimado**: até o commit 4f9727f, as repetições da mesma conversa caíam no mesmo lote, e o
  subagente copiava a resposta (nos divergentes, os ruins de base e "nova" saíram idênticos: 5/5, 0/0, 3/3). As
  repetições da `c1` feitas antes da correção não são independentes.

## Bugs do método achados nesta rodada

| # | Bug | Efeito | Situação |
|---|---|---|---|
| M1 | O `scout` (Haiku) recusa escrever a saída (é agente só de leitura) | os lotes Haiku não rodam | corrigido no brief §4.1 e no README: `general-purpose` com `model: haiku` (o mesmo modelo). O §4.1 do método deve dizer isso |
| M2 | `cat` de 10 pedidos não mostra qual arquivo é qual | chave e resposta podem cruzar sem o `gravar` perceber | brief trocado para `tail -n +1` (mostra `==> arquivo <==`) a partir da metade da `c1` |
| M3 | Repetições irmãs (o mesmo pedido com outro REP) no mesmo lote | o subagente copia a resposta, a repetição deixa de ser amostra | **corrigido com teste** em `lotesPuro.ts` (camadas por `irmaoDoPedido`), commit 4f9727f |
| M4 | `auditar-vazamento.ts` acusa o `tail` do brief novo e o `cd` para a pasta do próprio lote; não acusa Grep na pasta `modelo` | G6 com 579/315 falsos positivos e 1 falso negativo | corrigido com teste em `vazamentoPuro.ts`: `tail`/`head` permitidos, `cd` para a pasta do lote não acusa, Grep/Glob, coringa em `modelo/` e pedido fora do manifesto acusam |
| M5 | O placar do `atender.ts` conta caso "esperando resposta" como `pendente` | o placar parcial mistura espera com pendência real | corrigido: `atender.ts` usa `aguardando` (placar e relatório); `pendente` é só o resultado real da prova |
| M6 | O HEAD da worktree muda durante a rodada | base e nova de commits diferentes no meio da rodada | corrigido com teste (`conferirSha`): `nova_sha`/`base_sha` gravados na 1ª execução; outro SHA sai com código 5 sem `--retomar-com-outro-sha` |
| M7 | Custo real | ~150 mil tokens por lote só de partida (instruções + contexto), ~300 mil num lote de 40 | 1.469 casos × 2 versões não cabem numa janela de 5 h do plano. O caminho barato é este: Agendado e regras puras pelo `simular.ts` (custo zero, 100%); atendente só nos casos que o diff alcança |

## Custo desta rodada

- `c1`: 68 lotes, 900 respostas gravadas.
- `r1`: 46 lotes, 979 respostas gravadas.
- No total, cerca de 114 subagentes (cerca de 25 milhões de tokens de subagente, contando ~220 mil por lote). O limite de
  5 h do plano cortou duas vezes. Nas duas, o `gravar` aproveitou a saída parcial (30 de 40 e 20 de 33 linhas).

## Como retomar

Estado em `~/.simulador/rodadas/RETOMADA-rodada-1.txt`. Os lotes são idempotentes:

```bash
RAIZ_AV=~/.simulador/nova-9886fc0 ciclo.sh r1 --base 12884fd --so $(cat ~/.simulador/rodadas/r1-conjunto.txt)
# saída 2 -> um subagente por "LOTE" (haiku: general-purpose + model haiku; sonnet: builder), depois rodar de novo
```

Faltam: 2 lotes do rep 0 (`r-616cbb786f42` com 31 pedidos Haiku e `r-363ae494f295` com 2 Sonnet), mais as voltas
seguintes dos 29 casos em andamento; depois as repetições dos divergentes, a amostra, o juiz (G5) e as variantes (G4).
**Antes disso, corrigir `datasEscritas`.** Sem a correção, o resultado já está decidido pelo Agendado.

## Rodada 1b (correção de `datasEscritas`)

Refs #841. Corrigidas só as duas causas, em `pedidoDoCliente.ts` (`datasEscritas` e `diasNumerados`):

1. `dd/mm` e `dd/mm/aaaa` já lidos são tirados do texto antes da leitura por palavras: o número depois da "/" nunca é outro
   dia (b18a7bc6: some a data extra 2027-01-12).
2. "N de <mês>" logo depois de rua, avenida, av, travessa, praça, alameda ou rodovia (também com "nº") é logradouro, não
   data (548b60f7).

Testes de regressão com as duas frases em `pedidoDoClienteDatas.test.ts`. `deno test --allow-read _shared`: 1030 ok, 0
falhas. `deno check` de todos os `index.ts`: sem erro. `deno test -A _shared _e2e`: 1093 ok, 1 falha
(`comunicacaoCorpus.test.ts`, "mudar a data gravada tem de ser pego": 261 x 263), que falha igual **sem** esta correção
(não é causada por ela; fica para quem cuida do corpus).

Avaliação determinística do Agendado (`simular.ts`, leitura guardada ou ideal, sem IA, custo zero), base 12884fd contra o
código corrigido:

| | casos | certo | pendente | errado | faltou |
|---|---|---|---|---|---|
| base 12884fd | 1.469 | 1.331 | 120 | 12 | 6 |
| corrigida | 1.469 | 1.331 | 120 | 12 | 6 |

Caso a caso: **0 diferenças** (nenhum piorou, nenhum melhorou). **Erro novo no Agendado: 0. G2 do Agendado passa.**
O atendente conversacional (G1/G4/G5/G6/G7) segue como na rodada 1; este passo não o mediu.
