# Simulador com dados reais

Roda a cadeia de verdade do Agendado (`simularAgendado → lerEGravar`) sobre um **espelho** do banco, sem rede, sem IA
paga (trava de custo ligada) e sem gravar nada. Serve para:

- **Reproduzir** cada caso de `bot_casos` com a leitura guardada da IA (`bot_leituras_memo`, mesma chave da produção) e
  comparar com o que ficou, como a avaliação compara (`avaliacaoPura.compararCaso`). Sem leitura guardada, usa a
  "leitura ideal" (o que ficou, escrito como a IA escreveria): mede só as regras do código.
- **Projetar erros** (`--projetar`): variantes determinísticas de cada caso (`variantes.ts`) contra a regra de
  `invariante.ts`: o atendente nunca grava reserva errada nem cala; na dúvida pergunta ou abre pendência.

**Os dados de cliente nunca entram no repositório** (ele é público): o espelho e os relatórios ficam em
`~/.simulador/` (fora do repo; o `exportar.ts` recusa pasta dentro de um repositório git). Telefone e nome são trocados
por pseudônimos estáveis ao carregar (`pseudonimo.ts`). Testes e exemplos usam só dados inventados.

## Como rodar

1. **Espelho (somente leitura).** No terminal, com a URL e a chave do Supabase só no ambiente (nunca em arquivo, chat,
   issue ou PR):

   ```bash
   SIMULADOR_SUPABASE_URL=https://<projeto>.supabase.co SIMULADOR_SUPABASE_KEY=<chave> \
     deno run --allow-env --allow-net --allow-read --allow-write scripts/simulador/exportar.ts
   ```

   Baixa tudo em páginas de 1.000 com ordem estável. Todo pedido é `GET` (o PostgREST roda numa transação só de
   leitura), exceto as RPCs de `LIDA_SO`, conferidas no corpo.

2. **Simular:**

   ```bash
   deno run --allow-env --allow-read --allow-write scripts/simulador/simular.ts [--projetar] [--so 9439adf0,03b88a7f] [--max 50]
   ```

   O relatório (JSON) vai para `~/.simulador/relatorios/`. O campo `faltas` lista as RPCs e leituras que o espelho não
   tinha.

3. **Completar as RPCs** (as respostas dependem do texto: `fn_lugares_no_texto`, `fn_bairro_pelo_endereco`…):

   ```bash
   deno run --allow-env --allow-net --allow-read --allow-write scripts/simulador/exportar.ts --rpcs ~/.simulador/relatorios/<arquivo>.json
   ```

   e rodar o passo 2 de novo.

4. **Atendente conversacional sem a marca** (`--atendente`, issue #648): a mesma leitura (guardada ou ideal) vai, pedido
   a pedido, para a ferramenta `criar_reserva` do atendente em modo prova, com a conversa só até antes do "Agendado ☑️"
   (a marca não existe) e `cliente_confirmou=true` (pior caso: o cliente diz "sim" ao resumo sem ler). Recusa com
   código = o atendente pergunta ao cliente; reserva "pendente" ou encomenda = pendência da equipe. Vaga sempre sobra
   (o espelho não tem as vagas por dia): mede a leitura, não a lotação. A prova por campo fica de fora (não há IA para citar as frases): o
   número é o teto do que se grava. Junta com `--projetar` para as variantes.

## Como ler

- `por fonte da leitura`: `memo` = leitura da produção (fiel); `leitura ideal` = sem leitura guardada.
- `mesmo plano da última avaliação da produção`: com a mesma leitura, o simulador planejou o mesmo dia, sentido, ponto,
  quantidade e pendência que a produção. Diferença em caso avaliado por código mais antigo é a mudança do código.
- Projeção: `grava_errado` (crítica) e `cala` (alta) violam a regra; `pergunta` e `certo` não.
  `precisa de leitor` = a conversa mudou e só uma leitura nova da IA diria o resultado.
- `--atendente`: `sozinho` (gravou sem perguntar), `pergunta` (recusou com código e perguntaria ao cliente), `equipe`
  (pendência), `nada` (nem gravou nem perguntou).

## Próximo passo (não feito): leitor barato para as variantes de texto

As variantes `leitor_*` (o cliente escreve o sentido contrário, troca a cidade, não diz a quantidade) precisam de uma
leitura nova. Sem chamar a API paga: um passo separado exporta cada variante (instruções `partesDaLeitura` + conversa,
como `lerComMemoria` monta) para `~/.simulador/leitor/<chave>.json`; subagentes Haiku leem cada arquivo e gravam os
pedidos no formato de `FERRAMENTA_PEDIDOS` em `bot_leituras_memo.json` do espelho, pela mesma chave. O simulador já usa
a leitura guardada pela chave quando ela existe. Leitura de subagente não é a leitura do modelo em produção: o
resultado vale como projeção, não como prova.
