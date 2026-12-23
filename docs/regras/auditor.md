# Auditor de reservas na nuvem (v1, sombra)

Confere cada reserva contra a conversa e só anota (`database/173`). Não muda reserva nem manda mensagem.
Achado vira tarefa do bot (`tipo = 'auditor'`, `aguardando_humano`).

A rotina "Auditor de reservas" já existe (criada em 16/12, `trig_018u7qAafcGx6egDVEYVAZNu`, Sonnet, sem
conectores), no mesmo ambiente dos resumos. O `auditor_routine_id` já está no Vault. Para ligar, só o dono:

1. No ambiente da rotina, criar a variável `AUDITOR_TOKEN` com o segredo `rotina_auditor_token` do Vault.
2. Na rotina, adicionar o gatilho de API e guardar o token no Vault como `auditor_fire_token`.

Sem o token de disparo, nada roda. O texto do prompt vive na própria rotina.

## Categoria e gravidade do achado (`database/232`)

A rotina deve mandar, em `fn_auditor_registrar`, `p_categoria` e `p_gravidade` (opcionais):

- `p_categoria`: `real` (problema que a equipe precisa resolver: abre tarefa) | `sem_conversa` | `desembarque` | `ruido` | `outro` (só registram, sem tarefa).
- `p_gravidade`: `baixa` | `media` | `alta` (vale na tarefa de categoria `real`).

Sem categoria (auditor antigo) ou com valor desconhecido, o banco usa a regex de texto livre da 230 como rede de segurança. Não dependa dela: envie a categoria.
