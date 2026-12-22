import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'fs';
import path from 'path';
const REPO = process.argv[2];
const only = process.argv[3]; // 'tests' to run tests only against existing? (not used)
const dir = path.resolve('data'); fs.rmSync(dir, { recursive: true, force: true });
const server = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: 54329, persistent: false, initdbFlags: ['--encoding=UTF8','--locale=C'] });
await server.initialise(); await server.start();
const mk = async (db) => { const c = new pg.Client({ host: 'localhost', port: 54329, user: 'postgres', password: 'pw', database: db }); await c.connect(); return c; };
const out = [];
const log = (s) => { console.log(s); };
try {
  let c = await mk('postgres'); await c.query("alter database postgres set search_path = \"$user\", public, extensions"); await c.end(); c = await mk('postgres'); await c.query("set client_encoding='UTF8'");
  await c.query(fs.readFileSync('bootstrap.sql', 'utf8'));
  const dbd = path.join(REPO, 'database');
  const files = fs.readdirSync(dbd).filter(f => /^\d+-.*\.sql$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
  const TOL = ['96-bairros-de-sao-luis.sql', '155-fechar-funcao-de-gatilho.sql', '168-papel-sem-cadastro-restante.sql'];
  const quebradas = [];
  for (const f of files) {
    try { await c.query(fs.readFileSync(path.join(dbd, f), 'utf8')); }
    catch (e) { const t = TOL.includes(f) ? 'tolerada' : 'FALHOU'; if (t === 'FALHOU') quebradas.push(f); log(`${t} ${f}: ${e.message}${e.where ? ' | ' + e.where.split('\n')[0] : ''}`); try { await c.query('rollback'); } catch {} }
  }
  log(`migracoes aplicadas: ${files.length}; quebradas: ${quebradas.join(' ') || 'nenhuma'}`);
  await c.query("insert into auth.users (id,email,aud,role) values (gen_random_uuid(),'ci-admin@example.test','authenticated','authenticated')");
  const tdir = path.join(dbd, 'tests');
  for (const f of fs.readdirSync(tdir).filter(f => f.endsWith('.sql')).sort()) {
    try { await c.query(fs.readFileSync(path.join(tdir, f), 'utf8')); log(`FALHA ${f}: executou sem erro final`); }
    catch (e) { const ok = /^OK(:|$)/.test(e.message); log(`${ok ? 'ok  ' : 'FALHA'} ${f}: ${e.message}${ok ? '' : e.where ? ' | ' + e.where.split('\n').slice(0,2).join(' / ') : ''}`); try { await c.query('rollback'); } catch {} }
  }
  await c.end();
} catch (e) { console.error('ERRO FATAL', e); }
await server.stop();
