# Erros que voltam: auditoria de reincidência (24/12/2026)

Refs #841. Só leitura no banco de produção (`execute_sql`, nenhuma escrita, nenhuma API paga). Sem nome, telefone ou
endereço de passageiro: só ids curtos (8 primeiros caracteres), contagens, categorias e datas.

## Resumo (10 linhas)

1. `bot_correcoes` tem 51 registros (24/11 a 21/12): **nenhum** com status resolvida; 49 abertas e 2 descartadas. As colunas `teste`, `caso_id`, `licao_id`, `resultado` e `resolvida_em` estão **vazias em todos os 51**.
2. O único elo correção → conserto é o texto "virou caso" em `nota_do_claude`: 30 de 51. **Das 16 correções feitas de 10/12 em diante, nenhuma virou caso.**
3. Dos 33 casos com origem `correcao`, **24 nunca foram avaliados** e só 2 já entraram numa rodada completa. A última rodada completa (c638, 09/12, 337 casos) tinha **zero** casos de correção.
4. Conclusão: a regra "rodada completa sem erro novo" mede os casos fáceis do Agendado (320 de 337 certos), não os erros reais. Por isso o erro "consertado" volta sem que ninguém perceba.
5. Nenhuma rodada com mais de 100 casos depois de 09/12, embora #818, #821/#822, #828 e #829 tenham entrado depois.
6. O padrão que mais volta e que mais cresce: **Agendado não lançou ou lançou só parte**. Por semana, "só parte" foi 11, 8, 10, 16, 22, 32 e 23 (esta última semana tem só 3 dias). São 8 correções e 301 pendências.
7. **Sentido trocado**: 12 correções (5 em novembro e 7 em dezembro). Depois delas vieram 4 correções novas, 10 pendências "dia ou sentido errado", 2 erros do auditor e 17 reservas do bot que a equipe mudou de sentido em até 72 h.
8. **Cancelamento pedido e não feito**: 4 correções (28/11 a 04/12), nenhuma virou caso. Voltou 5 vezes no auditor (20 a 23/12), e uma dessas reservas (30/12) continua confirmada.
9. Data, quantidade e cidade/ponto também voltam. O revisor ainda corrige quantidade 20 a 24 vezes por quinzena e data 7 a 11 vezes. Das 52 lições ativas, 8 conflitam com regras.
10. Para o dono conferir: **6 reservas com erro e 16 com dúvida do auditor**, mais 3 candidatas por assinatura (lista no §5).

## Tabela de reincidência

"Correções" são registros em `bot_correcoes`. "Casos" são as correções que viraram caso, segundo a nota. "Voltou depois" conta tudo
o que apareceu depois da primeira correção do padrão: correções novas (C), aplicações do revisor (R), pendências (P), erros
do auditor (A) e mudanças da equipe em até 72 h numa reserva criada pelo bot (E).

| # | Padrão | 1ª correção | Correções (nov/dez) | Casos | Voltou depois | Tendência | Prioridade |
|---|--------|------------|---------------------|-------|---------------|-----------|-----------|
| E | Agendado não lançou / lançou só parte / várias datas ou pessoas | 27/11 | 8 (4/4) | 5 | C 7 · P 179 "não lançou" + 122 "só parte" | **subindo** | **P0** |
| G | Cliente pediu cancelamento e o bot não cancelou | 28/11 | 4 (1/3) | **0** | C 3 · A 5 (20–23/12) | voltando | **P0** |
| A | Sentido trocado (Ida ↔ Volta, embarque ↔ desembarque) | 25/11 | 12 (5/7) | 9 | C 11 · R 6 · P 10 · A 2 · E 17 | estável | **P0** |
| D | Data errada ("amanhã", dia da semana, correção do cliente ignorada) | 28/11 | 6 (1/5) | 3 | C 5 · R 34 · A 3 · E 9 | subindo em dezembro | P1 |
| C | Cidade da Volta / ponto / bairro por palpite / BR × busca | 24/11 | 11 (5/6) | 9 | C 10 · R 63 ponto + 28 bairro · A 2 · E 42 | estável | P1 |
| B | Viagem inventada (Ida que o cliente não pediu) | 26/11 | 3 (2/1) | 3 | C 2 · A 1 (20/12) · 10 candidatas futuras | baixa, mas grave | P1 |
| F | Quantidade (errada, volta ao valor antigo, fora de sincronia) | 29/11 | 3 (1/2) | 1 | R 63 (9→20→24→10) · P 18 · E 10 · A 4 dúvidas | subindo | P1 |
| I | Desembarque errado (em casa ou BR sem ter sido combinado) | 25/11 | (dentro de C) | – | R 113 · A 3 (20–24/12) | estável | P2 |
| H | Encomenda com embarque e desembarque invertidos | 26/11 | 2 (1/1) | 1 | C 1 (10/12) | baixa | P2 |
| $ | Preço / vaga | 27/11 | 1 (app, lotação) | 0 | R 93 valor · E 40 | estável | P3 (valor só informa) |

