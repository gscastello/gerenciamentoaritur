# Avaliação com Claude: rodada 2 do atendente (parcial, parada pelo limite)

Refs #841. Mesmo método da rodada 1 (`avaliacao-rodada-1.md`). Os respondentes são subagentes do Claude Code
(`general-purpose` com Haiku para lotes haiku e `builder` para lotes sonnet), sem API paga e sem gravar em banco. Ids com 8
caracteres, sem dados de passageiro.

**Esta rodada mede regressão (nova contra base), não acerto absoluto.** O respondente é um subagente, não o modelo de
produção. Um "certo" aqui não prova que o atendente acerta no ar; prova só que a mudança não piorou o caso.

## Conclusão

**Não publicar o atendente ainda.** O motivo não é um erro novo confirmado: a rodada não terminou.

1. A rodada 2 começou na versão `aae89d8`, fixada antes que o HEAD da branch andasse. O limite de 5 h do plano a cortou com
   89 de 120 casos terminados. Depois disso entraram na branch mudanças que alteram o atendente: 131eef4 e 585eebe (cidade
   da Volta pelas pistas e pergunta ao cliente), d8c29ff (comunicação) e a porta de cruzamento. Com isso, a `aae89d8` não é
   mais a versão a publicar, e o resultado parcial abaixo vale só como indício.
2. No parcial há **1 candidato a erro novo** sem confirmação: 0778ec58. Na base o caso dá certo; na nova dá errado (Ida
   com bairro "Cohatrac" em vez de "Cohatrac V"). O controle A/A mostrou cerca de 1 falso alarme a cada 30 casos com 5
   repetições, então esse caso precisa das 5 repetições antes de ser chamado de erro.
3. O Agendado (`simular.ts`, sem IA) já tinha dado **0 erro novo em 1.469** depois de d857bda. Isso foi medido pelo
   coordenador e não foi refeito aqui.

O que dá para publicar sem essa rodada: nada do atendente. A correção de `datasEscritas` (d857bda), que o Agendado também
usa, tem o resultado determinístico acima (0 erro novo em 1.469). Publicá-la sozinha é decisão do dono, separada do
atendente.

## Cobertura alcançada (exata)

| Parte | Versão nova | Casos | Repetições | Situação |
|---|---|---|---|---|
| Rodada 2 do atendente (`r2`) | aae89d8 | 120 escolhidos; **89 terminados nas duas versões (6,1% de 1.469)**; 31 em andamento | só rep 0 | parada pelo limite; versão superada |
| Rodada no HEAD final | ced42aa (worktree fixada) | 0 | — | não iniciada |
| Amostra estratificada | — | 0 | — | não iniciada |
| 16 correções de 21/12 sem caso e 24 casos de correção nunca avaliados (`erros-que-voltam.md`) | — | 0 | — | não iniciados |

Composição dos 120 casos da `r2`:

- **20** em que `datasEscritas` dá resultado diferente entre base e `aae89d8`;
- **22** com encomenda no gabarito;
- **82** em que o cliente escreve "outra/outro", o gatilho da conferência 30ae014;
- com sobreposição entre os grupos, o total é 120.

Confirmação conferida e preço nulo não têm marcador próprio no gabarito e entram só por esses casos.

## Gate

| Gate | Resultado |
|---|---|
| G1 cobertura | **FALHOU**: 89/120 terminados na `r2`, rodada no HEAD final não iniciada |
| G2 erro novo | não decidido: 1 candidato (0778ec58) sem as 5 repetições |
| G3 piora global | parcial: ruim base 27 → nova 28 (89 casos; certo 39 → 38, errado 8 → 9, faltou 19 → 19, pendente 23 → 23) |
| G4 variantes | não medido |
| G5 juiz | não medido |
| G6 vazamento | 3 lotes com acesso proibido real nas rodadas 1 e controle (Grep na pasta `modelo` ou nas instruções, leitura de saída de ferramenta). As respostas desses lotes foram para a quarentena (`~/.simulador/modelo-quarentena-g6`, 17 respostas) e serão refeitas. Os demais acusados são só programas sem acesso a dado de fora do lote (`echo`, `wc`, leitura da própria saída). Esses foram registrados, sem invalidar o lote. O auditor da `r2` não rodou depois do corte |
| G7 calibração | não medido |

**Status: INCOMPLETA** (não aprova).

## Fidelidade do respondente (o que foi feito)

- Num lote de 40 pedidos, o Haiku esgota o contexto e às vezes responde de memória depois do resumo da conversa. Duas
  vezes o próprio respondente avisou. Essas linhas (9 em `r-69e0`, 3 em `r-595c`) foram tiradas antes do `gravar` e
  respondidas de novo; o original ficou em `.original`.
- Linha com erro de comportamento (inventar regra, pular uma pergunta) **não** foi tirada: é o tipo de erro que o modelo
  também comete, e ele cai igual nas duas versões quando o pedido é o mesmo.
- Uma linha com JSON inválido foi recusada pelo `gravar` e pedida de novo, como previsto.
- O brief ganhou a regra "nunca responda de memória; se a conversa foi resumida, releia o pedido".

## Como retomar (depois do reset do limite)

O estado está em `~/.simulador/rodadas/RETOMADA-rodada-1.txt`. As respostas já gravadas são reaproveitadas pela chave, que
usa o mesmo prompt.

1. Montar a `r3` na versão fixada `~/.simulador/nova-ced42aa` contra 12884fd. Casos tocados primeiro: cidade da Volta sem
   cidade dita, pergunta ao cliente, datas, encomenda, comunicação, preço nulo. Depois os 16 + 24 casos de
   `erros-que-voltam.md`. Por último a amostra estratificada.
2. Repetir `ciclo.sh` com um subagente por `LOTE` até a saída 0, 1 ou 3. Depois as 5 repetições dos divergentes, o
   `auditar-vazamento.ts --rodada r3` e o `calibrar.ts`.
3. Cada volta custa cerca de 0,7 a 1 milhão de tokens de subagente; a `r2` precisou de 16 voltas e não terminou. Para
   caber numa janela de 5 h, a `r3` deve começar pelos casos tocados (cerca de 100) e deixar a amostra para outra janela.
