# Auditor de reservas na nuvem (v1, sombra)

Confere cada reserva contra a conversa e só anota (`database/173`). Não muda reserva nem manda mensagem.
Achado vira tarefa do bot (`tipo = 'auditor'`, `aguardando_humano`). Achado `erro` em viagem de hoje ou futura
também abre uma pendência na fila do app (`support_tickets`, `meta.origem = 'auditor'`, com `reservation_id`), sem
repetir enquanto houver uma aberta para a reserva; `duvida` fica só na tarefa (`database/179`).

A rotina "Auditor de reservas" roda desde 16/12 (`trig_018u7qAafcGx6egDVEYVAZNu`, Sonnet, sem conectores), no mesmo
ambiente dos resumos. O `disparar-auditor` (cron, 15 min) só dispara se houver reserva na fila e os segredos
`auditor_routine_id` e `auditor_fire_token` no Vault; a rotina usa a variável `AUDITOR_TOKEN` (segredo
`rotina_auditor_token`). O texto do prompt vive na própria rotina.
