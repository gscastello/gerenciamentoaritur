#!/usr/bin/env bash
# Testes de SQL no CI (issue #832). Banco descartável (imagem supabase/postgres: roles, auth, pg_cron, pg_net).
# Uso: PGHOST=... PGUSER=supabase_admin PGPASSWORD=... PGDATABASE=postgres scripts/sql-ci.sh
set -uo pipefail
cd "$(dirname "$0")/../database"
# Achados conhecidos e documentados em tests/README.md: rodam e aparecem no log, mas não quebram o CI.
INFORMATIVOS="04b-achado-sombra-sem-trava-no-banco.sql 07b-papel-sem-cadastro.sql"

echo "== stub do Storage (a imagem não roda as migrações do storage-api) =="
psql -X -q -v ON_ERROR_STOP=1 <<'SQL' || exit 1
create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text not null);
alter table storage.buckets add column if not exists public boolean default false;
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
SQL

echo "== migrações (ordem numérica) =="
quebradas=""
for f in $(ls | grep -E '^[0-9]+-.*\.sql$' | sort -t- -k1,1n -k2); do
  echo "-- $f"
  psql -X -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null || { echo "FALHOU ao aplicar $f"; quebradas="$quebradas $f"; }
done

echo "== dado mínimo: o 1º usuário do Auth vira admin (fn_handle_new_auth_user) =="
psql -X -q -v ON_ERROR_STOP=1 -c "insert into auth.users (id, email, aud, role) values (gen_random_uuid(), 'ci-admin@example.test', 'authenticated', 'authenticated');" || exit 1

falhas=0
for f in $(ls tests/*.sql | sort); do
  out=$(psql -X -q -f "$f" 2>&1)
  if echo "$out" | grep -q "ERROR:.*OK: "; then
    echo "ok   $f: $(echo "$out" | grep -o 'OK: .*' | head -1)"
  elif echo " $INFORMATIVOS " | grep -q " $(basename "$f") "; then
    echo "info $f (achado conhecido): $(echo "$out" | grep -m1 ERROR)"
  else
    echo "FALHA $f"; echo "$out" | head -8; falhas=$((falhas+1))
  fi
done
[ -z "$quebradas" ] || echo "migrações que falharam:$quebradas"
[ "$falhas" -eq 0 ] && [ -z "$quebradas" ] || { echo "$falhas teste(s) de SQL falharam / migrações quebradas"; exit 1; }
