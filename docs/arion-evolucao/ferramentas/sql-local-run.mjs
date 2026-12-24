// Runner do banco local descartável (#841): sobe embedded-postgres, aplica database/NN-*.sql em ordem numérica, roda database/tests/*.sql
// e, se pedido, o script de concorrência com o servidor ainda de pé. Nunca toca banco remoto.
//   node sql-local-run.mjs [caminho-do-repo] [--concorrencia]     (repo padrão: ../../.. a partir deste arquivo)
// Saída: 0 = migrações sem quebra + todo teste terminou em 'OK: ...' (exceto os de ESPERADAS_FALHAR) [+ concorrência ok]; 1 = qualquer outra coisa.
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const REPO = path.resolve(args.find((a) => !a.startsWith('--')) ?? path.join(AQUI, '..', '..', '..'));
const COM_CONCORRENCIA = args.includes('--concorrencia');
const PORTA = Number(process.env.PGPORT ?? 54329);
// 04b documenta de propósito um achado conhecido (sombra sem trava no banco): falhar é o esperado. Se passar, só avisa.
const ESPERADAS_FALHAR = ['04b-achado-sombra-sem-trava-no-banco.sql'];
// migrações que o banco local não consegue aplicar inteiras (faltam objetos do Supabase); em produção já estão aplicadas
const TOLERADAS = ['96-bairros-de-sao-luis.sql', '155-fechar-funcao-de-gatilho.sql', '168-papel-sem-cadastro-restante.sql'];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arion-pg-'));
const server = new EmbeddedPostgres({ databaseDir: path.join(dir, 'data'), user: 'postgres', password: 'pw', port: PORTA, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
await server.initialise();

// stubs de pg_cron/pg_net (extensões que o Supabase traz e o Postgres puro não): copiados para a pasta de extensões do binário
const achar = (raiz, nome) => { for (const e of fs.readdirSync(raiz, { withFileTypes: true })) { const p = path.join(raiz, e.name); if (e.isDirectory()) { const r = achar(p, nome); if (r) return r; } else if (e.name === nome) return p; } return null; };
const ctl = achar(path.join(AQUI, 'node_modules', '@embedded-postgres'), 'plpgsql.control');
if (!ctl) throw new Error('pasta de extensões do embedded-postgres não encontrada (rode npm ci em ferramentas/)');
for (const f of fs.readdirSync(AQUI).filter((f) => f.startsWith('stub-'))) fs.copyFileSync(path.join(AQUI, f), path.join(path.dirname(ctl), f.slice(5)));

await server.start();
const mk = async (db) => { const c = new pg.Client({ host: 'localhost', port: PORTA, user: 'postgres', password: 'pw', database: db }); await c.connect(); return c; };
const log = (s) => console.log(s);
let falhas = 0;
try {
  let c = await mk('postgres'); await c.query('alter database postgres set search_path = "$user", public, extensions'); await c.end();
  c = await mk('postgres'); await c.query("set client_encoding='UTF8'");
  await c.query(fs.readFileSync(path.join(AQUI, 'sql-local-bootstrap.sql'), 'utf8'));
  const dbd = path.join(REPO, 'database');
  const files = fs.readdirSync(dbd).filter((f) => /^\d+-.*\.sql$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
  const quebradas = [];
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(dbd, f), 'utf8')); }
    catch (e) { const t = TOLERADAS.includes(f) ? 'tolerada' : 'FALHOU'; if (t === 'FALHOU') quebradas.push(f); log(`${t} ${f}: ${e.message}${e.where ? ' | ' + e.where.split('\n')[0] : ''}`); try { await c.query('rollback'); } catch {} }
  }
  log(`migracoes aplicadas: ${files.length}; quebradas: ${quebradas.join(' ') || 'nenhuma'}`);
  if (quebradas.length) falhas++;
  await c.query("insert into auth.users (id,email,aud,role) values (gen_random_uuid(),'ci-admin@example.test','authenticated','authenticated')");
  const tdir = path.join(dbd, 'tests');
  let n = 0;
  for (const f of fs.readdirSync(tdir).filter((f) => f.endsWith('.sql')).sort()) {
    n++;
    const esperada = ESPERADAS_FALHAR.includes(f);
    let ok, msg;
    try { await c.query(fs.readFileSync(path.join(tdir, f), 'utf8')); ok = false; msg = 'executou sem erro final (faltou o raise OK)'; }
    catch (e) { ok = /^OK(:|$)/.test(e.message); msg = e.message + (ok ? '' : e.where ? ' | ' + e.where.split('\n').slice(0, 2).join(' / ') : ''); try { await c.query('rollback'); } catch {} }
    if (esperada) log(ok ? `AVISO ${f}: passou, mas era falha conhecida; tire de ESPERADAS_FALHAR` : `esperada ${f}: ${msg}`);
    else { log(`${ok ? 'ok  ' : 'FALHA'} ${f}: ${msg}`); if (!ok) falhas++; }
  }
  log(`testes rodados: ${n}`);
  await c.end();
  if (COM_CONCORRENCIA) {
    const r = spawnSync(process.execPath, [path.join(AQUI, 'sql-local-concorrencia.mjs')], { stdio: 'inherit', env: { ...process.env, PGPORT: String(PORTA) } });
    if (r.status !== 0) { log('FALHA concorrência'); falhas++; }
  }
} catch (e) { console.error('ERRO FATAL', e); falhas++; }
await server.stop();
fs.rmSync(dir, { recursive: true, force: true });
log(falhas ? `\n${falhas} PROBLEMA(S)` : '\nTudo ok');
process.exit(falhas ? 1 : 0);
