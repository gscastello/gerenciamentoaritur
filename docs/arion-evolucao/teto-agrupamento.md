# Teto do agrupamento de mensagens: trava por conversa (§3.8, #841)

Estado: banco pronto (`database/234-trava-por-conversa.sql`, NÃO aplicada em produção). `_shared/agente.ts` já usa o contrato quando
`BOT_ESPERA_TETO_FATOR` está ligado (padrão: desligado, sem chamar a trava). Variante do fluxo abaixo: a trava é pega DEPOIS da espera
(`debouncePuro.passoDaTrava`, ttl 120 s); quem acha a trava ocupada não encerra, espera ela soltar (até 130 s), relê a conversa e fica calado
se o bot já respondeu depois da sua mensagem. Assim a mensagem que chega enquanto o outro gera a resposta não se perde. RPC com erro = cede
como antes do teto.

## Por que
O agrupamento espera `BOT_ESPERA_MS` (5 s) e reinicia a cada mensagem nova. Sem teto, quem digita sem parar adia a resposta sem limite; com teto
(`BOT_ESPERA_TETO_FATOR` x janela) duas execuções da função podem acordar ao mesmo tempo para a mesma conversa e responder duas vezes. A trava
garante que só um processador por conversa junta e responde.

## Contrato (só `service_role`, chamado pela Edge Function)
- `fn_conversa_trava_pegar(p_conversa text, p_dono text, p_ttl_seg int default 60) -> jsonb {pegou, dono, expira_em}`
  - `p_conversa`: chave estável da conversa (id da conversa do Chatwoot em texto, ou o id de `whatsapp_conversations`; use sempre a mesma).
  - `p_dono`: identificador único da execução (ex.: id da invocação ou `crypto.randomUUID()`).
  - Atômica. Livre ou expirada: `pegou = true`. Segura por outro dono: `pegou = false` e `dono` mostra quem. O MESMO dono pegando de novo é
    idempotente e RENOVA o prazo (use para estender a trava enquanto espera novas mensagens).
  - `p_ttl_seg` é limitado a 5..600 s. Escolha ttl >= teto da espera + tempo da resposta, e renove se passar.
  - Entrada vazia: `{pegou:false, erro:'DADOS_INVALIDOS'}`.
- `fn_conversa_trava_soltar(p_conversa text, p_dono text) -> boolean`: só o dono solta (ou qualquer um, se já expirou). Solte no `finally`, depois de gravar a resposta.

## Fluxo sugerido no processador
1. Chegou mensagem: `pegar(conversa, eu, ttl)`. `pegou = false` -> outro processador já cuida da conversa: grave a mensagem e encerre (ele a vê ao reler o histórico).
2. `pegou = true`: espere a janela, relendo o histórico; a cada rodada `pegar(conversa, eu, ttl)` de novo (renova).
3. Pare de esperar quando a janela passar sem mensagem nova OU o total esperado chegar a `BOT_ESPERA_TETO_FATOR x janela` (esse é o teto).
4. Responda, então `soltar(conversa, eu)`. Se a função morrer, a trava expira sozinha em `ttl`; a próxima mensagem retoma.
5. Só depois disso ligue `BOT_ESPERA_TETO_FATOR` (ex.: 4).

## Limites conhecidos
- É uma trava de tempo (lease), não um lock de transação: um processador mais lento que o `ttl` pode perder a trava; renove enquanto espera e use `idempotency` da resposta (`wa_message_id`).
- Linhas expiradas ficam na tabela (uma por conversa, reaproveitada); não há limpeza agendada.
- Teste: `database/tests/50-trava-por-conversa.sql`. A corrida real entre duas conexões não está no `sql-local-concorrencia.mjs`: a atomicidade vem do `insert ... on conflict`.
