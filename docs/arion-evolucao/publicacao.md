# Publicação do Arion 2.0 (issue #841)

Nada disto foi aplicado ao produzir este documento. Cada etapa só começa depois de a anterior ser conferida. O dono autorizou
migrações e Edge Functions sem perguntar a cada uma (AGENTS §11); secrets continuam manuais.

## Pré-requisitos
1. PR do Arion verde no CI, incluindo o job SQL local (Postgres do `execucao-sql.md`) e *Funções (Deno)*.
2. Rodada COMPLETA de avaliação do atendente sem erro novo (`feitos = ativos`) **antes** de publicar a mudança da lista de espera
   (meta 99,9%, AGENTS §8). Sem a rodada, essa mudança não vai; as demais podem ir. Rodar à noite e devagar (pesa no banco);
   usar leituras guardadas, sem teste pago.
3. `deno check` do SHA que será enviado (o deploy importa o commit).
4. Conferir `ls database/` (o último é o 214).

## Ordem obrigatória
1. **Migrações 193 -> 214, em ordem numérica.** **Não reaplicar a 196 nem a 203** (já aplicadas em produção; reaplicar redefine
   executor e portão). Antes de cada uma, conferir no banco o que ela troca; depois, verificar o efeito (função/coluna existe,
   `list_migrations`). Parar na primeira que falhar.
2. **Edge Functions**, nesta ordem: `assistente`, `assistente-voz`, `chatwoot-bot`. Depois de cada uma: GET 405 e POST sem
   assinatura/login 401. `chatwoot-bot` sai de um commit com tudo o que já está no ar.
3. **Só então o merge do frontend** (squash; a Vercel publica a `main`). O painel e os cartões dependem das RPCs 209/210 e dos
   modos novos da `assistente`: frontend antes disso mostraria erro.

## Rollback por etapa
- **Frontend**: reverter o merge (revert na `main`) ou promover o deploy anterior na Vercel. Ou só esconder a tela (abaixo).
- **Edge Functions**: republicar o commit anterior de cada função (o SHA do que estava no ar fica no registro do deploy);
  `chatwoot-bot` primeiro, depois `assistente-voz`, depois `assistente`.
- **Migrações**: são incrementais e idempotentes; não há "desfazer" automático. Reverter = migração nova que restaura o corpo
  anterior da função (copiado do banco antes de aplicar) ou desliga o uso (ex.: `bot_licoes_trava` continua `off`). Para dado:
  cancelar é `UPDATE status`, nunca `DELETE`. Guardar o `pg_get_functiondef` das funções trocadas antes de cada migração.

## Ligar e desligar a tela
- Chave `settings.arion_tela = {"papeis": [...]}`. Sem a chave = só admin. Admin sempre vê (`arionVisivel`).
- Ligar para a equipe: `papeis: ["admin","atendente","financeiro"]` (tela de Sistema ou `useSettings.setArionTela`).
- Desligar para todos menos o admin: `papeis: []`, em tempo real, sem deploy.
- O Assistente anterior (botão flutuante / folha do Início) nunca depende da chave: é o fallback e continua funcionando com a
  tela desligada.
