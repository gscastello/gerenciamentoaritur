# Execução real das migrações 193-199 e dos testes SQL (#841)

Rodado em 22/12/2026 num Postgres local descartável (npm `embedded-postgres`, PG 18 para Windows). Nenhum banco remoto, produção ou
Supabase MCP foi tocado.

## Como rodar

```bash
# 1) diretório de trabalho FORA do repo
mkdir pg && cd pg && npm init -y && npm i embedded-postgres pg
# 2) stubs de pg_cron/pg_net: copie os 4 arquivos de docs/arion-evolucao/ferramentas/stub-* para
#    node_modules/@embedded-postgres/windows-x64/native/share/extension/ (tirando o prefixo "stub-")
# 3) copie ferramentas/sql-local-run.mjs (como run.mjs) e sql-local-bootstrap.sql (como bootstrap.sql) para o diretório
node run.mjs "<caminho do repo>"     # ~2 a 4 min; sobe o banco, aplica database/01..199 e roda database/tests/*.sql
```

O runner repete o `scripts/sql-ci.sh` do #834 (mesmas migrações toleradas, mesmo critério: erro final `OK: ...`). Diferenças:
usa o driver `pg` (não há `psql` no Windows), cada arquivo vai numa única consulta, `search_path` = `"$user", public, extensions`.

## Resultado (após as correções abaixo)

Migrações: 190 arquivos numerados aplicados, 0 quebrados (96, 155 e 168 toleradas como no CI).

| Teste | Resultado |
|---|---|
| 01, 01b, 02, 03, 04, 05, 05b, 06, 08, 12 | passaram |
| 07 (inclui §6, Assistente) | passou |
| 09, 10 | passaram (após ajuste do teste, abaixo) |
| 14 propostas do Assistente | passou |
| 15 exceção de preço | passou |
| 17 sem preço zero e comunicação | passou |
| 18 reenvio da confirmação | passou |
| 04b, 07b | falham de propósito (achados 2 e 4 conhecidos) |

## O que a execução achou e foi corrigido

1. **193 e 194 (bug real)**: `revoke all ... from anon, authenticated, public` não tira o privilégio que o Supabase dá por
   padrão ao `service_role` em tabelas novas de `public`. O comentário "sem DELETE: proposta nunca se apaga" era falso: o teste 14
   (§k) viu `DELETE` passar até esbarrar na chave estrangeira. Agora `revoke all ... from anon, authenticated, public, service_role`
   antes do `grant select, insert, update`. Mesma correção em `excecoes_de_preco`. **Como ainda não foram aplicadas em produção,
   a correção entra na própria migração; se alguma já foi aplicada, rodar de novo é idempotente.**
2. **07 §2**: a lista esperada de RPCs de `authenticated` não tinha `rpc_arion_qualidade` (migração 171, protegida por admin).
3. **09**: o `insert` em `bot_observations` não passava `chatwoot_conversation_id` (NOT NULL na 64); em produção a coluna
   evidentemente difere. O teste agora informa o campo.
4. **10**: dependia de já existir um caso em `bot_casos`; agora cria o seu caso sintético velho.

## O que o ambiente local NÃO cobre

- **RLS/Auth reais do Supabase**: `auth.users`, `auth.uid()`, `auth.jwt()`, `auth.role()` são stubs mínimos; roles `anon`,
  `authenticated`, `service_role` criadas à mão, com os mesmos privilégios padrão (default privileges de `public`).
- **Extensões**: `pg_cron` e `pg_net` são stubs (`cron.job`, `schedule`, `unschedule`, `alter_job`; `net.http_post/get` só devolvem um
  id). Nada agenda nem chama HTTP de verdade. `vault` é uma tabela simples (segredo em texto). `citext`, `pg_trgm`, `pgcrypto`,
  `fuzzystrmatch` são as reais.
- **Storage**: stub de `storage.buckets/objects`. Realtime: só a publicação `supabase_realtime` vazia.
- **Dados de produção**: banco vazio. Os testes 12/14/15/17/18 criam o que precisam; migrações que conferem o estado real (96, 155, 168) ficam
  "toleradas", como no CI.
- **Concorrência real** (duas conexões) continua não coberta, como já diz o README dos testes.
- A imagem `supabase/postgres` do CI não foi rodada aqui (sem Docker): o job do #834 segue sendo a prova final.
