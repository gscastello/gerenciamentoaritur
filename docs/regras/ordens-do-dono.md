# Ordens do dono: o que o sistema impõe e o que ainda é só intenção

Registro máquina-legível: [`ordens-do-dono.json`](ordens-do-dono.json). Conferido no CI por
`supabase/functions/_shared/ordensDoDono.test.ts` (job *Funções (Deno)*). Issue #841.

Reconstruído em 24/12/2026 a partir das mensagens do dono nas conversas (set. a dez./2026), da memória do Claude,
do `AGENTS.md`, de `docs/regras/` e de `docs/arion-evolucao/`. Sem dado real de passageiro: os casos são descritos
de forma genérica.

## O que cada classe quer dizer

| Classe | Quer dizer | Quantas |
|---|---|---|
| **A** | O código, o banco ou o CI **impõem**: tem um teste que falha se a ordem for quebrada | 55 |
| **B** | Está escrita numa regra (AGENTS, docs) ou só no código, **sem teste** que segure | 34 |
| **C** | Só na memória do Claude: **nunca virou regra** do projeto | 13 |
| **D** | **Contradita** pelo código de hoje ou por erro que **voltou** depois de "resolvido" | 6 |
| | **Total** | **108** |

Metade das ordens (53) ainda não é imposta. Seis delas já falharam de novo depois de serem dadas como resolvidas.
Algumas das A só conferem o **texto das instruções** da IA (tipo `teste-de-instrucao`: O-023, O-033 e O-041). Elas
impedem que a instrução seja apagada, mas não provam o comportamento.

## As 10 mais críticas em dívida

1. **O-001 (D)**: cruzar tudo antes de qualquer ação (mapa, histórico do cliente e do app, base). O cruzamento
   existe só no leitor do Agendado e no revisor. O atendente, o corretor e o Assistente gravam sem ele. Em 24/12 uma
   Volta foi lançada e confirmada na cidade errada. **Imposição:** uma porta de cruzamento única na camada de
   gravação, usada por todos os motores, e um teste de contrato que falha se algum motor gravar sem passar por ela.
2. **O-002 (D)**: a cidade da Volta nunca sai do nome da rua. O teste #629 já existia e o erro voltou em 24/12
   pelo Agendado (corrigido no #853). **Imposição:** a mesma porta da O-001, mais o caso guardado no banco de casos.
3. **O-035 (D)**: ler errado o que está escrito é inadmissível. A leitura errada estava em cerca de 5% em 01/12 e
   houve casos novos em 21/12 e 24/12. **Imposição:** prova por campo obrigatória na gravação: campo sem citação
   literal do cliente não grava.
4. **O-034 (D)**: pedido de cancelamento tem de ser cumprido. Dois casos reais, um deles por áudio, ficaram na
   agenda mesmo com o teste de desistência no CI. **Imposição:** caso de regressão com áudio transcrito e uma
   sentinela que abre tarefa quando há desistência na conversa e a reserva continua ativa.
5. **O-012 (B)**: meta de 99,9%, sem publicar sem a avaliação completa. A avaliação existe
   (`scripts/simulador/avaliar.ts`), mas o CI não a exige. **Imposição:** check de CI que exige o resultado da
   avaliação, com o SHA do PR, quando o diff toca o leitor, o atendente, o revisor ou as conferências.
6. **O-013 (B)**: todo erro relatado vira caso antes do conserto. **Imposição:** `fix(bot)` sem teste ou caso
   novo falha no CI.
7. **O-104 (C)**: toda explicação do dono entra nas regras na hora, sem ele ter de repetir ("Tropical",
   "lotado", "só o bairro" foram repetidos). **Imposição:** o processo abaixo e este registro.
8. **O-007 (B)**: "de volta" sem o dia é a Volta do mesmo dia, mas sempre confirmar. **Imposição:** teste na
   conferência do atendente (Volta sem dia escrito vira pergunta).
9. **O-010 (B)**: "hoje" = Volta por hábito só para quem tem esse costume. Os outros clientes recebem a pergunta.
   **Imposição:** teste com e sem costume.
10. **O-026 (B)**: toda ação que muda reserva avisa o cliente. **Imposição:** teste de contrato que exige, em todo
    caminho que grava, o aviso ou o motivo de não avisar.

Logo depois vêm: O-044 (tabela de preço só com bairro, constraint no banco), O-045 ("Tropical" = Jardim Tropical,
nunca registrado), O-050 (quantidade pelo contexto), O-087 (nenhum dado de passageiro no GitHub, check no CI),
O-054 ("lotado" da equipe não vale) e O-101 (publicar de um commit com tudo o que está no ar).

As outras contradições: **O-067**, porque a instrução do atendente permite "no máximo um emoji" e o dono pediu sem
emojis. **O-068**, porque a janela de silêncio continua em 10 minutos e o dono achou tempo demais.

## Processo (vale a partir de 24/12/2026)

- **Toda ordem nova do dono entra no registro no mesmo dia**, com id novo (`O-109`, …), texto fiel e curto, data e
  fonte. Ela entra como **A** só junto com o teste que a impõe, no mesmo PR. Se não der para impor no dia, entra
  como B ou C com a `proposta` de imposição e a prioridade.
- Ordem que falhar de novo vira **D** com a `evidencia`. Ela só volta para A quando o teste que pegaria o erro
  estiver no CI.
- Ordem nova que contradiz uma antiga: a antiga é reescrita, sem ficar duplicada, e a `fonte` passa a citar as
  duas datas.
- `ordensDoDono.test.ts` falha se uma ordem A apontar para arquivo ou teste que não existe, ou se faltar `proposta`
  numa B/C/D. Ele também lista a dívida no log do CI. Apagar ou renomear um teste que segura uma ordem quebra o CI.
- Ninguém põe dado real de passageiro aqui: o repositório é público.
