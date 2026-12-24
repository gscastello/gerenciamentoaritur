# Auditoria retroativa: cidade/ponto contra as evidências do próprio sistema (Issue #841)

Feita em 24/12/2026, **só leitura** no banco de produção (`execute_sql`, nenhuma escrita, nenhuma tabela temporária
guardada). Janela: reservas de passagem criadas nos últimos 90 dias, não apagadas. Ids = 8 primeiros caracteres do
uuid; nenhum dado de passageiro aqui. Projeto da correção: `porta-de-cruzamento.md`.

Disparo: em 24/12 o cliente respondeu só o nome de uma rua que tem 23 reservas em Pirapemas e 0 em Cantanhede (e o
histórico dele também é Pirapemas). O Agendado lançou em Cantanhede e confirmou ao cliente. A reserva é a `4ae9f03a`,
que a equipe já corrigiu à mão.

## 1. Método (como cada número foi medido)

- **Campo auditado:** cidade da Volta (`route_points.code` = `pirapemas` | `cantanhede`). É a única decisão de cidade
  com duas opções que se excluem. Volta com cidade nos 90 dias: **1.341 reservas** (767 do leitor do Agendado).
- **Evidência de lugar:** `fn_lugares_no_texto(pickup_detail, street, reference_point)`. Ela soma, por cidade, as reservas
  confirmadas/embarcadas que citaram o mesmo lugar (`cidade_lugares`, fonte `reservas`). **Deixa-um-fora:** a própria
  reserva é descontada da contagem da cidade dela (`cidade_lugares_vistas`), senão o erro votaria em si mesmo. O nome
  da cidade como "lugar" fica fora. O mapa (OSM) não entra na contagem: ele marca a mesma rua nas duas cidades (a rua
  do caso de 24/12 está no mapa das duas) e só serve como "conhecida".
- **Evidência do cliente (costume):** outras reservas confirmadas/embarcadas do mesmo cliente criadas **antes**: as
  Voltas pela cidade, e as Idas pelo `dropoff_area` (`pirapemas`/`cantanhede`). Endereço de costume manual
  (`customer_habitual_addresses`) não entrou nesta medição, mas entra na porta.
- **"Cliente disse":** só aproximado, pelo nome da cidade escrito nos campos do endereço. A conversa
  (`whatsapp_messages`) não foi lida. É uma aproximação ruim: em 3 dos erros reais o nome da cidade escolhida aparecia
  no endereço, e a cidade estava errada (provavelmente nome de rua). A porta usa a citação da fala que a IA apresenta
  (`provaPorCampoPura`), não essa aproximação.
- **Verdade de referência (o que foi errado de fato):** `audit_logs` das trocas de cidade (Pirapemas ⇄ Cantanhede)
  depois da criação. A troca feita por uma pessoa da equipe é correção verificada. A troca feita pelo bot (revisor) é
  provável, mas não verificada.
- **Regra de veredito** (a mesma proposta para a porta, §3 de `porta-de-cruzamento.md`). `lo`/`lx` = votos de lugar
  na cidade escolhida/outra; `co`/`cx` = costume na escolhida/outra.
  - Lugar: nada (0/0) · concorda (`lx=0` e `lo≥2`, ou `lo≥3` e `lo≥3·lx`) · fraca (`lx=0`, `lo=1`) · discorda
    (`lx≥2` e `lx≥3·lo`) · senão ambíguo.
  - Costume: concorda (`cx=0`, ou `co≥3·cx`) · discorda (`co=0`, ou `cx≥3·co`) · senão ambíguo.
  - Junção: alguma discorda → **discorda** (vira **ambíguo** se a outra fonte concorda). Alguma ambígua → **ambíguo**
    (exceção: costume concorda e o lugar empata ou pende para a escolhida). Alguma concorda → **concorda**. Resto →
    **sem evidência** (o caso da "fraca" sozinha).

## 2. Erros reais de cidade nos 90 dias (verdade de referência)

**28 trocas de cidade em 26 reservas.** Por quem trocou: 20 pela equipe (Ari 14, Gustavo 6) e 8 pelo bot (revisor).
Por origem da reserva: leitor do Agendado (`agendado_equipe`) 17, Agenda do app (`anotacao_agenda`) 8, agendamento
manual 2, sem origem 1. 15 das 28 trocas aconteceram até 2 h depois da criação.

