# Auditoria do que está parado no Arion (Issue #841)

Feita em 23/12/2026 no banco de produção, **só com `select`**. Sem dado de passageiro: ids são os 8 primeiros caracteres
do uuid. Nada foi alterado; o SQL da §6 está pronto e **não foi executado**.

Critério: o que ajuda a empresa e é seguro entra; o que é preço, vaga ou horário fora do banco, contradiz regra do
AGENTS.md §8 / `docs/regras/bot.md`, repete o que já existe ou é ruído sai. Só vai ao dono o que não dá para decidir.

## 0. Números

| Conjunto | Total | Decisão |
|---|---|---|
| Lições ativas | 53 | 43 manter · 7 corrigir (sugestão de texto) · 3 arquivar (duplicadas) |
| Lições propostas | 104 | 0 ativar como está · 4 corrigir e ativar (juntam 13) · 99 descartar · 1 dono |
| Tarefas paradas | 150 (93 rotina + 52 auditor + 2 mensagem + 3 revisor) | 147 encerrar · **3 reais** (equipe confere antes da viagem) |
| Correções abertas | 52 | 1 descartar · 44 provavelmente resolvidas por código (virar caso e fechar se passar) · **7 reais** |

Achados fora das filas: (a) **há viagens de 25/12 abertas no app** (Ida e Volta, 0 reservas), mas a equipe disse a 10+
clientes que não há viagem no dia 25; com o bot sozinho, ele lançaria reserva para o Natal. (b) A restrição de
`bot_tarefas.tipo` não tem `comunicacao`: a migração 198 não está aplicada em produção.

---

## 1. Lições ativas (53)

Trava das lições em `sombra` (toda ativa entra no prompt). 35 revisadas pelo dono, 49 com teste aprovado.

**Manter (43):** f5308e0a, 8eedb165, cc457108, d51b87b6, b5a62caf, fa9e096e, 182d1c94, bdc9e646, 9e7772d6, 0f994a14,
69d76433, 1d8d7ae0, f4f9119e, e34157c6, ed32bc00, c6fb6de9, e12b2461, 7df445ae, 51e8a0cc, 39580050, a4c7eba5, db95c203,
e4f4fd0a, de897e8d, 625d3d52, 5be75984, 904206c4 (lista de espera existe no código), 89516031, 8b99638b, c25ad1ad,
a6be3e52, 555f3cfc, 7a0e0039, d3a79602, ed0a1059, c06d893e, dceba0e5, 28646d7c, 10c4ab83, a6767624, daa235eb, bac875ed,
24ff2b77.

**Arquivar, duplicadas (3):** fa7a27c6 e 6a0c4f52 (iguais a e12b2461, "já estão por onde"); da9c16c5 (soma de 69d76433 e
c8ac9347).

**Corrigir (7)** — lição revisada não se reescreve sozinha: vai como `proposed_content` para o dono aceitar.

| id | Problema | Texto proposto |
|---|---|---|
| c8ac9347 | Manda responder "temos sim" sem consultar: vaga vem do app (§8) | Cliente pede vaga com origem e destino ("de Cantanhede pra São Luís amanhã"): consulte a vaga no app; havendo, peça só o endereço de busca. |
| 4e8923b1 | Título "Busca em casa só em São Luís" contradiz o texto (Volta busca em Cantanhede e Pirapemas) | Título: "Onde há busca em casa". Texto mantido. |
| b1feac30 | Pede "endereço com número de cada um"; regra do dono 21/12 é telefone de cada endereço, e bairro basta | Pessoas em endereços diferentes: uma reserva por endereço, com o nome e o telefone de quem embarca em cada um. Na busca em casa, o bairro basta. |
| 8d5930b7 | Exige endereço por escrito; o áudio já é transcrito | Endereço mandado em áudio vale depois de transcrito. Peça por escrito ou a localização só se a transcrição não trouxer o bairro ou o ponto. |
| fc34e615 | Mesmo problema de 8d5930b7 | Arquivar depois de aceitar o texto de 8d5930b7. |
| 3e46b05c | "Responde só Ok" quando o cliente diz que já marcou com outro da equipe: reserva pode não existir | Cliente diz que já marcou com alguém da empresa: confira no app. Se a reserva existe, confirme dia e ponto; se não, pergunte dia e sentido e lance. |
| 5f7b2a21 | "Confirma com Ok" a troca de embarque, sem alterar a reserva | Cliente troca o ponto de embarque: altere a reserva e avise o cliente com o novo ponto e o horário do app. |

