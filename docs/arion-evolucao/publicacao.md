# Publicação do Arion 2.0 (issue #841)

Nada disto foi aplicado ao produzir este documento. Cada etapa só começa depois de a anterior ser conferida. O dono autorizou
migrações e Edge Functions sem perguntar a cada uma (AGENTS §11); secrets continuam manuais.

## Pré-requisitos
1. PR do Arion verde no CI, incluindo o job *Banco (SQL)* (existe em `.github/workflows/ci.yml`: migrações 01 a última + `database/tests` + concorrência num Postgres descartável; só o teste 04b falha, de propósito, e o runner o trata como esperado; ver `execucao-sql.md`) e *Funções (Deno)*.
2. Rodada COMPLETA de avaliação do atendente sem erro novo (`feitos = ativos`) **antes** de publicar a mudança da lista de espera
   (meta 99,9%, AGENTS §8). Sem a rodada, essa mudança não vai; as demais podem ir. Rodar à noite e devagar (pesa no banco);
   usar leituras guardadas, sem teste pago.
3. `deno check` do SHA que será enviado (o deploy importa o commit).
4. Conferir `ls database/` (o último é o 237; **não existem 222 a 229**, a numeração salta de 221 para 230 de propósito: não procurar, não criar).

## Ordem obrigatória
1. **Migrações 193 -> 216, em ordem numérica (a continuação 217 -> 237 está na seção "Da 217 à 237", abaixo, e vem logo depois)** (a 215 troca o motor gravado no ensino e o ator de `rpc_ensinar_ao_bot`; a 216, depois da 215, agenda a retenção de 30 dias do texto das propostas e redefine `fn_proposta_confere_transicao` sobre a versão da 208: **nunca reaplicar a 208 depois da 216**). **Nunca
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

## Da 217 à 237: ordem segura, dependências, verificação e rollback

Nada disto foi aplicado ao escrever o guia (só leitura do repositório e dos docs `corretor-automatico.md`, `teto-agrupamento.md`,
`porta-de-cruzamento.md`; nenhuma consulta ao banco). **O que já está em produção não se deduz daqui**: antes de cada migração, o
agente confere no banco (`list_migrations` e o trecho da função que ela troca) e **pula** o que já consta. Regra herdada: nunca
reaplicar 196, 203, 204, 205, 207, 208 depois das suas sucessoras (ver acima).

### Mapa das migrações (todas aditivas e idempotentes; cada uma "NÃO aplicada" no cabeçalho)
| Grupo | Arquivos | O que faz | Requer |
|---|---|---|---|
| Corretor | 217, 218, 219, 220, 221 | livro-razão `corretor_decisoes`, chave no Vault, `settings.corretor` (ligado, **sombra**), corrigir/registrar/desfazer, disparo (cron 15 min), perguntar, consolidar/relatório/freio | 159, 161, 173, 193, 195, 196 (217); 217 (218-220); 211 (218, 220); 142, 148, 160, 161, 192, 204, 217-220 (221) |
| Vigia e auditor | 230, 232, 233 | tarefas de ruído, categoria estruturada do auditor, fechamento de tarefas obsoletas (cron 10 min) | 173 e 163 (230); 173 e 230 (232); 162, 163/230, 173 (233) |
| Corretor, ajustes | 231, 235 | piso do orçamento de erro (denominador 1.000); pergunta por código | 221 (231); 220 (235) |
| Atendente | 234, 236 | trava por conversa (`bot_conversa_trava`); `bot_operacoes.dados` + retomada | nenhuma (234); 159, 193, 213 (236) |
| Cruzamento | 237 | porta de cruzamento da cidade da Volta, gatilho `trg_1_porta_de_cruzamento` **em sombra** | 77, 78, 66, 10 |

### Ordem de aplicação (parar na primeira que falhar)
1. Terminar a 216 (se faltar algo da seção anterior).
2. **217 -> 218 -> 219 -> 220 -> 221** (nesta ordem: cada uma usa a anterior).
3. **230 -> 231 -> 232 -> 233** (a 231 só depende da 221; a 232 da 230; a 233 da 230).
4. **234**.
5. **235** (depois da 220).
6. **236**.
7. **237**.
Ordem numérica simples já satisfaz tudo (nenhuma depende de número maior). Depois de cada uma: conferir efeito e registrar em `list_migrations`.

