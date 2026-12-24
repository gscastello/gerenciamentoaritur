# Plano — Fase 3 do Arion: a tela ARION (Issue #841)

Base: prompt mestre §5 (inteira), §9, §10, §12 (Fase 3) e §14.8; `AGENTS.md` §4/§5; `docs/regras/visual.md`; estado do código em
22/12/2026 (worktree `feature/841`, depois de `e63f237`). Só planejamento: nenhum código foi alterado.
Nada de avaliação paga (a Fase 3 não toca o leitor do Agendado nem prompts do atendente). Nada de dado de passageiro em arquivo,
teste ou mock (dados sintéticos).

## 0. O que já existe e será reaproveitado (conferido)

| Peça | Onde | Uso na Fase 3 |
|---|---|---|
| Conversa da equipe (estado, sessão, cartões por `proposta_id`) | `hooks/useAssistente.js` via `AssistenteProvider` (`app/assistente/contexto.jsx`) | **A mesma conversa** alimenta a tela ARION e a folha antiga (fallback sem perder o que foi dito). |
| Estado do cartão | `domain/assistente.js` (`estadoDoCartao`, `cartaoDaDecisao`, `cartaoRestaurado`, `marcarSubstituidas`) | Reaproveitado; ganha a conferência com o servidor (passo 1.2). |
| Decidir por id | `assistenteService.decidir` → Edge `assistente` `modo:"decidir"` → `rpc_assistente_decidir` (196) | Confirmar/Cancelar do cartão novo. Replay seguro em dois toques. |
| Voz | `hooks/useVoz.js` (gravador + `modo:"transcrever"`), `useLeituraEmVoz`, `Onda` em `assistente/Campo.jsx` | Microfone da tela ARION (viável: é só o hook). |
| Histórico no servidor | `rpc_assistente_historico(p_actor, p_limite)` (201), **só `service_role`** | Precisa de um modo na Edge Function (passo 1.1). |
| Leitura da proposta pelo app | `assistente_propostas`: `grant select to authenticated`, policy `user_id = auth.uid()` ou admin (193) | O app relê o estado real dos cartões **direto**, sem modo novo. |
| Roteador | `_shared/roteador.ts` (`ROTAS`, `natureza` consulta/preparacao/execucao, `motor`) | Fonte do indicador de autonomia (passo 1.1). |
| Movimento | `ui/motion` (`FadeIn`, `Stagger`, `Presence`, `Skeleton`, `ProgressBar`, `Spinner`, `useReducedMotion`), `ui/FolhaDeBaixo` | Toda entrada/saída/carregamento. Nada de keyframe solto fora do CSS escopado do personagem. |
| Chave de recurso | `settings` (chave/valor, leitura por todos, escrita só admin, tempo real) via `useSettings` | `arion_tela` liga a tela por papel, sem migração. |

## 1. Decisões de arquitetura

1. **Destino novo, nada substituído.** Tela `arion` entra em `TAB_ROLES`/`NAV_ITENS` **no fim da lista** (vai para o "Mais" no
   celular; a barra de baixo de admin e atendente não muda). O Início não muda: o `QuickActionsFab` do Início continua abrindo a
   folha antiga. O botão flutuante "Assistente" continua em todas as telas, **menos** na tela ARION (cobriria a entrada).
2. **Chave de recurso** `settings.arion_tela = { papeis: string[] }`. Sem a chave = `["admin"]` (piloto só com o dono). Desligar =
   `papeis: []` (rollback instantâneo, em tempo real, sem deploy). O Assistente antigo nunca depende da chave (fallback, §12 Fase 6).
3. **Roteamento do chat: ponto único = Edge Function `assistente`** (já passa cada ferramenta por `rotear` + `autorizar`). A IA
   continua escolhendo a ferramenta; o código só confere. **Um modo novo só: `historico`.** Não há modo `autonomia`: o nível vem do
   que o servidor já sabe (rotas usadas + estado da proposta), devolvido na resposta do `conversar`.
