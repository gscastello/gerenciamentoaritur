# Erros reais de `bot_correcoes` ainda pendentes (Issue #841)

Continuação da §4 de `auditoria-pendencias.md` ("Reais, sem código que cubra (7)"). Feito em 23/12/2026 **sem acesso ao
banco**: só o repositório e o espelho local (`~/.simulador/espelho`, copiado em 20/12, que não tem `bot_correcoes` nem
`whatsapp_messages`). Por isso o texto da conversa de cada correção não foi lido: as causas abaixo saem do código e
do resumo da auditoria. Ids = 8 primeiros caracteres do uuid; nenhum dado de passageiro aqui.

## Corrigido em código (com teste)

| ids | Erro | Causa | Correção |
|---|---|---|---|
| 6ffc6e98, a14c86c2 | Encomenda da Volta com embarque e desembarque trocados | `lugaresContraOSentido` (`ladoDaRota.ts`) saía cedo para encomenda: o Agendado, o revisor e o Assistente nunca conferiam o lado da rota dos lugares de uma encomenda | A conferência vale também para encomenda (embarque = onde ela está; desembarque = onde entrega). No Agendado, encomenda contra o sentido não lança: vira pendência `conferir` para a equipe (a pergunta "onde você embarca?" não serve para encomenda). No revisor, encomenda futura já trocada vira pendência e nenhuma correção deixa os lugares contra o sentido. Só recusa mais, nunca grava sozinho. Testes: `ladoDaRota.test.ts` e `revisaoPura.test.ts` ("#841 …encomenda…") |

Falta: transformar as duas correções em caso (`rpc_caso_da_correcao`) e rodar a avaliação gratuita para confirmar que
caem em `pendente` (antes: `errado`).

## Documentados (não corrigidos aqui)

### 5daf7ee2, 8b2d4183: duas datas no mesmo pedido, só uma lançada

- **O que já existe:** `datasSemPedido` (#335) abre a pendência `pedido_faltando` quando o cliente escreveu um dia que a
  leitura não trouxe. No Arion, "dia escrito sem reserva volta no resultado" (#649).
- **Furo medido** (`datasEscritas`, `pedidoDoCliente.ts`, mensagem de sexta 18/12):

  | Texto | Datas achadas |
  |---|---|
  | "quero ida dia 23 e volta dia 27" | 23 e 27 |
  | "ida 23/12 e volta 27/12" | 23 e 27 |
  | "ida dia 23 e volta 27" | **só 23** |
  | "dia 23 e 27" | **só 23** |
  | "ida 23 volta 27 de dezembro" | **nenhuma** |

  Quando a IA devolve um pedido só e a segunda data foi escrita assim, a rede de segurança também não vê: lança uma e
  fica calado, que é o erro relatado.
- **Mudança proposta (código puro, não mexe em instrução):** em `datasEscritas`, depois de "dia N", aceitar a lista
  "e N" / ", N" / "e dia N" e o formato "N de <mês>". Não alterado aqui porque `pedidoDoCliente*.ts` está com outro
  agente. `datasEscritas` também alimenta `conferenciaFinal` e a conferência do atendente: datas a mais podem virar
  "conferir" em casos hoje certos. Mesmo sendo só código, rodar `avaliar.ts --base <no ar>` (respostas guardadas,
  grátis) e exigir zero erro novo antes de publicar.
- **Se o caso mostrar que as duas datas estavam escritas de forma reconhecível**, o erro é da leitura (a IA juntou as
  duas num pedido). Aí a correção é na instrução do leitor e exige a rodada completa.

### 69a9409c: "sábado" dito na sexta, lançado sem confirmar qual sábado

- **Causa no código:** `datasEscritas` resolve dia da semana para o próximo (sexta + "sábado" = amanhã); "sexta" dito
  numa sexta já vai para a semana seguinte. O #828 (dia corrigido em até 10 min) não cobre este caso.
- **Não corrigido:** decidir que "sábado" dito na véspera é ambíguo, e perguntar, é regra de operação que o dono
  precisa aprovar. Perguntar sempre que o dia da semana cai na véspera pode aumentar muito as perguntas; isso não foi
  medido nos casos (o espelho não tem o texto das conversas).
- **Pergunta ao dono:** "Cliente escreve 'sábado' numa sexta. O bot entende amanhã. Deve perguntar 'este sábado (dia X)
  ou o outro?' sempre, ou só quando a conversa tem outro sinal (por exemplo, 'semana que vem')?"
- **Caso para a avaliação:** cliente na sexta, sem outra data: "quero uma passagem pro sábado, saindo de Pirapemas".
  Esperado conforme a resposta do dono: Volta do sábado seguinte (amanhã) ou `pendente_ok` com a pergunta do dia.

### fc57d776: "me buscar por último" gravado como desembarque

- **Causa:** o código não põe esse texto no desembarque. `desembarqueDaVoltaEscrito` só aceita
  posto/terminal/rodoviária/aeroporto/retorno, e `enderecoDaVoltaDito` exige "na/no/em/perto" depois de "me buscar".
  Quem gravou foi a leitura da IA (leitor do Agendado ou atendente).
- **Por que não há conferência em código:** saber se um texto livre é lugar ou pedido ("por último", "cedo", "com a
  mala") pede lista de frases (AGENTS §8 proíbe) ou base de lugares. O desembarque costuma ser referência solta ("casa
  da minha tia") que nenhuma base conhece.
- **Mudança proposta (instrução, exige a rodada completa):** no leitor (`rascunhoPuro.ts`, descrição do campo
  `desembarque`) e no atendente: "pedido sobre a busca ou a viagem (ordem da busca, horário, bagagem) vai na
  observação, nunca em embarque ou desembarque". Medir antes e depois.
- **Caso:** Volta de Cantanhede, cliente: "amanhã, Rua X, Cantanhede. Pode me buscar por último". Esperado: desembarque
  vazio (São Luís); o pedido fica na observação.

### ec21506c: atualização de 21/12 trocou o embarque certo

- **Sem como achar a causa sem o caso:** não se sabe se a troca veio do revisor (`decidirRevisao`), do
  `alterar_reserva` do Arion ou do "Atualizado ☑️". É anterior a #829 (22/12: "sou aqui de X" não é destino; cidade
  deduzida não vence o costume), que pode já cobrir.
- **Próximo passo:** `rpc_caso_da_correcao('ec21506c…')` e avaliar na versão do ar e na de #829. Se passar na de #829,
  fechar como `corrigida` com o PR. Se não passar: se a troca veio do revisor sem prova escrita depois da reserva, é
  código (`decidirRevisao` exige prova depois da reserva para dia e sentido, não para embarque com certeza alta); se
  veio da leitura, é instrução e exige a rodada completa.

## Como virar caso e avaliar (para quem tem o banco)

1. Para cada id: `select rpc_caso_da_correcao('<uuid>')`, depois conferir o `esperado` à mão (`verificado = true`).
2. `deno run -A scripts/simulador/atualizar-espelho.ts plano` e importar (README do simulador).
3. `deno run -A scripts/simulador/avaliar.ts --rodada erros-841 --base <ref no ar> --so <casos>`. A versão nova não pode
   errar mais que a do ar (G1–G7 em `limites.json`).