**Verificação por migração (só leitura, após aplicar):**
- 217: tabela `corretor_decisoes` existe sem grant para `anon`; `settings.corretor` com `ligado=true`, `modo='sombra'` e categorias em sombra; `rotinas_chaves` tem `corretor`.
- 218/220/235: funções `fn_corretor_corrigir`, `fn_corretor_perguntar` existem; 220 criou `aviso_liberado` e `pergunta_liberada` = **false** em `settings.corretor`.
- 219: `fn_corretor_disparar()` devolve motivo de não disparar (sem segredos do dono ela não faz nada); cron `disparar-corretor` agendado.
- 221/231: crons de consolidar (06:40) e relatório (07:40); `fn_corretor_freio()` devolve `denominador`.
- 230/232/233: `fn_auditor_registrar` aceita `p_categoria`/`p_gravidade` e a assinatura antiga de 4 argumentos sumiu; cron `fechar-tarefas-obsoletas`.
- 234: tabela `bot_conversa_trava`; `fn_conversa_trava_pegar` e `_soltar` só para `service_role`.
- 236: colunas `bot_operacoes.dados` e `dados_apagados_em`; `rpc_operacao_registrar` com a mesma assinatura; cron diário 03:55.
- 237: `settings.porta_cruzamento` com `modo='sombra'`; gatilho `trg_1_porta_de_cruzamento` em `reservations`; `porta_cruzamento_decisoes` recebendo linhas e **nenhuma recusa** `PORTA_CRUZAMENTO` (em sombra nunca barra).

### Dependências críticas (o que não pode ser invertido)
- **234 antes de ligar `BOT_ESPERA_TETO_FATOR`** (secret manual do dono). Sem a 234 e com o fator ligado, a chamada da trava falharia; o código trata RPC com erro como "cede como antes do teto", mas o teto não funcionaria. Padrão do fator: **desligado**; ligar só depois de `chatwoot-bot` publicado e da 234 verificada, começando por um valor pequeno (ex.: 4, como o doc do teto).
- **236 antes de publicar `chatwoot-bot` e `assistente`.** O código novo envia `d` em `rpc_operacao_registrar` e o assistente chama `rpc_operacao_dados_para_retomada`; sem a 236 o assistente erra ao retomar. Ordem das funções continua: `chatwoot-bot`, `assistente-voz`, `assistente` por último (janela perigosa descrita acima).
- **237 em modo sombra.** Ela só carimba o veredito. Passar `modo` ou a categoria `cidade_volta` para `aplicar` é decisão posterior, depois de 3 dias de sombra com o atrito medido e **da rodada de avaliação aprovada**; nunca na publicação.
- **Chaves `aviso_liberado` e `pergunta_liberada` ficam `false`** (padrão da 220). Com elas `false`, o Corretor decide e grava, mas **não envia nada ao cliente**. Só o dono as liga (AGENTS §8: mensagem ao cliente depende dele). Para o aviso é a tarefa `comunicacao` "aguardando liberação" que fica na fila.
- **Edge Function `corretor` só depois de 217 a 221 e 235** (usa `fn_corretor_fila`, `fn_corretor_corrigir`, `fn_corretor_perguntar`, `fn_corretor_registrar`). `verify_jwt = false` (autenticada pelo cabeçalho `x-rotina`, como `revisor-reservas`); por isso a verificação abaixo é essencial.
- 231 depois da 221; 232 depois da 230; 233 depois da 230; 235 depois da 220 (já cobertas pela ordem numérica).

### Segredos e passos manuais do dono (nunca por agente, nunca em chat, issue ou PR)
1. Criar a rotina "Corretor de reservas" na nuvem e colar o prompt (`corretor-automatico.md` §2.1).
2. Variável `CORRETOR_TOKEN` no ambiente da rotina = segredo `rotina_corretor_token` do Vault (criado pela 217).
3. No Vault: `corretor_routine_id` e `corretor_fire_token` (do gatilho de API da rotina). **Sem eles `fn_corretor_disparar` não dispara**: é o freio natural para publicar tudo e só "ligar" quando o dono quiser.
4. Secret `BOT_ESPERA_TETO_FATOR` (só depois da 234), e, se quiser, os demais secrets da função publicada.
5. Decidir quais categorias saem de `sombra` para `aplicar` (depois de 7 dias e 40 decisões `corrigir` em sombra, concordância >= 95%, `corretor-automatico.md` §8) e quando ligar `aviso_liberado`/`pergunta_liberada`.