4. **Cartão = estado persistido.** Ao abrir a tela, ao voltar o foco da aba (`visibilitychange`) e quando vence `expira_em`, o hook relê
   `assistente_propostas (id, estado, expira_em, motivo)` dos cartões `aguardando`/`executando`. Estado terminal do servidor vence o
   local; botões só em `aguardando` não vencida. Sem resposta do servidor ao decidir = cartão volta a `aguardando` com aviso (o replay
   do 196 torna repetir seguro) — nunca "sucesso" incerto.
5. **"Corrigir" é só interface**: preenche a entrada com `Corrija a proposta: ` e foca; a proposta segue `aguardando`. A IA recebe a
   proposta pendente no contexto (fluxo atual) e, se propor outra, o servidor marca a antiga `substituida` (`pendentesSubstituiveis`).
   Nenhum objeto executável sai do navegador.
6. **Paleta âmbar/laranja escopada**: valores em `domain/arionPaleta.js` (fonte única, testável), aplicados como variáveis CSS locais
   (`--arion-*`) no elemento raiz `.arion-tela`. `C`, `--at-*`, `tokens.css` e `GlobalStyles` **não mudam**. Inter continua. Texto sobre
   âmbar é escuro (âmbar + branco não passa contraste).
7. **Nome**: o cabeçalho mostra a marca ARION como logotipo do personagem (`aria-label="Arion"`); menu, botões e rótulos usam "Arion"
   (regra "sem rótulo em maiúsculas"; nada de `uppercase`/`tracking` em rótulo).
8. **Histórico unificado só na interface**: junta a conversa da sessão (já no `sessionStorage`) com os grupos por `correlation_id` do
   `rpc_assistente_historico`. Os registros técnicos continuam separados (proposta/operação/audit no banco; nada novo gravado).
   Conversas de sessões passadas **não** são guardadas no servidor nesta fase (ver D1).
9. **Arquivos novos em `frontend/src/app/arion/`** (tela), `domain/arion.js` + `domain/arionPaleta.js` (regras puras),
   `hooks/useArionHistorico.js`. `app/` só usa `hooks/` + `domain/` + `ui/` (contrato do `npm run arch`).

## 2. Contratos

### Servidor (TS, `supabase/functions`)

```ts
// _shared/roteador.ts  (puro, + teste)
export type RotaUsada = { motor: Motor; natureza: Natureza };
/** Rotas distintas das ferramentas chamadas numa resposta (ignora desconhecidas). Ordem estável: consulta, preparacao. */
export function rotasUsadas(nomes: string[]): RotaUsada[];

// _shared/assistenteDecidir.ts  (puro, + teste)
export function lerPedidoDeHistorico(body: Linha | null | undefined):
  { ok: true; limite: number } | { ok: false; status: 400; mensagem: string };   // limite 1..50, padrão 20; não número = 400

// _shared/assistente.ts
// Contexto ganha `ferramentas: string[]` (nomes que passaram por rotear+autorizar); conversar() devolve também
//   rotas: RotaUsada[]                                     (= rotasUsadas(ctx.ferramentas))
export async function historicoDoUsuario(userId: string, limite: number):
  Promise<{ ok: true; grupos: unknown[]; limite: number } | { ok: false; codigo: string; mensagem: string }>;
  // supabaseAdmin.rpc("rpc_assistente_historico", { p_actor: userId, p_limite: limite })
```

`assistente/index.ts`: `modo: "historico"` vem **antes** da conta do teto de gasto (não usa IA) e depois do JWT/papel/`somente_leitura`
que já existem. Resposta: `{ success: true, grupos, limite, correlation_id }` ou `{ success: false, codigo, message }` (texto por
`codigoParaTexto`). Evento JSON nomeado `assistente_historico` `{ correlation_id, grupos: n }`.