Correções por mês: novembro (24 a 30/11) 23, dezembro (1 a 21/12) 28. Não há registro de 22 a 24/12.

### Ids das correções por padrão

- **A sentido**: d199db1e (25/11), 3ba8cdbf, 8d7eb8be, 2d42ce81 (contradiz os outros dois, já anotado), 210d39d5, 64e32c71, 6de18cbd,
  5529e23d, 9f32c96e (07/12), e as que **não viraram caso**: a0593996 (11/12), 6466336d (15/12), 90ab9639 (18/12).
- **B inventada**: 125ba436, 50733f5a, 0de43f2b.
- **C lugar**: bc819e87, fc57d776, 6caf7b8a, 36f47f8a, b2ee7b35, 43f53514, c3731b19, f43f30d0, 4a3e1b36. Sem caso:
  147fa081, 71c73a9e (15/12, bairro trocado por palpite).
- **D data**: 437676f4, 5fa5d887, 22abb16e. Sem caso: 165f9066, abfeb007, 69a9409c.
- **E não lançou ou parcial**: 5fcdf3cd, 9a7f96f3, b060866d, 61bad698, 400db0d8. Sem caso: 7bc3ef35, 5daf7ee2, 8b2d4183.
- **F quantidade**: 7129299c, 4f0b5d7d (app). 22abb16e entra também em D.
- **G cancelamento**: 0a7868f8, 629dc83d, 80618bcc, 6744f814. **Nenhuma** virou caso.
- **H encomenda**: 6ffc6e98. Sem caso: a14c86c2.
- Outros: a22976d3 (contato compartilhado de outra pessoa), ec21506c (atualizou a reserva errada, 21/12), 43fed862
  (transcrição), 0efa6fd5 (app, lotação), d27237dd (pendência duplicada).

### Por semana: o que a equipe mudou em até 72 h nas reservas criadas pelo bot

A contagem é por reserva, a partir de `audit_logs` com autor diferente do bot (`6cf7dbb1`).

| Semana (seg) | Criadas pelo bot | Sentido | Data | Ponto | Endereço | Qtd | Preço | Cancelou |
|---|---|---|---|---|---|---|---|---|
| 09/11 | 157 | 8 | 4 | 14 | 31 | 1 | 20 | 14 |
| 16/11 | 204 | 2 | 1 | 4 | 9 | 0 | 2 | 25 |
| 23/11 | 232 | 1 | 0 | 4 | 12 | 2 | 3 | 15 |
| 30/11 | 258 | 3 | 3 | 7 | 11 | 3 | 7 | 12 |
| 07/12 | 285 | 0 | 1 | 2 | 7 | 1 | 2 | 14 |
| 14/12 | 307 | 2 | 0 | 6 | 15 | 3 | 6 | 14 |
| 21/12 (3 dias) | 113 | 1 | 0 | 5 | 3 | 0 | 0 | 5 |

A coluna "cancelou" mistura desistência legítima do cliente com Ida inventada. "Sentido" é a troca de viagem para outra
direção.

### Pendências por semana (`support_tickets`, origem whatsapp)

| Semana | Não lançou | Só parte | Pedido sem reserva | Dia ou sentido errado | Qtd fora de sincronia |
|---|---|---|---|---|---|
| 09/11 | 15 | 11 | 0 | 0 | 5 |
| 16/11 | 32 | 8 | 63 | 0 | 0 |
| 23/11 | 26 | 10 | 56 | 1 | 0 |
| 30/11 | 22 | 16 | 56 | 2 | 0 |
| 07/12 | 32 | 22 | 51 | 3 | 4 |
| 14/12 | 34 | 32 | 62 | 3 | 6 |
| 21/12 (3 dias) | 18 | 23 | 27 | 1 | 3 |

