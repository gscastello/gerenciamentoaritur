# Casos de cancelamento (issue #628) — roteiro, NÃO executar sem o dono

Depois de aplicar `148-caso-com-cancelamento.sql`, os 4 cancelamentos que o revisor ignorou viram casos
verificados com `acao: "cancelar"`. Os ids curtos abaixo são das correções em `bot_correcoes`
(`id::text like '<curto>%'`): `6744f814`, `80618bcc`, `629dc83d`, `0a7868f8`. Nada de nome, telefone ou endereço aqui.

Para cada uma, quem corrige (skill `corrigir-bot`, SQL do dono) lê a conversa, confere a **prova literal** do pedido de
desistência e o dia/sentido da reserva-alvo, e roda:

```sql
select rpc_caso_da_correcao(
  (select id from bot_correcoes where id::text like '<curto>%'),
  '[{"acao":"cancelar","trip_date":"AAAA-MM-DD","direction":"ida|volta"}]'::jsonb,
  null,   -- p_mensagem_id: só se a marca não for achada sozinha
  false   -- p_pendente_ok
);
```

- Prova clara: o caso fica `verificado = true` (a RPC já grava assim).
- Sem certeza do dia/sentido ou se o cliente desistiu mesmo: em vez de `cancelar`, use
  `'[{"acao":"perguntar","motivo":"<por que não dá para cancelar sem perguntar>"}]'` e avise o dono.
- Se a RPC responder "Correção desta área não vira caso" (áreas aceitas na 151), a correção tem outra `area`: avise o dono, não
  force.
- Confira depois: `select id, esperado, verificado from bot_casos where observacao like '%correção <id>%';`