**Conversas anteriores (dono, 22/12; migração 202, 5.6 e 11 da especificação).** O mesmo modo `historico` devolve também
`conversas` e `conversas_ok`: `{ success, grupos, limite, conversas, conversas_ok, correlation_id }`. `conversas` = texto da conversa dos
últimos 30 dias do PRÓPRIO usuário (`rpc_assistente_conversas`, só `service_role`, ator verificado), mais recente primeiro, no máximo 200
mensagens: `[{ dia: "AAAA-MM-DD", conversas: [{ correlation_id, origem: "web"|"voz", inicio, mensagens: [{ papel: "usuario"|"arion", texto,
criado_em }] }] }]`. Se a leitura falhar, `conversas = []`, `conversas_ok = false` e as propostas seguem valendo. Gravação: `assistente` (modo
conversar) e `assistente-voz` gravam a fala e a resposta em `assistente_conversas` (com nomes de passageiros, por decisão do dono) via
`gravarConversa`; falha de gravação NUNCA derruba a resposta (evento `bot_aviso` `assistente_conversa_nao_gravada`). Retenção de 30 dias por
`pg_cron` (`fn_purgar_assistente_conversas`). Evento `assistente_historico` ganha `dias_de_conversa`.

**Corrigir uma proposta (migração 203, achado da revisão da Fase 3).** O modo `conversar` aceita o campo opcional
`corrige_proposta_id` (uuid da proposta `aguardando` que o usuário quer corrigir). Ausente/`null` = comportamento de antes. Presente e
não uuid = 400 `{ success: false, message: "Proposta a corrigir inválida." }` (nunca ignorado). O servidor passa o id como
`p_substitui_id` de `rpc_assistente_propor` SÓ para a primeira proposta criada no turno (as outras nascem soltas); o texto de contexto ao
modelo (parte variável, nunca a instrução fixa) diz que a próxima proposta substitui a indicada. No banco, na mesma transação da criação, a
indicada vira `substituida` (`for update`, mesmo ator, `aguardando`, não vencida; histórico em `bot_transicoes`). A resposta traz o id antigo
em `substituidas` (a UI tira o cartão). Erros do banco viram texto em `texto` e nada é criado: `SUBSTITUICAO_INVALIDA` (id inexistente ou de
outro usuário) e `PROPOSTA_JA_DECIDIDA` (já concluída/recusada/substituída/expirada ou vencida). Se o modelo não criar proposta, a antiga
continua `aguardando` (nada some calado). Funções: `lerCorrigeProposta`, `idDaCorrecao` (`assistenteDecidir.ts`).

### App (JS)