Avaliação da **escolha original** pela regra acima (as 25 criadas dentro da janela):

| Veredito na escolha original | Reservas | O que a porta teria feito | Ids |
|---|---|---|---|
| discorda | 19 | não grava, pergunta | 39a6a978 83db8963 d03d3b77 79c91b1d d4df4d9d 0eb0539e 3e0bb269 4b0d7f59 9eae57d1 bb980114 bb2611a2 82d22b36 6d676a3d 162bd6d6 07503c1a ce640b66 f28babdf 69357ed7 4ae9f03a |
| ambíguo | 2 | pergunta | 43ad89da, a8636e92 |
| sem evidência | 3 | pergunta | 6160f608 f6c05e05 8f05d697 |
| concorda | 1 | grava (estava **certa**: a troca por uma pessoa é que estava errada e foi desfeita) | 90179a8f |

**25 de 25 casos ficam certos com a porta:** 24 param numa pergunta e o único "concorda" era a escolha certa. Duas
trocas feitas **depois** também teriam sido barradas: a troca errada por uma pessoa em 90179a8f (22 votos para a
cidade original) e a troca do revisor em a8636e92 (25 votos de lugar contra a troca). Por origem, das 19 "discorda":
14 do leitor do Agendado.

Ressalva: as contagens são as de hoje (depois das correções). Mesmo com a própria reserva descontada, as correções
de outras reservas com a mesma rua reforçam a cidade certa. Num caso antigo, a evidência no momento da criação podia
ser menor. A medida exata é o replay no simulador (§4 do projeto).

## 3. Atrito: quantas reservas certas a porta faria perguntar

As 1.316 Voltas **não trocadas** (tomadas como certas) pela mesma regra, sem considerar o que o cliente disse:

| Veredito | Todas | Do leitor do Agendado |
|---|---|---|
| concorda | 1.002 (76,1%) | 604 |
| ambíguo | 113 (8,6%) | 65 |
| sem evidência | 181 (13,8%) | 72 |
| discorda | 20 (1,5%) | 9 |

- Para o leitor do Agendado, 146 de 750 (**19,5%**) teriam virado pergunta ao cliente. Isso **só vale quando o
  cliente não disse a cidade**: quando a IA cita a fala dele, a porta grava (§3 do projeto). Esses 19,5% são o teto do
  atrito, não a previsão.
- Na Agenda do app (equipe), "sem evidência" não pede nada. Só discorda/ambíguo mostram um aviso de um toque.
- **20 "discorda" não trocadas** (todas de viagens já feitas). Ou são erros que ninguém corrigiu, ou são falsos
  alarmes. Servem para o dono conferir e decidir (entram no corpus como não verificadas): d1f80169 77a88479 f6529d91
  291b5486 5742619e 09790238 7431d6ef 9b6d45a9 47447bdf dc51e605 c66c9e89 fbcbad2f 292a1f6d 87c72225 ffad355a 42f3c452
  1cb8ab11 0d94d131 709d7e6e 9103d132.

## 4. Reservas de HOJE e FUTURAS para o dono conferir antes da viagem

Volta ativa (confirmada/pendente) de 24/12 em diante: **69 reservas**. **Nenhuma está como "discorda"**, 55 concordam,
**9 são ambíguas e 5 não têm evidência**. Formato: `id data cidade L(votos lugar escolhida/outra) C(costume
escolhida/outra) [E = cidade escrita no endereço] origem`.

**Conferir primeiro** (a evidência pende para a **outra** cidade):

| id | Data | Cidade gravada | Lugar | Costume | Origem | Por quê |
|---|---|---|---|---|---|---|
| fe51dc9e | **24/12 (hoje)** | Pirapemas | 9/10 | 0/0 | Agendado | rua dividida entre as duas cidades |
| 334bafb9 | 03/01 | Cantanhede | 13/25 | 1/0 | Agendado | lugar pende para Pirapemas; já teve o sentido trocado à mão |
| 2e21e25b | 27/12 | Pirapemas | 1/2 | 1/0 | Agendado | pouca evidência e o lugar pende para Cantanhede |

