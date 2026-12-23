# Publicação do Arion 2.0 (issue #841)

Nada disto foi aplicado ao produzir este documento. Cada etapa só começa depois de a anterior ser conferida. O dono autorizou
migrações e Edge Functions sem perguntar a cada uma (AGENTS §11); secrets continuam manuais.

## Pré-requisitos
1. PR do Arion verde no CI, incluindo o job *Banco (SQL)* (existe em `.github/workflows/ci.yml`: migrações 01 a última + `database/tests` + concorrência num Postgres descartável; só o teste 04b falha, de propósito, e o runner o trata como esperado; ver `execucao-sql.md`) e *Funções (Deno)*.
2. Rodada COMPLETA de avaliação do atendente sem erro novo (`feitos = ativos`) **antes** de publicar a mudança da lista de espera
   (meta 99,9%, AGENTS §8). Sem a rodada, essa mudança não vai; as demais podem ir. Rodar à noite e devagar (pesa no banco);
   usar leituras guardadas, sem teste pago.
3. `deno check` do SHA que será enviado (o deploy importa o commit).
4. Conferir `ls database/` (o último é o 216).

## Ordem obrigatória
1. **Migrações 193 -> 216, em ordem numérica** (a 215 troca o motor gravado no ensino e o ator de `rpc_ensinar_ao_bot`; a 216, depois da 215, agenda a retenção de 30 dias do texto das propostas e redefine `fn_proposta_confere_transicao` sobre a versão da 208: **nunca reaplicar a 208 depois da 216**). **Nunca
   reaplicar a 196 nem a 203 depois da 207** (nem a 204, a 205 ou a 207 depois da 215, nem a 208 depois da 216): a 207 é a última definição de
   `rpc_assistente_decidir` e `rpc_assistente_propor` (a 214 redefine só a segunda), e reaplicar a 196/203 devolve as versões sem
   memória, sem a trava de propostas e sem a 215. Se 196/203 já estão em produção, **pule** os dois arquivos e aplique só o que falta. Antes de cada uma, conferir no banco o que ela troca; depois, verificar o efeito (função/coluna existe,
   `list_migrations`). Parar na primeira que falhar.
2. **Edge Functions**, nesta ordem: `chatwoot-bot`, `assistente-voz`, e **`assistente` por último**. Depois de cada uma: GET 405 e
   POST sem assinatura/login 401. `chatwoot-bot` sai de um commit com tudo o que já está no ar.
3. **Merge do frontend logo em seguida** (squash; a Vercel publica a `main`). O painel e os cartões dependem das RPCs 209/210 e
   dos modos novos da `assistente`: frontend antes disso mostraria erro.

### Janela perigosa entre o passo 2 e o 3
A `assistente` NOVA recusa `modo:"executar"` com 400 `ATUALIZE_O_APP` (`supabase/functions/assistente/index.ts`), e o app ANTIGO
(o que está na `main`) é quem manda `modo:"executar"` ao confirmar uma proposta. Logo, do deploy da `assistente` até a Vercel
publicar o frontend novo, **quem usa o app antigo fica sem confirmar propostas** (vê a mensagem, nada é gravado; consultas e o resto
seguem). Para encolher a janela:
- publique `assistente` por último e dê o merge do frontend em seguida (a janela vira o tempo do build da Vercel, 1 a 3 min);
- antes, confirme que o preview do PR do frontend está verde e pronto (build já testado);
- faça em horário de pouco uso; depois do merge, quem estava com o app aberto precisa recarregar a página (o aviso já pede isso).

Inverter (frontend antes) é pior: o app novo chamaria modos que a `assistente` antiga não tem.
**Ação se algo falhar na janela** (build da Vercel falhou ou passou de ~5 min): republicar o commit ANTERIOR da `assistente` (a antiga
aceita `executar`) e o app antigo volta a confirmar na hora; depois investigar o frontend. Se o frontend já subiu e a `assistente`
precisa voltar, reverter também o merge (ou promover o deploy anterior na Vercel), porque o app novo não fala com a antiga.

## Rollback por etapa
- **Frontend**: reverter o merge (revert na `main`) ou promover o deploy anterior na Vercel. Ou só esconder a tela (abaixo).
- **Edge Functions**: republicar o commit anterior de cada função (o SHA do que estava no ar fica no registro do deploy);
  `assistente` primeiro (é a que o app antigo precisa), depois `assistente-voz`, depois `chatwoot-bot`.
- **Migrações**: são incrementais e idempotentes; não há "desfazer" automático. Reverter = migração nova que restaura o corpo
  anterior da função (copiado do banco antes de aplicar) ou desliga o uso (ex.: `bot_licoes_trava` continua `off`). Para dado:
  cancelar é `UPDATE status`, nunca `DELETE`. Guardar o `pg_get_functiondef` das funções trocadas antes de cada migração.

## Ligar e desligar a tela
- Chave `settings.arion_tela = {"papeis": [...]}`. Sem a chave = só admin. Admin sempre vê (`arionVisivel`).
- Ligar para a equipe: `papeis: ["admin","atendente","financeiro"]` (tela de Sistema ou `useSettings.setArionTela`).
- Desligar para todos menos o admin: `papeis: []`, em tempo real, sem deploy.
- O Assistente anterior (botão flutuante / folha do Início) nunca depende da chave: é o fallback e continua funcionando com a
  tela desligada.