### Edge Functions: o que publicar e como conferir (AGENTS §11)
`deno check` do commit antes; `deno test supabase/functions/_shared` verde. Ordem: `corretor` (nova, só depois das 217-221 e 235), `chatwoot-bot`, `assistente-voz`, `assistente`.
- Verificação de cada uma: **GET -> 405**; **POST sem assinatura/login/chave -> 401** (`corretor`: sem `x-rotina`; `chatwoot-bot`: sem assinatura; `assistente`: sem login).
- `corretor` com chave e modo `simular` (se o deploy o permitir) devolve a decisão **sem gravar**; em sombra a decisão fica `sombra` e a reserva não muda.
- Depois: contar ao dono o que foi publicado.

### Rollback por passo
- **Migrações 217-221, 235**: não há "desfazer". Desligar o efeito: `settings.corretor.ligado=false` (ou `modo='sombra'`), `cron.unschedule('disparar-corretor')` e dos de consolidar/relatório; `corretor_decisoes` nunca recebe `DELETE` (guarda o antes/depois, `rpc_corretor_desfazer` reverte uma correção aplicada). Para 235, migração nova restaurando o corpo da 220 (guardado com `pg_get_functiondef` antes).
- **230, 232, 233**: migração nova com o corpo anterior (guardar `pg_get_functiondef` de `fn_vigiar_tarefas`, `fn_auditor_registrar` antes); a 233 desliga com `cron.unschedule('fechar-tarefas-obsoletas')`. Atenção: a 232 removeu a assinatura de 4 argumentos.
- **231**: migração que devolve o denominador à contagem real (só corpo de função).
- **234**: não reativar o fator (`BOT_ESPERA_TETO_FATOR` removido) já volta ao comportamento anterior; a tabela pode ficar.
- **236**: coluna `dados` nula não atrapalha; parar o uso é republicar a versão anterior das funções; o cron de apagar dados pode ser desagendado. A assinatura de `rpc_operacao_registrar` não mudou.
- **237**: `settings.porta_cruzamento` -> `modo='sombra'` (ou categoria `desligada`) volta a nunca barrar; em último caso `drop trigger trg_1_porta_de_cruzamento on reservations` (em sombra ele não barra, então só se o cálculo pesar). Guardar o corpo anterior de qualquer função trocada.
- **Edge Functions**: republicar o commit anterior; ordem inversa da publicação (`assistente`, `assistente-voz`, `chatwoot-bot`, e `corretor` por último, que pode simplesmente ficar sem gatilho: sem os segredos do Vault ninguém o chama).
- **Regra geral**: antes de cada migração guardar o `pg_get_functiondef` do que ela troca e o valor de `settings` afetado.

### O que fica TRAVADO até a rodada COMPLETA de avaliação aprovada (`feitos = ativos`, sem erro novo)
Meta 99,9% (AGENTS §8): a infraestrutura acima (migrações, Edge Functions, sombra, chaves em `false`) pode ir; **o comportamento do atendente não**.
- Qualquer mudança no leitor do Agendado e nas instruções do atendente: A1 e A3 (lista de espera, travas e confirmações), **comunicação** nova ao cliente, **cidade da Volta** (a 237 só carimba em sombra; o modo `aplicar` e qualquer frase nova de instrução esperam), e a regra de **datas** (dia corrigido). Medir antes e depois; diferença -> repetir o caso 5 vezes na versão nova e na antiga.
- `modo='aplicar'` do Corretor (por categoria), `aviso_liberado` e `pergunta_liberada` em `true`, `BOT_ESPERA_TETO_FATOR` ligado, e a porta de cruzamento em `aplicar`.
- A rodada roda à noite e devagar (pesa no banco), com leituras guardadas, sem teste pago. Auto-merge só depois dela.