Ambíguas em que a evidência pende para a cidade gravada (risco menor): a7aa5a7c 27/12 Pira L14/3 C0/1 · cde755b2 27/12
Cant L7/0 C0/1 · dc1d4c2a 27/12 Cant L2/2 E (Assistente) · d25e6247 30/12 Pira L33/14 · f1a20d3b 31/12 Cant L5/2 E ·
d3ece930 03/01 Cant L4/2 (o revisor já trocou o sentido dela).

Sem evidência (cliente novo ou lugar desconhecido; conferir na conversa): 4a8e4234 24/12 Cant · 144c0b82 24/12 Cant
L1/0 · 3cad7c6f 26/12 Pira L1/0 · cd030285 26/12 Cant L1/0 (Agenda) · 24478031 26/12 Pira (o revisor trocou sentido
e data dela).

## 5. Sentido e data (mesma janela, pelo `audit_logs`)

A troca de viagem (`trip_id`) que muda o sentido ou a data. Uma troca não é sempre erro: o cliente pode ter remarcado. Por
isso o número que mais indica erro de leitura é a troca **até 6 h depois da criação**.

| Campo | Origem | Quem trocou | Trocas | Até 6 h | Futuras |
|---|---|---|---|---|---|
| sentido | Agendado | equipe | 15 | 12 | 2 (334bafb9, 2f9092bf: já corrigidas) |
| sentido | Agendado | bot (revisor) | 6 | 5 | 2 (d3ece930, 24478031) |
| sentido | app/manual | equipe | 3 | 3 | 0 |
| data | Agendado | equipe | 11 | 4 | 1 (619c01f9) |
| data | Agendado | bot (revisor) | 28 | 15 | 5 (b64fd620 085712a4 24478031 da1fa3e9 972a6b5a) |
| data | Agenda do app | equipe | 17 | 6 | 0 |
| data | outros (manual, claude_agendar) | bot/equipe | 6 | 3 | 0 |

- **Sentido:** 21 trocas em reservas do leitor do Agendado em 90 dias. 17 delas aconteceram até 6 h depois de criar,
  o que indica erro de leitura. É o segundo campo da porta (v3, ordem das paradas).
- **Data:** 20 das 28 trocas do revisor foram de 1 dia. Isso combina com "hoje/amanhã" mal lido ou corrigido. As 5
  futuras trocadas pelo revisor merecem conferência: o revisor não passa por nenhuma porta hoje.
- **Quantidade:** não dá para medir pelo `audit_logs`. O gatilho `fn_sync_reservation_quantity` regrava a quantidade
  a cada passageiro inserido (800 "trocas" do bot são esse ruído). Medir pela conversa no corpus.

## 6. Como isto vira corpus de casos verificados

- **Verificados** (`bot_casos.verificado = true`, `origem = 'auditoria_cruzamento'`, `esperado = {cidade: <final>}`):
  as **17** das 25 da §2 cuja primeira troca foi feita por uma pessoa da equipe: 39a6a978 90179a8f 83db8963 d03d3b77
  43ad89da 79c91b1d d4df4d9d 0eb0539e 3e0bb269 4b0d7f59 82d22b36 6d676a3d 8f05d697 162bd6d6 07503c1a ce640b66 4ae9f03a.
  Em 90179a8f, o esperado é a cidade original (a troca por uma pessoa foi desfeita).
- **A confirmar pelo dono** (`verificado = false`): as 8 cuja troca foi do bot (a8636e92 6160f608 9eae57d1 bb2611a2
  bb980114 f6c05e05 f28babdf 69357ed7; em a8636e92 a troca do bot foi desfeita), as 20 "discorda" não trocadas da §3 e
  as 14 futuras da §4 depois da viagem.
- **Controle de atrito:** uma amostra fixa de 100 "concorda" do leitor (`esperado` = a cidade gravada). Ela mede se a
  porta pergunta demais.
- Os casos ficam no banco (com a conversa ligada por `conversation_id`/`mensagem_id`). No repositório, só ids e
  contagens.
