# Arion 2.0: interface única, dois motores (issue #841)

Leia antes de mexer em `supabase/functions/assistente`, `assistente-voz`, nas propostas, na memória ou na tela ARION.
Plano e histórico: `docs/arion-evolucao/`. Publicação: `docs/arion-evolucao/publicacao.md`.

- **Arion = interface única sobre dois motores independentes.** O motor do WhatsApp (atendente do cliente, `chatwoot-bot`) e o
  motor da equipe (Assistente, `assistente`) não importam um do outro. O que os dois usam fica em módulo neutro
  (`precoDoPedido`, `custoPuro`, `contratoArion`); `isolamento.test.ts` vigia. Métricas e custos saem sempre separados por motor.
- **Propostas persistidas.** Toda ação que muda dado nasce como linha em `assistente_propostas` (193), com estado, expiração e
  `correlation_id`. O cartão da tela é o estado do banco, não da memória do navegador. Só o executor (`rpc_assistente_decidir`,
  196) grava, depois da confirmação; propostas vencidas expiram (213) e propostas do mesmo alvo são serializadas (214).
- **Preço oficial.** Preço, vaga e horário vêm do banco (`calcular_valor`, `rpc_create_reservation`); nem a IA nem o Assistente
  digitam valor. Preço vazio nunca vira R$ 0 (197, 200).
- **Exceção de preço.** Valor fora da tabela só por proposta própria (194), com motivo, confirmada por admin e auditada; nunca
  sai de lição, memória ou instrução de cliente.
- **Memória administrativa** (`arion_memoria`, 206/207/208): decisões e procedimentos da equipe, lidos só pelo Assistente. Não
  entra no prompt do atendente do WhatsApp nem em regra de preço, vaga, horário ou permissão. Sem telefone, documento ou valor;
  tempo relativo exige `expira_em`. Escrita pela conversa = proposta + confirmação; propostas de memória são privadas (208).
- **Lições com risco e replay** (204/205): o código, não a IA, classifica o risco (`conhecimentoPuro`). Lição crítica só fica
  ativa com aprovação do dono, teste offline e replay gratuito aprovado; replay que não exercita a lição não vale. Conflito com
  lição revisada vira `proposed_content`, nunca sobrescreve calado. A trava `bot_licoes_trava` não muda.
- **O que cada motor NÃO pode fazer.** Atendente (WhatsApp): decidir preço/vaga/horário, conceder permissão, ler a memória
  administrativa, usar ferramenta do Assistente. Assistente (equipe): gravar sem proposta confirmada, executar com papel
  insuficiente (`autorizacaoPura` + `fn_assistente_pode`), mexer em reserva confirmada sem rastro em `auditoria_reservas`,
  mandar mensagem a passageiro sem a regra de `bot.md`. Nenhum dos dois toca `pedidoDoCliente*.ts` pelo outro.
- **Análises** (209/210, `analisePura`): só leem; cada número leva `{valor, amostra, fonte}`; sem amostra, "sem dados"; o que o
  banco não mede diz "não medido: motivo", nunca 0 inventado. Sugestões só preparam frase para o dono confirmar.
- **Tela**: liga e desliga por `settings.arion_tela` (ver `publicacao.md`); o Assistente anterior nunca depende da chave.
- **Marca e retenção (dono, 23/12).** O logotipo ARION em maiúsculas no cabeçalho é wordmark, exceção à regra de "sem maiúsculas" (`visual.md`). Proposta decidida há mais de 30 dias perde o texto sensível (216: nome, telefone, endereço e texto livre; ficam tipo, estado, datas, ids, resultado e hash; `aguardando` nunca). O replay de lição não é gravado pelo agente em produção: o dono cola o código do relatório na tela de lições (`docs/arion-evolucao/replay-de-licao.md`).