---

## 2. Lições propostas (104)

Todas vêm de `bot_learnings` (`status='proposta'`, `origem='aprendizado_ia'`, caminho pago `bot-aprender`), 03/12 a
22/12. Não há proposta de lugar, equivalência ou assistente parada: as "104 propostas" são só estas.
Por tipo: 35 `fato` e 8 `operacao` (todas risco crítico), 40 `situacao` (crítico), 21 `dito_pelo_cliente` (baixo).

### 2.1 Descartar (99)

| Grupo | Qtde | Por quê | ids |
|---|---|---|---|
| P1 Preço dito pelo atendente | 25 | §8: preço só de `calcular_valor`/tabela. Vários divergem da tabela (ver §2.4) | d2aa9739 cce01041 a5ac38ca b55c08a7 50555741 c356da5d 5e6daa98 9a9b5050 8fd19f4f 5f546aa4 53696f64 98d2ec0d c09114ef 45208277 f59daacc 0bda55ce 2d83dcfb b16000f8 5fe89f38 123ae02c de302308 a5aa6faf 99da1feb 81251488 2b669dd8 |
| P2 Horário | 21 | §8: horário vem do app; vários se contradizem (12h, 13h, 6h, 5h) | 45301474 e48d9ef5 ae94835e 9c5a4a9a c1b2165e 181f7399 d806889b 7917fb49 bde2825b c67c934c 2c6d40e3 d1862514 ffad9b37 c5f052b2 878c0737 309d1073 ba5880c7 e6ee7b51 20e98fb5 ba758738 c884e873 |
| P3 Vaga, lotação, Natal | 13 | Vaga vem do app; "lotado" dito pela equipe já foi erro (correções do dono); sazonal, vence em 26/12. O que importa delas virou o achado (a) | 939cedfa d5fe2eca 9dcf3e2b f6ebfdfa 39552c4d 17d7b717 013340d6 d378c168 41feb148 ac287779 a81609ad 0a893c3b 17d4ef3c |
| P4 Lugares com cidade misturada | 12 | Ligam rua/referência a cidade (contra "cidade da Volta só se dita"), misturam bairros de São Luís com Pirapemas (Cohama, Olho d'Água, Divineia) e não mandam fazer nada. Lugar entra por `cidade_lugares`/OSM/equivalências, não por lição | 3d7f2051 296a40a8 ffc42939 91ff37e6 e2d39230 6d8bc181 e76e2a62 ee4a7d3c e8b0cff9 80a545fd 51904fb3 dcd76b17 |
| P5 Já coberta | 16 | Repete lição ativa (28646d7c, daa235eb, 8b99638b, bdc9e646, fa9e096e, 182d1c94, bac875ed), código (Posto Carone `ehPostoCarone`, cidade do caminho, cidade fora da rota → equipe, bairro da tabela) ou `bot_knowledge` (criança a partir de 6 anos) | 34057ed9 cb7a930b da234276 0f861645 3947300c 2cf20064 9b669cf3 17182923 d9bd951b cb62994d 7cfb130e 51091c40 26e93809 37726451 03f76aa8 d98e22fa |
| P6 Ruído ou contra regra | 3 | Pedir portaria/referência na busca em casa (bairro basta); "embarque com horário indefinido" vago | 49484cda aebf322a d7b13d81 |
| Juntadas numa corrigida (§2.2) | 9 | Texto absorvido | b57c6b82 9ecb7473 204c2f4b 70a7e311 4920b0e3 2ec3f587 0f5c956d 6e7357b8 5391d432 |

### 2.2 Corrigir e ativar (4, reaproveitando o id)

`situacao`/`dito_pelo_cliente` só valem com `reviewed_by` (gatilho 176): o SQL troca o texto e deixa `proposta`; o dono
aprova com um toque em Sistema → Lições.

| id (junta) | Texto |
|---|---|
| a42d4d46 (+b57c6b82, 9ecb7473) | Cliente pode pedir cadeiras juntas ou da frente (casal, idoso, criança de colo). Anote na observação da reserva; não prometa lugar. |
| 15429cf1 (+204c2f4b, 70a7e311, 4920b0e3) | Passagem para outra pessoa (parente que não usa WhatsApp): pergunte o nome de quem viaja e um telefone dela. Nunca use o nome do perfil de quem escreveu. |
| d1309384 (+2ec3f587, 0f5c956d, 6e7357b8, 5391d432) | Frete, objeto grande, buscar alguém fora da viagem ou encomenda: não confirme o serviço nem diga valor; passe para a equipe. |
| fd9ddf4e | Cliente pede horário de busca diferente: não prometa; informe o horário que o app dá e, se insistir, passe para a equipe. |

### 2.3 Dono (1)

da4142cc diz que, em Pirapemas, "Avenida Beira Rio" é a Provisória. A ativa a4c7eba5 diz Provisória = Av. Viriato
Correia, e d51b87b6 diz que "beira do rio" em Pirapemas é a beira do rio. Pergunta: **a Av. Beira Rio de Pirapemas é a
Provisória (Av. Viriato Correia)?** Sim → ativar como `operacao`; não → descartar.

### 2.4 Informativo (sem pergunta; valor é só informativo)

Preços citados nas propostas P1 que diferem de `neighborhood_pricing`: Araçagy (dito 100, tabela 90), São Raimundo
(80/90), Cidade Olímpica (90/80), Olho d'Água (100/90). Sem linha na tabela com o nome exato: Renascença II, Ivar
Saldanha, Divineia. Para quando o dono mexer na tabela.

---

## 3. Tarefas (`bot_tarefas`, 150)

| Tipo | Qtde | Idade | Causa medida | Decisão |
|---|---|---|---|---|
| `rotina_sem_rodar` `http_timeout:<hora>` | 92 | 15–23/12 | `fn_vigiar_tarefas` abre uma tarefa por hora com qualquer timeout do pg_net. Últimas 24 h: 2 timeouts de DNS (5 s) em 860 chamadas, 0 falhas de cron | Encerrar. Ruído |
| `rotina_sem_rodar` job 59 `fechar-pendencias-da-equipe` | 1 | 21/12 | Falha isolada; as últimas execuções deram certo | Encerrar |
| `revisor_rodada` falhou | 3 | 20–21/12 | `fn_clientes_para_revisar` estourou o tempo; desde então `revisar-reservas` rodou 2.879 vezes em 48 h sem falha | Encerrar |
| `mensagem_parada` | 2 | 15/12 | Mesma conversa, 8 dias atrás | Encerrar |
| `auditor` | 52 | 16–22/12 | ver abaixo | 49 encerrar, 3 reais |

**Auditor por categoria:** sem conversa (reserva lançada à mão) 11 · desembarque não dito 10 (desembarque não é exigido
para agendar, lição 182d1c94) · data/sentido 10 · ponto/endereço 14 · quantidade 4 · status 2 · outro 1. 35 são de
viagem que já passou; 4 de reserva cancelada.

**Reais (3) — a equipe confere antes da viagem:**
- ad76ef86 — cliente pediu Ida 23/12 e Volta 27/12; só a Ida existe. **Volta pode estar perdida.**
- 774c9ad0 — Volta 30/12 com endereço copiado de reserva antiga; o cliente mandou outro endereço depois.
- dc8f59e0 — cliente pediu para ficar só com uma das voltas (30/12 ou 02/01); a equipe perguntou e não houve resposta lançada.

Os outros futuros (0ae45cbc, f6a1b86d, b19b294b, a4d39c60) são desembarque ou quantidade sem efeito na busca; 18fbc1ff e
3968a4d7 são viagens de hoje já em andamento; 69fad09b está cancelada.

**Para não voltar (trabalho de `builder`):** `fn_vigiar_tarefas` só abrir `http_timeout` com 5+ timeouts na hora (ou 3
horas seguidas) e fechar sozinha a tarefa de rotina cuja execução seguinte deu certo; auditor não abrir achado para
"sem conversa" nem "desembarque não dito"; fechar sozinha tarefa de auditor quando a viagem passou.

---

## 4. Correções abertas (`bot_correcoes`, 52)

Nenhuma tem `caso_id`, `causa` ou `issue_numero`; todas são de 24/11 a 21/12, antes ou durante a leva de correções
de código.

| Grupo | Qtde | Coberto por | ids |
|---|---|---|---|
| Sentido errado / Ida não pedida | 13 | #553, #629/#634 (sentido pelo lugar), #759 (sentido pelo desembarque), #829 (cidade deduzida) | 125ba436 3ba8cdbf 8d7eb8be 50733f5a 0de43f2b 64e32c71 6de18cbd 9f32c96e a0593996 6466336d 90ab9639 5529e23d c3731b19 |
| Ponto/lugar | 8 | #418 (BR em Outros), #797 (bairro da tabela vira busca), #569/#818 (bairro parecido, palavra inventada), equivalências (Tirirical), ativa cc457108 | 6caf7b8a 36f47f8a b2ee7b35 4a3e1b36 f43f30d0 147fa081 71c73a9e bc819e87 |
| Agendado não lançou / pendência errada | 10 | #554/#555 (lança sozinho), #582 (hoje), #632 (reserva irmã), #804 (duplicidade) | 5fcdf3cd 9a7f96f3 61bad698 400db0d8 5fa5d887 7bc3ef35 d27237dd abfeb007 210d39d5 437676f4 |
| Data | 1 | #828 (dia corrigido) | 165f9066 |
| Data, 10 passagens inventadas | 1 | #775 (prova de quantidade) | 22abb16e |
| Vários passageiros / contato | 3 | #771, #779, #782, #785 | b060866d a22976d3 43f53514 |
| Cancelamento não feito | 4 | #689 (cancelamento do Arion), #678/#679 | 80618bcc 6744f814 0a7868f8 629dc83d |
| Transcrição ("Papirapemas") | 1 | #807 (transcritor conhece lugares) | 43fed862 |
| App (extra acima da lotação, quantidade) | 3 | #811 (lotação, quantidade, "Tornar extra") | 0efa6fd5 7129299c 4f0b5d7d |

**Decisão para os 44:** virar caso verificado (`rpc_caso_da_correcao`) e rodar a avaliação grátis (`avaliar.ts`). Passou
→ `corrigida` com o PR na nota; falhou → volta à lista de reais. Não fechar sem o caso: é a regra dos 99,9%.

**Descartar (1):** 2d42ce81 — contradiz 3ba8cdbf e 8d7eb8be sobre a mesma viagem. Pela ordem das paradas, embarque em
Cantanhede com desembarque no Retorno é Volta; as outras duas estão certas.

**Reais, sem código que cubra (7):**

| id | Erro | Próximo passo |
|---|---|---|
| 5daf7ee2, 8b2d4183 | Duas datas no mesmo pedido/Agendado, só uma lançada | caso + correção no leitor (cada data vira reserva) |
| 6ffc6e98, a14c86c2 | Encomenda da Volta com embarque e desembarque trocados | caso + regra no código: na encomenda, embarque é onde ela está |
| 69a9409c | "Sábado" dito na sexta, lançado sem confirmar qual sábado | caso; conferir se #828 já pergunta |
| fc57d776 | "Me buscar por último" (pedido) gravado como desembarque | caso; observação não é lugar |
| ec21506c | 21/12: atualização trocou o embarque certo | caso; é a mais nova, conferir contra #804 e #829 |

---

## 5. Dúvidas para o dono

1. A Av. Beira Rio de Pirapemas é a Provisória (Av. Viriato Correia)? (lição da4142cc)
2. Confirma fechar as viagens de 25/12 no app (0 reservas, a equipe já diz que não há viagem)?

## 6. SQL de limpeza (pronto, NÃO executado)

Rodar num `begin; ... ; commit;` e conferir as contagens indicadas antes do `commit`.

```sql
begin;
-- 6.1 Propostas descartadas (esperado: 99 linhas)
update bot_learnings set status = 'recusada', needs_review = false, reviewed_at = now()
where status = 'proposta' and left(id::text, 8) in (
 'd2aa9739','cce01041','a5ac38ca','b55c08a7','50555741','c356da5d','5e6daa98','9a9b5050','8fd19f4f','5f546aa4',
 '53696f64','98d2ec0d','c09114ef','45208277','f59daacc','0bda55ce','2d83dcfb','b16000f8','5fe89f38','123ae02c',
 'de302308','a5aa6faf','99da1feb','81251488','2b669dd8',
 '45301474','e48d9ef5','ae94835e','9c5a4a9a','c1b2165e','181f7399','d806889b','7917fb49','bde2825b','c67c934c',
 '2c6d40e3','d1862514','ffad9b37','c5f052b2','878c0737','309d1073','ba5880c7','e6ee7b51','20e98fb5','ba758738','c884e873',
 '939cedfa','d5fe2eca','9dcf3e2b','f6ebfdfa','39552c4d','17d7b717','013340d6','d378c168','41feb148','ac287779',
 'a81609ad','0a893c3b','17d4ef3c',
 '3d7f2051','296a40a8','ffc42939','91ff37e6','e2d39230','6d8bc181','e76e2a62','ee4a7d3c','e8b0cff9','80a545fd',
 '51904fb3','dcd76b17',
 '34057ed9','cb7a930b','da234276','0f861645','3947300c','2cf20064','9b669cf3','17182923','d9bd951b','cb62994d',
 '7cfb130e','51091c40','26e93809','37726451','03f76aa8','d98e22fa',
 '49484cda','aebf322a','d7b13d81',
 'b57c6b82','9ecb7473','204c2f4b','70a7e311','4920b0e3','2ec3f587','0f5c956d','6e7357b8','5391d432');

-- 6.2 Propostas reescritas (ficam 'proposta'; o dono aprova no app) (esperado: 4)
update bot_learnings set content = v.c, title = v.t, needs_review = true, updated_at = now()
from (values
 ('a42d4d46','Cadeiras juntas ou da frente','Cliente pode pedir cadeiras juntas ou da frente (casal, idoso, criança de colo). Anote na observação da reserva; não prometa lugar.'),
 ('15429cf1','Passagem para outra pessoa','Passagem para outra pessoa (parente que não usa WhatsApp): pergunte o nome de quem viaja e um telefone dela. Nunca use o nome do perfil de quem escreveu.'),
 ('d1309384','Frete, objeto grande ou encomenda','Frete, objeto grande, buscar alguém fora da viagem ou encomenda: não confirme o serviço nem diga valor; passe para a equipe.'),
 ('fd9ddf4e','Horário de busca diferente','Cliente pede horário de busca diferente: não prometa; informe o horário que o app dá e, se insistir, passe para a equipe.')
) v(i, t, c)
where status = 'proposta' and left(id::text, 8) = v.i;

-- 6.3 Ativas duplicadas (esperado: 3)
update bot_learnings set status = 'arquivada', updated_at = now()
where status = 'ativa' and left(id::text, 8) in ('fa7a27c6','6a0c4f52','da9c16c5');

-- 6.4 Ativas: sugestão de texto para o dono aceitar (esperado: 5; 4e8923b1 é só título, fc34e615 arquiva depois)
update bot_learnings set proposed_content = v.c, proposed_at = now()
from (values
 ('c8ac9347','Cliente pede vaga com origem e destino ("de Cantanhede pra São Luís amanhã"): consulte a vaga no app; havendo, peça só o endereço de busca.'),
 ('b1feac30','Pessoas em endereços diferentes: uma reserva por endereço, com o nome e o telefone de quem embarca em cada um. Na busca em casa, o bairro basta.'),
 ('8d5930b7','Endereço mandado em áudio vale depois de transcrito. Peça por escrito ou a localização só se a transcrição não trouxer o bairro ou o ponto.'),
 ('3e46b05c','Cliente diz que já marcou com alguém da empresa: confira no app. Se a reserva existe, confirme dia e ponto; se não, pergunte dia e sentido e lance.'),
 ('5f7b2a21','Cliente troca o ponto de embarque: altere a reserva e avise o cliente com o novo ponto e o horário do app.')
) v(i, c)
where status = 'ativa' and left(id::text, 8) = v.i;
update bot_learnings set title = 'Onde há busca em casa', updated_at = now()
where status = 'ativa' and left(id::text, 8) = '4e8923b1';

-- 6.5 Tarefas: encerrar tudo menos os 3 achados reais (esperado: 147)
update bot_tarefas set estado = 'cancelada', atualizado_em = now(),
  resultado = coalesce(resultado, '{}'::jsonb) || '{"encerrada_por":"auditoria-pendencias-841"}'::jsonb
where estado in ('aguardando_humano', 'falhou')
  and tipo in ('rotina_sem_rodar', 'revisor_rodada', 'mensagem_parada', 'auditor')
  and left(id::text, 8) not in ('ad76ef86', '774c9ad0', 'dc8f59e0');

-- 6.6 Correção contraditória (esperado: 1)
update bot_correcoes set status = 'descartada', updated_at = now(),
  nota_do_claude = 'Contradiz 3ba8cdbf e 8d7eb8be (mesma viagem); pela ordem das paradas é Volta. Auditoria #841.'
where status = 'aberta' and left(id::text, 8) = '2d42ce81';

-- 6.7 Viagens de 25/12 sem reserva (só depois do sim do dono, dúvida 2) (esperado: 2)
-- update trips t set status = 'cancelada' where trip_date = '2026-12-25' and status = 'agendada'
--   and not exists (select 1 from reservations r where r.trip_id = t.id and r.status::text <> 'cancelada');
commit;
```