O auditor (`auditoria_reservas`, desde 16/12) deu 15 erros. Por tipo: 5 cancelamentos pedidos e não aplicados, 3 de data, 3 de desembarque, 2 de sentido
e 2 de ponto ou cidade.

## 2. Categorias que mais custam: quantas vezes foram "corrigidas" e quantas voltaram

| Categoria | Corrigida (correções) | Voltou depois da 1ª correção | Observação |
|---|---|---|---|
| Agendado não lançou / parcial | 8 | 7 correções + 301 pendências, em alta | o que mais cresce |
| Sentido | 12 | 11 correções + 10 pendências + 2 erros do auditor + 17 edições | volta toda semana |
| Cidade da Volta / ponto | 11 | 10 correções + 2 erros do auditor + 42 edições de ponto | – |
| Data | 6 | 5 correções + 3 erros do auditor + 34 do revisor | 5 das 6 correções são de dezembro |
| Quantidade | 3 | 63 do revisor + 18 pendências + 4 dúvidas do auditor | o revisor tapa o buraco |
| Endereço / desembarque | – | 113 do revisor + 3 erros do auditor | o revisor tapa o buraco |
| Preço / vaga | 1 | 93 do revisor + 40 edições | valor é só informativo |
| Encomenda | 2 | 1 | baixa |
| Cancelamento não feito | 4 | 3 correções + 5 erros do auditor | nenhum caso criado |

## 3. Lições ativas que conflitam com as regras

São 52 lições ativas, e 51 delas foram testadas. Estas 8 conflitam com o AGENTS §8, com `docs/regras/bot.md` ou com o código:

| Lição | Problema | Gravidade |
|---|---|---|
| 3e46b05c | "Cliente diz que já marcou com outro atendente → só confirma." Contraria "Agendado que não lançou não fica calado": o bot pode confirmar uma reserva que não existe no banco. | alta |
| 4e8923b1 | O título diz "Busca em casa só em São Luís", mas o conteúdo também libera Cantanhede e Pirapemas na Volta. O título pode guiar a leitura errada. | alta |
| 7df445ae | Traz regra de valor ("R$ 50 para cima") dentro da lição. O AGENTS diz que lição nunca vira preço. Cita Colombo e deixa Periz de fora da ordem das paradas. | média |
| 51e8a0cc | Traz valor ("mesmo valor da tabela de Pirapemas") dentro da lição. Isso já está no código e no `bot.md`, não precisa estar na lição. | média |
| c06d893e | Manda perguntar o sentido em "de Periz pra Pirapemas", mas a ordem das paradas já decide que é Ida (correção d199db1e). A pergunta é desnecessária. | média |
| b1feac30 / 9e7772d6 | Várias pessoas ou endereços: pede o endereço de cada um, mas não o telefone de cada pessoa (regra do dono de 21/12). | média |
| 8eedb165 | "Pagamento em dinheiro, Pix ou Cartão", marcada como crítica. O app não cobra; o dono precisa confirmar se aceita cartão. | baixa |
| 24ff2b77 | Ativa sem risco classificado. de897e8d, 625d3d52 e 904206c4 ainda falam do "bot (rascunho)", um modo antigo. | baixa |

## 4. O que deveria impedir cada padrão mecanicamente