```js
// domain/arionPaleta.js
export const PALETA = { fundo, superficie, superficie2, borda, texto, textoSuave, ambar, laranja, sobreAmbar, perigo, sucesso };
export const PARES = [ [frente, fundo, minimo], ... ];      // todo par de texto/ícone usado na tela
export function contraste(hexA, hexB): number;              // WCAG 2.x
export function variaveisCss(): Record<string, string>;     // { "--arion-fundo": "#...", ... }

// domain/arion.js
export const ESTADOS_DO_PERSONAGEM = ["ocioso","ouvindo","pensando","respondendo","executando","aguardando","concluido","atencao"];
export function estadoDoPersonagem({ gravando, transcrevendo, pensando, falando, erro, mensagens, agora });
  // precedência: atencao (erro ou último cartão falhou/expirou sem nova fala) > ouvindo > executando > pensando
  //   > aguardando (cartão aguardando válido) > concluido (cartão concluído há < 4 s) > respondendo (resposta há < 4 s ou lendo em voz) > ocioso
export function nivelDeAutonomia({ pensando, mensagens, agora });
  // → { nivel: "consulta"|"preparacao"|"confirmacao"|"execucao"|"supervisao", texto }
  // executando → execucao; cartão aguardando válido → confirmacao; última resposta com natureza preparacao ou com ações → preparacao;
  // rotas só de motor arion/consulta → supervisao; senão consulta. Textos: "Só consultando", "Preparando uma proposta",
  // "Esperando sua confirmação", "Gravando", "Analisando o atendimento".
export function saudacaoContextual({ nome, hora, propostasAbertas, pendencias });   // "Boa tarde, Ana. 1 proposta espera sua confirmação."
export function sugestoesDoMomento({ papel, hora, pendencias });  // 3–4 { rotulo, texto, completar }; financeiro sem sugestão de gravar
export function mensagemDeFalha(err);   // §10: sem rede → "Sem conexão. Nada foi enviado; tente de novo."; 403 → "Não tenho permissão
                                        //  para executar essa operação."; senão a mensagem do servidor (nunca inventa sucesso)
export function historicoUnificado({ mensagens, grupos });
  // → { pendentes, operacoes, aprendizados (tipo ensinar|ensinar_lugar), erros (falhou|expirada|operacao interrompida), conversa }

// domain/assistente.js (acréscimo)
export function cartaoComEstadoDoServidor(acao, linha, agora = Date.now());  // linha = { estado, expira_em, motivo } | undefined

// services/assistenteService.js (acréscimos)
historico(limite = 20)               // chamar({ modo: "historico", limite }) → { grupos, limite }
estadosDasPropostas(ids)             // supabase.from("assistente_propostas").select("id, estado, expira_em, motivo").in("id", ids)

// hooks/useAssistente.js (acréscimos ao retorno)
//   mensagens do assistente guardam correlation_id e rotas; sincronizarEstados(): relê os cartões abertos
// hooks/useArionHistorico.js
export function useArionHistorico({ ativo });   // useSupabaseQuery; { grupos, carregando, erro, recarregar }
// hooks/useSettings.js
//   arionTela: settings.arion_tela?.papeis ?? ["admin"]; setArionTela(papeis)
```

Componentes (`app/arion/`):

| Arquivo | Props | O que faz |
|---|---|---|
| `Personagem.jsx` | `estado`, `tamanho: "grande"\|"compacto"`, `nivel` (0–1, só no ouvindo) | SVG humanoide original feito no código (cabeça com visor, olhos de luz, pescoço/ombros, antena discreta); `role="img"`, `aria-label` "Arion, {estado}". Estados por `data-estado` + keyframes **só** em `arion.css` sob `.arion-tela`. |
| `arion.css` | — | Variáveis só via `var(--arion-*)`; animações ≤ `--motion-slow` por ciclo curto; `@media (prefers-reduced-motion: reduce)` zera tudo. |
| `Cabecalho.jsx` | `estado`, `autonomia`, `onHistorico`, `onControles` | Personagem compacto + logotipo + linha de estado (`aria-live="polite"`) + chip de autonomia + 2 botões 44×44. |
| `BoasVindas.jsx` | `nome`, `papel`, `pendencias`, `propostasAbertas`, `onSugestao`, `onPreencher` | Personagem grande, saudação, mensagem inicial, sugestões (chips). Só com a conversa vazia. |
| `AcessosRapidos.jsx` | `telas`, `onIr`, `onPreencher`, `onHistorico` | Fileira discreta, rola de lado: Reservas (`agenda`), Ensinar Arion (preenche "Ensine ao Arion: "), Análises (preenche pergunta de análise), Pendências (`pendencias`), Desempenho (`sistema`, só admin), Histórico (folha). Item sem permissão não aparece. |
| `Conversa.jsx` | `mensagens`, `onConfirmar`, `onCorrigir`, `onCancelar` | Bolhas; cartões no meio da conversa; `Stagger`/`FadeIn` na entrada. |
| `CartaoDeOperacao.jsx` | `acao`, `onConfirmar`, `onCorrigir`, `onCancelar` | Título por tipo, linhas da proposta (`descricao`), estado, origem ("Operação administrativa"/"Ensino do Arion" pelo tipo), ações só em `aguardando`; `ProgressBar` em `executando`; `Presence` na troca de estado; texto de erro do servidor. |
| `Entrada.jsx` | `pensando`, `valorInicial`, `onEnviar`, `onErro` | Campo + enviar + microfone (`useVoz`, `Onda` exportada de `Campo.jsx`) + indicador de processamento; acima da barra de baixo e do teclado (`useAreaVisivel`). |
| `HistoricoDoArion.jsx` | `aberta`, `onFechar` | `FolhaDeBaixo` com seções de `historicoUnificado`; `Skeleton`; vazio dito; erro com "Tentar de novo". |
| `Controles.jsx` | `aberta`, `onFechar`, `onNovaConversa`, `onAbrirAntigo` | `FolhaDeBaixo`: ler respostas em voz alta, nova conversa, "Usar o Assistente antigo", o que cada nível de autonomia significa (§9). |
| `ArionTela.jsx` | `nome`, `papel`, `telas`, `pendencias`, `onIr` | Compõe tudo; `React.lazy` no `App.jsx`; chama `sincronizarEstados` ao montar/voltar o foco; emite `ARION_TELA_ABERTA`. |

