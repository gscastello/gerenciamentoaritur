// Concorrência REAL com duas conexões (#841, lacuna 5). Roda contra o Postgres local descartável de execucao-sql.md
// (migrações 1..212 já aplicadas). GRAVA de verdade (commit) dados sintéticos em datas muito distantes: nunca aponte para banco remoto.
//   node concorrencia.mjs            (PGHOST/PGPORT/PGPASSWORD opcionais; padrão localhost:54329, postgres/pw)
// Cada cenário: a conexão A abre transação, executa e NÃO confirma; a B começa a mesma operação e tem de ESPERAR o lock;
// só depois A confirma e B termina. Prova a espera do lock; não substitui carga em produção.
import pg from 'pg';

const cfg = { host: process.env.PGHOST ?? 'localhost', port: Number(process.env.PGPORT ?? 54329), user: 'postgres', password: process.env.PGPASSWORD ?? 'pw', database: 'postgres' };
if (!/^(localhost|127\.0\.0\.1)$/.test(cfg.host)) throw new Error('so roda em banco local');
const conectar = async () => { const c = new pg.Client(cfg); await c.connect(); await c.query("set client_encoding='UTF8'"); return c; };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
let falhas = 0;
const confere = (ok, msg) => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${msg}`); if (!ok) falhas++; };

const admin = await conectar();
const ator = (await admin.query("select id from users where role='admin' and active and deleted_at is null and not somente_leitura order by created_at limit 1")).rows[0].id;
const veic = (await admin.query('select id from vehicles where is_default and active and deleted_at is null limit 1')).rows[0].id;
const rodada = Date.now();
let dia = 0;
const novaData = () => new Date(Date.UTC(2200, 0, 1) + ((rodada / 1000 | 0) % 2000 + dia++) * 86400000).toISOString().slice(0, 10);
const fone = () => '989' + String(rodada).slice(-6) + String(dia++).padStart(2, '0');

async function viagem(capacidade) {
  const data = novaData();
  await admin.query("insert into trips (trip_date, direction, vehicle_id, capacity, status, vehicle_confirmed_at) values ($1,'ida',$2,$3,'agendada',now())", [data, veic, capacidade]);
  return data;
}
/** Abre transação como service_role (o papel que a Edge Function usa). */
async function abrir(c) {
  await c.query('begin');
  await c.query("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)");
  await c.query('set local role service_role');
}
const chamar = async (c, sql, p) => (await c.query(sql, p)).rows[0].r;
async function propor(tipo, args, resumo, reservaId = null, extra = []) {
  await abrir(admin);
  const r = await chamar(admin, 'select rpc_assistente_propor($1,$2,$3,$4,$5::jsonb,$6,$7,null,50,null,gen_random_uuid(),10,$8,\'assistente\',$9) r', [ator, 'web', 'conc-' + rodada, tipo, JSON.stringify(args), resumo, reservaId, extra[0] ?? false, extra[1] ?? null]);
  await admin.query('commit');
  return r;
}
const argsCriar = (data, telefone, qtd) => ({ p_trip_date: data, p_direction: 'ida', p_customer_name: 'Teste Sintetico Conc', p_customer_phone: telefone, p_type: 'passagem', p_quantity: qtd, p_unit_price: 50, p_payment_method: 'dinheiro' });
const decidir = (c, id, preco = 50) => chamar(c, "select rpc_assistente_decidir($1,'confirmar',$2,$3) r", [id, ator, preco]);

/** A segura a transação aberta; B tem de esperar; A confirma; B termina. Devolve as duas respostas. */
async function dueloDeDecisao(idA, idB, rotulo) {
  const a = await conectar(); const b = await conectar();
  try {
    await abrir(a); await abrir(b);
    const ra = await decidir(a, idA);
    const pb = decidir(b, idB);
    const antes = await Promise.race([pb.then(() => 'terminou'), dormir(800).then(() => 'esperando')]);
    confere(antes === 'esperando', `${rotulo}: a 2ª conexão ficou ESPERANDO o lock da 1ª`);
    await a.query('commit');
    const rb = await pb; await b.query('commit');
    return [ra, rb];
  } finally { await a.end(); await b.end(); }
}

// (a) duas decisões simultâneas da MESMA proposta: uma executa, a outra recebe o replay
{
  const data = await viagem(10); const tel = fone();
  const p = await propor('criar', argsCriar(data, tel, 1), 'Criar conc a');
  const id = p.proposta_id;
  const [ra, rb] = await dueloDeDecisao(id, id, '(a) mesma proposta');
  confere(ra.success && ra.codigo === 'CONCLUIDA' && !ra.replay, '(a) a 1ª executou');
  confere(rb.success && rb.replay === true && rb.operacao_id === ra.operacao_id, '(a) a 2ª recebeu o replay da mesma operação');
  const n = (await admin.query("select count(*)::int n from reservations where whatsapp_source_message_id = 'assistente-' || $1::text", [id])).rows[0].n;
  const o = (await admin.query('select count(*)::int n from bot_operacoes where proposta_id = $1', [id])).rows[0].n;
  confere(n === 1 && o === 1, `(a) 1 reserva e 1 operação (veio ${n} e ${o})`);
}

// (b1) duas propostas de criar a MESMA reserva (mesmo passageiro, mesma viagem): uma cria, a outra recusa RESERVA_DUPLICADA
{
  const data = await viagem(10); const tel = fone();
  const p1 = await propor('criar', argsCriar(data, tel, 1), 'Criar conc b1-1');
  const p2 = await propor('criar', argsCriar(data, tel, 1), 'Criar conc b1-2');
  const [r1, r2] = await dueloDeDecisao(p1.proposta_id, p2.proposta_id, '(b1) duas propostas iguais');
  confere(r1.success && !r2.success && r2.codigo === 'RESERVA_DUPLICADA', `(b1) uma criou e a outra foi recusada (${r1.codigo} / ${r2.codigo})`);
  const n = (await admin.query("select count(*)::int n from reservations r join customers c on c.id = r.customer_id join trips t on t.id = r.trip_id where t.trip_date = $1 and c.phone = fn_normalizar_telefone($2)", [data, tel])).rows[0].n;
  confere(n === 1, `(b1) 1 reserva no banco (veio ${n})`);
}

// (b2) duas criações de passageiros diferentes que juntas passam da capacidade (2 lugares, 2 + 2): uma recusa CAPACIDADE_EXCEDIDA
{
  const data = await viagem(2);
  const p1 = await propor('criar', argsCriar(data, fone(), 2), 'Criar conc b2-1');
  const p2 = await propor('criar', argsCriar(data, fone(), 2), 'Criar conc b2-2');
  const [r1, r2] = await dueloDeDecisao(p1.proposta_id, p2.proposta_id, '(b2) capacidade');
  confere(r1.success && !r2.success && /capacidade|vaga|lugar/i.test(JSON.stringify(r2)), `(b2) uma coube e a outra foi recusada por falta de vaga (${r1.codigo} / ${r2.codigo}: ${r2.mensagem ?? r2.message ?? ''})`);
  const o = (await admin.query("select coalesce(sum(r.quantity),0)::int n from reservations r join trips t on t.id = r.trip_id where t.trip_date = $1 and t.direction='ida' and r.status <> 'cancelada'", [data])).rows[0].n;
  confere(o === 2, `(b2) ocupação final 2 de 2 (veio ${o})`);
}

// (c) substituição concorrente: duas conexões propõem "no lugar" da mesma proposta antiga (p_substitui_id) e depois (p_substituir)
async function duelloDeProposta(rotulo, fazer, alvoSql, alvoParams) {
  const a = await conectar(); const b = await conectar();
  try {
    await abrir(a); await abrir(b);
    const ra = await fazer(a, 'A');
    const pb = fazer(b, 'B');
    const antes = await Promise.race([pb.then(() => 'terminou'), dormir(800).then(() => 'esperando')]);
    confere(antes === 'esperando', `${rotulo}: a 2ª proposta ficou ESPERANDO a 1ª`);
    await a.query('commit');
    const rb = await pb; await b.query('commit');
    const abertas = (await admin.query(alvoSql, alvoParams)).rows[0].n;
    return [ra, rb, abertas];
  } finally { await a.end(); await b.end(); }
}
{
  const data = await viagem(10); const tel = fone();
  const criada = await propor('criar', argsCriar(data, tel, 1), 'Criar conc c');
  const dec = await (async () => { await abrir(admin); const r = await decidir(admin, criada.proposta_id); await admin.query('commit'); return r; })();
  const reserva = dec.reserva_id;
  const velha = await propor('cancelar', {}, 'Cancelar conc c0', reserva);
  const fazer = (c, quem) => chamar(c, "select rpc_assistente_propor($1,'web',$2,'cancelar','{}'::jsonb,$3,$4,null,null,null,gen_random_uuid(),10,false,'assistente',$5) r", [ator, 'conc-' + rodada, 'Cancelar conc c-' + quem, reserva, velha.proposta_id]);
  const [ra, rb, abertas] = await duelloDeProposta('(c1) substitui_id', fazer, "select count(*)::int n from assistente_propostas where reserva_id = $1 and tipo = 'cancelar' and estado = 'aguardando'", [reserva]);
  confere(ra.success && !rb.success, `(c1) só uma substituição da mesma proposta antiga vale (${ra.codigo ?? 'ok'} / ${rb.codigo ?? 'ok'})`);
  confere(abertas === 1, `(c1) exatamente 1 proposta aguardando para o alvo (veio ${abertas})`);

  const fazer2 = (c, quem) => chamar(c, "select rpc_assistente_propor($1,'web',$2,'cancelar','{}'::jsonb,$3,$4,null,null,null,gen_random_uuid(),10,true) r", [ator, 'conc-' + rodada, 'Cancelar conc d-' + quem, reserva]);
  const [rc, rd, abertas2] = await duelloDeProposta('(c2) p_substituir', fazer2, "select count(*)::int n from assistente_propostas where reserva_id = $1 and tipo = 'cancelar' and estado = 'aguardando'", [reserva]);
  confere(rc.success && rd.success, `(c2) as duas propostas foram aceitas (${rc.codigo ?? 'ok'} / ${rd.codigo ?? 'ok'})`);
  // ACHADO conhecido (#841): p_substituir (boolean) não serializa; a 2ª não enxerga a nova proposta da 1ª e ficam 2 aguardando.
  // Consequência medida abaixo: confirmar as duas cancela UMA vez e a outra é recusada (sem efeito duplicado). Correção possível: pg_advisory_xact_lock no alvo.
  console.log(`${abertas2 === 1 ? 'ok   ' : 'ACHADO'} (c2) propostas aguardando para o alvo após duas substituições simultâneas: ${abertas2}`);
  const ids = (await admin.query("select id from assistente_propostas where reserva_id = $1 and tipo = 'cancelar' and estado = 'aguardando'", [reserva])).rows.map((x) => x.id);
  const res = [];
  for (const i of ids) { await abrir(admin); res.push(await decidir(admin, i, null)); await admin.query('commit'); }
  confere(res.filter((r) => r.success && !r.replay).length === 1, `(c3) confirmar todas as aguardando cancela UMA vez (${res.map((r) => r.codigo).join(' / ')})`);
}

await admin.end();
console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo ok');
process.exit(falhas ? 1 : 0);