| Padrão | Falha mecânica encontrada | O que fazer | Prioridade |
|---|---|---|---|
| Todos | Os casos de correção ficam fora da rodada completa (0 de 33 na c638), 24 nunca foram avaliados e as colunas `caso_id`/`teste`/`resultado` de `bot_correcoes` nunca são preenchidas | Rodada fixa "correções" (os 33 casos, mais os novos) obrigatória antes de cada publicação do leitor, sem custo, com leituras guardadas; preencher `caso_id`/`resultado` e só marcar resolvida com o caso certo | **P0** |
| Todos | 16 correções (10 a 21/12) não viraram caso | Promover as 16 a `bot_casos` (origem `correcao`); a skill `corrigir-bot` deveria recusar fechar uma correção sem caso | **P0** |
| E | Não lançou ou só parte: sem caso para várias datas ou várias pessoas no mesmo Agendado (8b2d4183, 5daf7ee2, 7bc3ef35) | Caso de regressão por item do pedido; conferência pura "itens pedidos = reservas criadas" antes de responder | **P0** |
| G | Cancelamento: nenhum caso, e o leitor não trata pedido de cancelamento dentro do Agendado | 4 casos de correção + 5 do auditor no banco de casos; teste de `decidirCancelamentos` com "desisto/despachar/passou mal" vindo do cliente | **P0** |
| A | O sentido depende da leitura da IA; existe `ladoDaRota`/`sentidoConferidoPura`, mas as 3 correções novas não viraram caso | Promover a0593996, 6466336d e 90ab9639; trava: embarque numa cidade do interior com Ida, ou embarque em São Luís com Volta, vira pergunta, não reserva | P0 |
| D | 3 correções de data sem caso; "amanhã" e dia da semana ficam com a IA | Casos 165f9066, abfeb007 e 69a9409c; conferência pura da data relativa ao horário da mensagem (`dataOperacao`) com teste | P1 |
| C | Bairro por palpite (147fa081, 71c73a9e) sem caso | Caso + trava "bairro fora da tabela → pergunta" | P1 |
| B | Ida inventada: 3 casos, mas não entram na rodada completa | Pôr na rodada fixa; trava "trecho sem prova literal do cliente → não cria" | P1 |
| F | O revisor corrige a quantidade depois (63); a origem não é medida | Caso por correção; teste da sincronia quantidade × passageiros | P1 |
| Lições | 8 lições com conflito ainda ativas | O dono revisa: arquivar 3e46b05c e corrigir o título de 4e8923b1 primeiro | P1 |

## 5. Reservas de hoje (24/12) em diante para o dono conferir

São reservas não canceladas com viagem a partir de 24/12. Só ids curtos e data da viagem.

**Erro do auditor (prioridade):**
- 0cd6e056 (30/12): o cliente pediu cancelamento, e a reserva segue confirmada (padrão G).
- 2f9092bf (26/12): sentido, e talvez a data (padrão A).
- 334bafb9 (03/01): sentido e data (padrão A/D).
- f850a063 (31/12): desembarque (padrão I).
- 4a8e4234 (24/12): desembarque em casa sem ter sido combinado (padrão I).

**Dúvida do auditor:**
- Desembarque: 16d3e25d (04/01), 22c6daab (24/12), 3f0b0d95 (24/12), 75f9dcdb (29/12), c8595590 (27/12), f1a20d3b (31/12).
- Quantidade: 944190a3 (30/12), 972a6b5a (28/12), c5160d0a (24/12), f4370be9 (30/12).
- Ponto: 4ae9f03a (24/12).
- Sem conversa que sustente a reserva: 19070f3f, 4baa952d, 5b53afd4, 6809dd5a, f86029f6 (todas de 24/12) e cd030285 (26/12).

**Assinatura de padrão que já voltou (busca mecânica, só candidatas):**
- 6299229b (31/12): Ida com embarque no interior (padrão A).
- f28babdf (24/12): Volta cujo ponto não bate com a cidade escrita no embarque (padrão C).
- c5160d0a (24/12): quantidade diferente do número de passageiros (padrão F), também na lista de dúvida.
- Ida e Volta criadas juntas pelo bot para o mesmo cliente, em menos de 2 minutos (padrão B; costuma ser viagem de ida e volta legítima):
  830badc0, da1fa3e9 (26/12), e3147ac2, ab64acd8, a7aa5a7c (27/12), 6299229b (31/12), cb3cc860 (02/01), f99d9905 (03/01),
  35ed1811 (24/12). A 0cd6e056 também aparece aqui e já está na lista de erros.

## Como foi medido

- `bot_correcoes`: todas as colunas; o padrão foi classificado à mão pelo texto de `o_que_errou`/`o_certo` (sem copiar o texto).
- `bot_casos` + `bot_avaliacoes`: última avaliação por caso; "rodada completa" = rodada com mais de 100 casos.
- `audit_logs` (reservations, update/status_change, autor ≠ bot) até 72 h após a criação pelo bot; sentido e data vêm de `trips`
  antes e depois da troca de `trip_id`.
- `revisoes_reservas.aplicados`: campo antes do ":" em cada item aplicado.
- `support_tickets` por assunto; `auditoria_reservas` pelo último resultado de cada reserva.
- Limites: "cancelou" mistura desistência legítima; a assinatura B dá muito falso positivo; não li as conversas das reservas
  listadas.