### Modo `painel` da Edge Function `assistente` (Fase 5, passo 5.5)

- Corpo `{ modo: "painel", dias? }` (1 a 90, padrão 7). **Só admin** (403 para os outros papéis); sem IA, fora do teto de gasto.
- Chama `rpc_arion_metricas` e `rpc_arion_analise` (temas `operacoes_pendentes`, `erros_repetidos`, `sem_resposta`) com `service_role` e o ator verificado em `p_actor`; o banco confere admin de novo (209/210 não têm grant para o frontend).
- Resposta `{ success, dias, metricas, pendentes, sugestoes, correlation_id }`. `metricas` e `pendentes` são `{ dados }` ou `{ erro }` (uma fonte que falha não derruba as outras). As medidas vêm **cruas** (`{valor, amostra, motivo?}`): o app escreve "sem dados" / "não medido: motivo", nunca 0. `sugestoes` = `sugestoesDaAnalise` (só preparam; `executa: false`). Lógica em `_shared/painelDoArion.ts` (teste `painelDoArion.test.ts`).
- Fora das sugestões, por falta de fonte nas análises: reservas incompletas do período anterior e lições para rever.

## 3. Passos

Legenda: **[P]** = paralelo seguro (arquivos disjuntos). Cada passo = 1 commit Conventional com `Refs #841`, DoD do `AGENTS.md §0`
(em `frontend/`: `npm run lint && npm run knip && npm run arch && npm run test && npm run build`; `test:mutation` quando tocar `src/domain`;
`deno check supabase/functions/assistente/index.ts && deno test supabase/functions/_shared` quando tocar `supabase/functions`).
Executor: `builder`; testes/relatório: `scout`; revisão final: `architect` (o passo 4.2 mexe no fluxo de confirmação).

### Onda 1 (paralela)

**1.1 Servidor: modo `historico` e rotas usadas — `builder` [P]**
Arquivos: `_shared/roteador.ts` (+`roteador.test.ts`), `_shared/assistenteDecidir.ts` (+`assistenteDecidir.test.ts`), `_shared/assistente.ts`,
`assistente/index.ts`. Contratos do §2.
Testes: `rotasUsadas` (duplicadas, desconhecida ignorada, ordem estável, `rpc_arion_painel` → `{arion, consulta}`); `lerPedidoDeHistorico`
(sem limite = 20, 0 → 1, 999 → 50, texto → 400). Isolamento (`isolamento.test.ts`) continua verde.
Pronto: `deno check` + `deno test _shared` verdes; corpo `{modo:"historico"}` sem login = 401; `somente_leitura` = 403; não conta gasto.
Publicação da função e das migrações 193–201: fora deste plano, só com autorização (a tela depende delas no ar).

