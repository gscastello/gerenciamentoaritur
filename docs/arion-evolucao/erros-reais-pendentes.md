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

### 5daf7ee2, 8b2d4183: duas datas no mesmo pedido, só uma lançada — corrigido no código

- `datasEscritas` (`pedidoDoCliente.ts`, função nova `diasNumerados`) agora acha "dia 23 e 27", "ida dia 23 e volta 27",
  "dias 23, 27 e 30", "23 de dezembro", "ida 23 volta 27 de dezembro" (ida/volta + número sem "dia" só com o mês
  escrito). Número seguido de pessoas/passagens/horas/"da"/"de" (sem mês) não é dia. Teste: `pedidoDoClienteDatas.test.ts`.
- Com as duas datas achadas, `datasSemPedido` avisa do dia que a leitura deixou de fora (só conferência, IA interpreta).
- **Antes de publicar:** `datasEscritas` também alimenta o Agendado (`rascunhoReserva.ts`), `conferenciaFinal` e a
  conferência do atendente: datas a mais podem virar "conferir" em casos hoje certos. Rodar `avaliar.ts --base <no ar>`
  (respostas guardadas, grátis) e exigir zero erro novo.
- Se o caso mostrar que a IA juntou duas datas escritas de forma reconhecível, o erro é da leitura (instrução + rodada completa).

### 69a9409c: "sábado" dito na sexta, lançado sem confirmar qual sábado — pronto, desligado

- `datasEscritas` resolve dia da semana para o próximo (sexta + "sábado" = amanhã). Nenhuma regra em `docs/regras` diz
  que isso é ambíguo; decidir é do dono.
- **Feito (desligado):** `diaDaSemanaNaVespera` (`conferenciaDoAtendente.ts`) — só aritmética de calendário sobre o dia
  que a IA leu: o dia é o seguinte ao da mensagem que cita o dia da semana e nenhuma mensagem prova o dia sem o nome
  ("amanhã", "dia 19", "19/12"). Com `BOT_PERGUNTA_DIA_DA_VESPERA=1`, a conferência do atendente devolve
  `QUAL_DIA_DA_SEMANA` e o atendente pergunta; com a resposta, `conferido_com_cliente=true`. Só o atendente (Arion);
  o Agendado não muda. Teste em `conferenciaDoAtendente.test.ts`.
- **Pergunta ao dono (para ligar):** "Cliente escreve 'sábado' numa sexta. Deve perguntar 'este sábado (dia X) ou o
  outro?' sempre?" Antes de ligar, medir quantas perguntas a mais isso gera nos casos.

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

### Teto do agrupamento (§3.8) — pronto, desligado

- Com `BOT_ESPERA_TETO_FATOR` ligado, quem passou do teto responde com a trava da conversa (`fn_conversa_trava_pegar`,
  `database/234`, prazo 120 s); a mensagem que chegou no meio espera a trava soltar (até 130 s), relê a conversa e fica
  calada se o bot já respondeu depois dela. RPC indisponível = cede como antes do teto (nunca responde duas vezes por
  falta da trava). Teto desligado (padrão) não chama a trava. Teste: `debouncePuro.test.ts`.
- **Para ligar:** aplicar a 234 antes; conferir o limite de tempo da Edge Function (quem espera pode ficar até ~2 min
  em segundo plano).

### Retomar operação do atendente — feito (migração 236 NÃO aplicada)

- Decisão do dono (23/12): `bot_operacoes.dados` guarda o pedido completo da criação do atendente (nome, telefone, endereços,
  quantidade, pagamento, valor oficial informativo). Detalhe, mascaramento e retenção de 90 dias em `docs/regras/dados.md`.
- `propor_retomar_operacao` aceita `operacao_id`: com dados, abre proposta persistida do Assistente (só vale no "Confirmar";
  data e pontos revalidados, preço recalculado pela tabela, duplicidade por chave da reserva, sessão e banco). Sem dados
  (operações antigas, cancelar/alterar) continua pendência para a equipe. Só a criação se retoma.
- **Para ligar:** aplicar a 236 antes de publicar `chatwoot-bot` e `assistente` (sem a coluna, o registro da operação segue
  igual, mas a retomada responde "não guardou os dados"). Teste SQL: `database/tests/52`. Testes Deno: `dadosDaOperacaoPura.test.ts`,
  `operacaoRegistro.test.ts`.

### 4ae9f03a (24/12): Volta lançada na cidade errada pelo nome da rua — corrigido no código

- **Caso sintético** (sem dados reais): equipe pergunta "Cantanhede ou Pirapemas?", o cliente responde só o nome de uma rua
  que existe nas duas cidades (no mapa) mas só tem reservas em Pirapemas; o cliente tem uma reserva anterior (cancelada) em
  Pirapemas e nenhum costume registrado. A leitura devolve `cidade_dita = cantanhede`; o "Agendado ☑️" lançou em Cantanhede
  e confirmou ao cliente. Esperado: Pirapemas pelas pistas (reserva anterior) ou, sem pistas, a pergunta "qual cidade".
- **Causa:** `cidadeDeducaoContraCostume` (`rascunhoPuro.ts`) só descartava a cidade lida contra um costume registrado;
  sem costume, a cidade lida sem prova passava. O revisor (IA) corrigiu só o endereço; o código não conferia a cidade.
- **Correção:** #853 (cherry-pick): sem costume, as pistas (`cidadeDaVoltaPelasPistas`) decidem antes da cidade lida.
  Novo `cidadeLidaSemProva`: sem pistas, a cidade que nem o cliente escreveu nem a equipe escreveu sozinha sai e vira a
  pendência `cidade` (pergunta ao cliente). Revisor: `cidadeDaVoltaContraAsPistas` (`revisaoPura.ts`) abre pendência
  (urgente se a viagem é hoje) quando o ponto da Volta contraria as pistas e o cliente não disse a cidade; nunca corrige
  sozinho. Testes: `rascunhoPuro.test.ts` e `revisaoPura.test.ts` ("#841"/"#852").
- **Falta:** `rpc_caso_da_correcao` da correção do dono (10:58) para virar caso do banco e entrar na próxima rodada.

## Como virar caso e avaliar (para quem tem o banco)

1. Para cada id: `select rpc_caso_da_correcao('<uuid>')`, depois conferir o `esperado` à mão (`verificado = true`).
2. `deno run -A scripts/simulador/atualizar-espelho.ts plano` e importar (README do simulador).
3. `deno run -A scripts/simulador/avaliar.ts --rodada erros-841 --base <ref no ar> --so <casos>`. A versão nova não pode
   errar mais que a do ar (G1–G7 em `limites.json`).