**1.2 Domínio da tela — `builder` [P]**
Arquivos: `frontend/src/domain/arion.js`, `domain/__tests__/arion.test.js`, `domain/assistente.js` (só `cartaoComEstadoDoServidor`),
`domain/__tests__/assistente.test.js`.
Testes: precedência completa de `estadoDoPersonagem` (um caso por estado + empates); os 5 níveis de `nivelDeAutonomia`; saudação por faixa
de hora (fuso `America/Fortaleza`, mesma regra de `Painel.saudacao`) e singular/plural; `sugestoesDoMomento` sem gravação para financeiro;
`mensagemDeFalha` (rede, 403, servidor); `historicoUnificado` (cada seção, grupo vazio, `operacao` nula); `cartaoComEstadoDoServidor`
(terminal do servidor vence, `aguardando` vencida = `expirada`, linha ausente mantém, nunca volta de terminal para `aguardando`).
Pronto: cobertura do gate de `src/domain`; `npm run test:mutation` ≥ 75.

**1.3 Direção visual: paleta e personagem — `builder` com a skill `frontend-design` (ou `impeccable`) [P]**
Arquivos: `domain/arionPaleta.js` (+`domain/__tests__/arionPaleta.test.js`), `app/arion/arion.css`, `app/arion/Personagem.jsx`,
`app/__tests__/Personagem.test.jsx`.
Direção: fundo quase preto aquecido (não o vinho do app), superfícies grafite-âmbar, âmbar para o que acende e laranja só para atenção;
humanoide sóbrio (proporção adulta, visor horizontal com dois olhos de luz, sem boca de desenho animado), linhas limpas, um brilho
âmbar no visor como única "luz". Estados: ocioso = respirar lento + piscar raro; ouvindo = anel de luz que segue `nivel`; pensando =
olhos varrendo; respondendo = barras curtas no visor; executando = arco girando em volta; aguardando = brilho âmbar fixo + marca "?";
concluido = traço de confirmação uma vez; atencao = laranja + um tremor curto uma vez. Animação só em `transform`/`opacity`.
Testes: todo par de `PARES` com contraste ≥ 4,5 (texto) / ≥ 3 (ícone e borda de foco); `variaveisCss` só gera `--arion-*`; o componente
renderiza os 8 estados com `aria-label` certo e `data-estado`; nenhum `<image>`/`href` externo no SVG.
Pronto: verdes; `git diff` sem mudança em `tabShared.jsx`, `tokens.css`, `GlobalStyles`.

### Onda 2 (depois da 1; 2.1 ∥ 2.2)

**2.1 Serviço e hooks — `builder` [P]** (depende de 1.1 e 1.2)
Arquivos: `services/assistenteService.js` (`historico`, `estadosDasPropostas`), `hooks/useAssistente.js` (guardar `correlation_id` e
`rotas`; `sincronizarEstados`; evento nomeado na decisão), `hooks/useArionHistorico.js`, `observability/events.js` (`ARION_TELA_ABERTA`,
`ASSISTENTE_DECISAO` com `{ codigo, replay, estado }`, sem texto nem nome), testes em `hooks/__tests__/`.
Testes: `sincronizarEstados` só pede ids abertos, aplica `cartaoComEstadoDoServidor`, falha de leitura não muda cartão; decisão sem
resposta volta a `aguardando` (comportamento atual preservado); a folha antiga continua passando em `e2e/assistente*.spec.js`.
Pronto: DoD verde.

**2.2 Navegação e chave de recurso — `builder` [P]** (depende de 1.2)
Arquivos: `app/App.jsx` (`TAB_ROLES.arion = ["admin","atendente","financeiro"]`; `NAV_ITENS` com `{ id: "arion", label: "Arion" }` **no fim**;
filtrar `arion` por `cfgSettings.arionTela.includes(role)`; `React.lazy(ArionTela)` com `Suspense` de skeleton; esconder o botão flutuante do
Assistente quando `tab === "arion"`; `O_QUE_CADA_TELA_FAZ.arion = "Converse, confirme e acompanhe"`), `hooks/useSettings.js`,
`app/tabs/SistemaArion.jsx` (admin: quem vê a tela ARION, três caixas de papel), `app/arion/ArionTela.jsx` **provisório** (só skeleton +
título, substituído no 3.4), `e2e/arion-navegacao.spec.js`.
Testes e2e (mock): sem a chave → admin vê no "Mais", atendente não; com `papeis:["admin","atendente"]` → atendente vê; barra de baixo de
admin e atendente idêntica à de antes; Início sem mudança (`navegacao-inicio.spec.js`, `logo-aritur.spec.js` verdes).
Pronto: DoD verde.

### Onda 3 (depois da 2; 3.1 ∥ 3.2 ∥ 3.3, depois 3.4)

**3.1 Conversa, cartão e entrada — `builder` [P]**
Arquivos: `app/arion/Conversa.jsx`, `CartaoDeOperacao.jsx`, `Entrada.jsx`; `hooks/useAreaVisivel.js` (sai de `assistente/Painel.jsx`, que passa
a importar dele); `assistente/Campo.jsx` (só `export` da `Onda`); testes `app/__tests__/CartaoDeOperacao.test.jsx`.
Testes: botões só em `aguardando` válida; Corrigir chama `onCorrigir` sem decidir; Cancelar = `recusar`; `executando` mostra progresso e
desabilita tudo; erro do servidor aparece no cartão; alvos de toque ≥ 44 px; `btn-press` em todo botão.
Pronto: DoD verde; `e2e/assistente*.spec.js` verdes (Painel só mudou o import).

**3.2 Histórico — `builder` [P]**
Arquivos: `app/arion/HistoricoDoArion.jsx`, `app/__tests__/HistoricoDoArion.test.jsx`.
Seções: Esperando confirmação, Operações, Aprendizados, Erros e interrupções ("A operação foi interrompida e precisa de revisão."),
Esta conversa. Cada item: resumo (sem telefone, vem do servidor), estado em palavras, quando (`haQuantoTempo`). Skeleton no formato da lista;
vazio dito ("Nada por aqui ainda"); erro com tentar de novo.
Pronto: DoD verde.

**3.3 Cabeçalho, boas-vindas, acessos e controles — `builder` [P]**
Arquivos: `app/arion/Cabecalho.jsx`, `BoasVindas.jsx`, `AcessosRapidos.jsx`, `Controles.jsx`, testes em `app/__tests__/`.
Testes: acessos filtrados por `telas` (financeiro sem Pendências e sem Desempenho); estado anunciado em `aria-live`; chip de autonomia com
texto (não só cor); "Usar o Assistente antigo" chama `onAbrirAntigo`.
Pronto: DoD verde.

**3.4 Composição da tela — `builder`** (depende de 3.1–3.3)
Arquivo: `app/arion/ArionTela.jsx` (troca o provisório). Layout: celular = coluna única, cabeçalho preso, conversa rola, entrada presa acima
da barra de baixo (`--barra` + `env(safe-area-inset-bottom)`) e do teclado; desktop (≥ `md`) = conversa central até ~760 px, acessos rápidos
numa coluna estreita à direita, personagem grande só nas boas-vindas. Pedido vindo de outra tela (`pedido` do contexto) **continua indo para a
folha antiga** (não muda o fluxo das pendências nesta fase).
Pronto: DoD verde; checklist de motion §5 marcado no PR (skeleton, lazy, entrada, saída, progresso, reduced-motion, sem decoração sem função).

### Onda 4

**4.1 E2E, acessibilidade e tamanhos — `builder` escreve, `scout` roda**
Arquivo: `e2e/arion.spec.js` (mock de `**/functions/v1/assistente` por `modo`, de `**/rest/v1/assistente_propostas**` e de `settings`).
Casos: pedido → personagem `pensando` → cartão `aguardando` → Confirmar → `executando` → `concluida` (texto do servidor); 2º toque = replay,
um cartão só; Corrigir preenche e mantém o cartão; Cancelar → "Nada foi alterado."; cartão restaurado da sessão que o servidor diz `concluida`
→ sem botões; `expira_em` passa → "expirou" sem botões; 500 no conversar → aviso + fala continua para reenviar; 403 → "Não tenho permissão…";
histórico abre com as 5 seções; microfone com `MICROFONE_FALSO` escreve na entrada; `prefers-reduced-motion` → `animation-name: none` no
personagem e transições ~0; viewports 320×640, 375×812, 430×932 e 1280×800 sem rolagem lateral (`scrollWidth <= clientWidth`) e entrada
visível; navegação só por teclado alcança entrada, enviar, microfone, Confirmar/Corrigir/Cancelar, Histórico e Controles com foco visível.
Pronto: `npm run test:e2e` verde; suíte inteira verde (nada do Início mudou).

**4.2 Revisão — `architect`**
Foco: nenhum caminho executa sem `proposta_id` + decisão; cartão velho nunca fica executável; paleta não vazou para fora de `.arion-tela`;
privacidade do histórico (só o próprio usuário, sem telefone). Depois: PR com `Refs #841` (o `Closes` fica para o fim da Fase 6).

## 4. Sequência e paralelismo

1. Onda 1: **1.1 ∥ 1.2 ∥ 1.3** (servidor × `domain/arion*.js` × `app/arion/{css,Personagem}`).
2. Onda 2: **2.1 ∥ 2.2** (services/hooks × App/settings/Sistema).
3. Onda 3: **3.1 ∥ 3.2 ∥ 3.3** → **3.4**.
4. Onda 4: 4.1 → 4.2.

Publicação (fora deste plano, com autorização): migrações 193–201 → Edge `assistente` → app. Sem a 201 no ar, o modo `historico` responde
`FALHOU` e a folha mostra o erro (a conversa segue funcionando). A chave sem valor deixa a tela só para admin.

## 5. Riscos

- **Fase 1/2 ainda não publicadas**: a tela depende de 193–201 e da Edge nova; antes disso o "Confirmar" do app novo recebe erro (falha segura).
- **Dois pontos de entrada na mesma conversa** (folha antiga e tela): mesma fonte (`useAssistente`), mas duas telas abertas ao mesmo tempo não
  existem (a folha cobre a tela); o replay do 196 cobre toque duplo.
- **Cartão aberto por muito tempo** sem tempo real: a releitura no foco + no vencimento cobre; mudança feita pela voz enquanto a tela está
  aberta e em foco só aparece no próximo foco/vencimento (aceitável: o banco recusa a decisão velha).
- **Teclado do celular + barra de baixo**: maior risco visual; coberto pelos viewports do 4.1 e pelo `useAreaVisivel` já usado na folha.
- **Contraste do âmbar**: âmbar sobre fundo escuro passa, branco sobre âmbar não; o teste de `PARES` barra regressão.
- **Animação contínua** gasta bateria: só o estado atual anima, ciclos curtos, nada infinito fora de `pensando`/`executando`/`ouvindo`.
- **Financeiro** passa a ver a tela na barra de baixo (tem só 4 itens) se o dono ligar o papel dele.

## 6. Decisões do dono (só as que não dá para inferir)

- **D1 — conversas de dias anteriores no histórico.** Hoje a conversa vive só na sessão do navegador; propostas, operações, aprendizados e erros
  já ficam no banco e aparecem. Guardar o **texto** das conversas da equipe no banco (com nomes de passageiros citados, por 30 dias, cada um vê só
  as suas) exige uma migração nova. Sem resposta: **não guardar**; o histórico mostra o que o banco já tem + a conversa atual.

(Quem vê a tela primeiro não é decisão pendente: o padrão é só admin, e o próprio dono liga os outros papéis no Sistema.)
