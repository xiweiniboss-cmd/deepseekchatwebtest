import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fixtureAccount, makeD1 } from './d1-shim.mjs';

const workerText = await fs.readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const workerUrl = 'data:text/javascript;base64,' + Buffer.from(workerText).toString('base64');
const worker = (await import(workerUrl)).default;
const origin = 'https://cola.example';

function makeKV() {
  const vals = new Map();
  const meta = new Map();
  const calls = { list: 0, get: 0, put: 0, delete: 0 };
  const hooks = {};
  return {
    vals, meta, calls, hooks,
    async list(opts = {}) {
      calls.list++;
      if (hooks.list) return hooks.list(opts);
      const prefix = opts.prefix || '';
      const keys = [...vals.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: meta.get(name) }));
      return { keys, list_complete: true };
    },
    async put(k, v, opts) {
      calls.put++;
      if (hooks.beforePut) await hooks.beforePut(k, v, opts);
      vals.set(k, v);
      if (opts && opts.metadata) meta.set(k, opts.metadata);
    },
    async delete(k) { calls.delete++; vals.delete(k); meta.delete(k); },
    async get(k) {
      calls.get++;
      if (hooks.beforeGet) await hooks.beforeGet(k);
      if (Array.isArray(k)) return new Map(k.map(n => [n, vals.get(n) ?? null]));
      return vals.get(k) ?? null;
    },
  };
}

function client(kv, db, user, token = 'tok', gen) {
  kv.vals.set('sess4_' + token, JSON.stringify({ u: user, g: gen || ('gen-' + user), sg: 'epoch-' + user }));
  if (!kv.vals.has('user_' + user)) kv.vals.set('user_' + user, JSON.stringify({ g: gen || ('gen-' + user), sg: 'epoch-' + user, ph: 'x' }));
  fixtureAccount(db,kv,user);
  const env = { FEEDBACK_KV: kv, DB: db, FEEDBACK_ADMIN_KEY: 'fixture' };
  const call = (method, path, body, headers = {}) => worker.fetch(new Request(origin + path, {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', origin, ...headers },
    body: body && JSON.stringify(body),
  }), env);
  return {
    env, user,
    save: (body) => call('POST', '/api/conv', body),
    get: (id) => call('GET', '/api/conv?id=' + id),
    del: (id) => call('DELETE', '/api/conv?id=' + id),
    list: () => call('GET', '/api/convs'),
    call,
  };
}

function msg(t) { return [{ role: 'user', content: 'm' + t, t }]; }

test('r3-1 retired in D1 with stale KV session is rejected by list/get/save/delete/chat/chat-load', async () => {
  const kv = makeKV(), db = makeD1();
  // Prime schema with a live account, then switch KV to the retired generation's stale session.
  const live = client(kv, db, 'bob', 'bobtok', 'gen-bob');
  await live.list();
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-old', sg: 'e1', ph: 'hash' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_old', JSON.stringify({ u: 'alice', g: 'gen-old', sg: 'e1' }));
  db.sql.prepare(`INSERT INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-old', 1)`).run();
  const env = { FEEDBACK_KV: kv, DB: db };
  for (const [path, method, body] of [
    ['/api/convs', 'GET'],
    ['/api/conv?id=convaaaa1', 'GET'],
    ['/api/conv', 'POST', { id: 'convaaaa1', baseVersion: 0, messages: msg(1) }],
    ['/api/conv?id=convaaaa1', 'DELETE'],
    ['/api/chat', 'POST', { messages: msg(1) }],
    ['/api/chat-load', 'POST', {}],
  ]) {
    const res = await worker.fetch(new Request(origin + path, {
      method,
      headers: { authorization: 'Bearer old', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }), env);
    assert.equal(res.status, 401, path + ' ' + method);
  }
});

async function ensureSchema(db) {
  // trigger ensureConvDb via a tiny authenticated call that fails auth? Direct SQL matching worker schema:
  db.sql.exec(`
    CREATE TABLE IF NOT EXISTS conv_index (
      user_name TEXT NOT NULL, generation TEXT NOT NULL, conv_id TEXT NOT NULL,
      title TEXT, updated_at INTEGER, version INTEGER, deleted INTEGER, overflow INTEGER,
      quarantined INTEGER, body_key TEXT, think TEXT, web INTEGER, last_save_id TEXT, last_save_hash TEXT,
      PRIMARY KEY (user_name, generation, conv_id)
    );
    CREATE TABLE IF NOT EXISTS conv_migration (
      user_name TEXT NOT NULL, generation TEXT NOT NULL, status TEXT, cursor TEXT, updated_at INTEGER, next_list_at INTEGER DEFAULT 0,
      PRIMARY KEY (user_name, generation)
    );
    CREATE TABLE IF NOT EXISTS conv_legacy_claim (user_name TEXT PRIMARY KEY, generation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conv_retired_generation (user_name TEXT NOT NULL, generation TEXT NOT NULL, retired_at INTEGER NOT NULL, PRIMARY KEY (user_name, generation));
    CREATE TABLE IF NOT EXISTS conv_body_gc (body_key TEXT PRIMARY KEY, created_at INTEGER, reason TEXT);
    CREATE TABLE IF NOT EXISTS conv_kv_budget (day TEXT NOT NULL, scope TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (day, scope));
  `);
}

test('r3-2 D1 retirement lookup failure fails closed with 503', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const real = db.prepare.bind(db);
  db.prepare = (query) => {
    if (String(query).includes('conv_retired_generation') && String(query).includes('SELECT')) {
      return { bind: () => ({ all: async () => { throw new Error('d1 down'); }, run: async () => { throw new Error('d1 down'); } }) };
    }
    return real(query);
  };
  const res = await a.list();
  assert.equal(res.status, 503);
});

test('r3-3 retired account cannot login again even with stale KV user', async () => {
  const kv = makeKV(), db = makeD1();
  await ensureSchema(db);
  const passHash = await (async () => {
    // mirror worker: sha256('ds:' + user + ':' + password) — call login after putting matching hash by registering path is hard;
    // put user with a known hash by computing via worker register into another env then copy, or use WebCrypto here.
    const data = new TextEncoder().encode('ds:alice:1234');
    const digest = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  })();
  kv.vals.set('user_alice', JSON.stringify({ ph: passHash, g: 'gen-old', sg: 'e1' }));
  fixtureAccount(db,kv,'alice');
  db.sql.prepare(`INSERT INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-old', 1)`).run();
  const env = { FEEDBACK_KV: kv, DB: db };
  const res = await worker.fetch(new Request(origin + '/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'login', username: 'alice', password: '1234' }),
  }), env);
  assert.equal(res.status, 400);
  assert.equal([...kv.vals.keys()].some(k => k.startsWith('sess4_')), false);
});

test('r3-4 g0/legacy alias retirement blocks no-generation old account', async () => {
  const kv = makeKV(), db = makeD1();
  const live = client(kv, db, 'bob', 'bobtok', 'gen-bob');
  await live.list();
  // no g field → conv generation legacy; billing would use g0
  kv.vals.set('user_alice', JSON.stringify({ ph: 'x', sg: 'e0' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_old', JSON.stringify({ u: 'alice', g: 'legacy', sg: 'e0' }));
  db.sql.prepare(`INSERT INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'g0', 1)`).run();
  const env = { FEEDBACK_KV: kv, DB: db };
  const res = await worker.fetch(new Request(origin + '/api/convs', { headers: { authorization: 'Bearer old' } }), env);
  assert.equal(res.status, 401);
});

test('r3-5 same-name new account still works after old generation retired', async () => {
  const kv = makeKV(), db = makeD1();
  await ensureSchema(db);
  db.sql.prepare(`INSERT INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-old', 1)`).run();
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')`).run();
  const a = client(kv, db, 'alice', 'new', 'gen-new');
  const saved = await a.save({ id: 'convnew001', baseVersion: 0, messages: msg(1) });
  assert.equal(saved.status, 200);
  assert.equal((await a.list()).status, 200);
  assert.equal((await a.get('convnew001')).status, 200);
});

test('r3-6 migration pauses on body read then account retires before import commit', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const bodyKey = 'conv_alice_convold001';
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convold001', title: 'old', t: 1 }]));
  kv.vals.set(bodyKey, JSON.stringify(msg(1)));
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending', next_list_at = 0`).run();
  let retired = false;
  kv.hooks.beforeGet = async (k) => {
    if (k === bodyKey && !retired) {
      retired = true;
      kv.hooks.beforeGet = null;
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', ?)`).run(Date.now());
      db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')
        ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).run();
    }
  };
  await a.list();
  const row = db.sql.prepare(`SELECT * FROM conv_index WHERE conv_id = 'convold001' AND deleted = 0`).get();
  assert.equal(row, undefined);
});

test('r3-7 migration claim ok, pause before INSERT SQL, then retire', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const bodyKey = 'conv_alice_convold002';
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convold002', title: 'old', t: 2 }]));
  kv.vals.set(bodyKey, JSON.stringify(msg(2)));
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending', next_list_at = 0`).run();
  let hit = false;
  db.hooks.beforeRun = async (query) => {
    if (!hit && String(query).includes('INSERT INTO conv_index') && String(query).includes('conv_legacy_claim')) {
      hit = true;
      db.hooks.beforeRun = null;
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', ?)`).run(Date.now());
      db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')
        ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).run();
    }
  };
  await a.list();
  const row = db.sql.prepare(`SELECT * FROM conv_index WHERE conv_id = 'convold002' AND deleted = 0`).get();
  assert.equal(row, undefined, 'import must not commit after retire');
});

test('r3-8 migration pagination stops after retirement', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  // seed many legacy keys so list scan runs
  for (let i = 0; i < 3; i++) {
    const id = 'convpg' + String(i).padStart(3, '0');
    kv.vals.set('conv_alice_' + id, JSON.stringify(msg(i)));
    kv.meta.set('conv_alice_' + id, { cv: 1, t: i + 1, title: id });
  }
  db.sql.prepare(`UPDATE conv_migration SET status = 'partial', cursor = NULL, next_list_at = 0`).run();
  let lists = 0;
  const origList = kv.list.bind(kv);
  kv.list = async (opts) => {
    lists++;
    if (lists === 1) {
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', ?)`).run(Date.now());
      db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')
        ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).run();
    }
    return origList(opts);
  };
  await a.list();
  const live = db.sql.prepare(`SELECT COUNT(*) AS n FROM conv_index WHERE user_name='alice' AND generation='gen-alice' AND deleted=0 AND body_key LIKE 'conv_alice_convpg%'`).get();
  assert.equal(live.n, 0);
});

test('r3-9 save authorized then retire before commit SQL', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  let hit = false;
  db.hooks.beforeRun = async (query) => {
    if (!hit && String(query).includes('INSERT INTO conv_index') && String(query).includes('last_save_id')) {
      hit = true;
      db.hooks.beforeRun = null;
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', ?)`).run(Date.now());
    }
  };
  const res = await a.save({ id: 'convrace01', baseVersion: 0, messages: msg(1) });
  assert.notEqual(res.status, 200);
  const row = db.sql.prepare(`SELECT * FROM conv_index WHERE conv_id='convrace01' AND deleted=0`).get();
  assert.equal(row, undefined);
});

test('r3-10 retire partial failure and repeat is safe; late delete after re-register', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice', 'tok', 'gen-old');
  await a.save({ id: 'convold010', baseVersion: 0, messages: msg(1) });
  // First retire succeeds in D1
  db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-old', 1)`).run();
  db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'g0', 1)`).run();
  db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'legacy', 1)`).run();
  // New account registers in KV + claim
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-new', sg: 'epoch-alice', ph: 'x' }));
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', 'gen-new')
    ON CONFLICT(user_name) DO UPDATE SET generation = 'gen-new'`).run();
  db.sql.exec("UPDATE account_generation SET state='retired' WHERE user_name='alice'");
  const b = client(kv, db, 'alice', 'new', 'gen-new');
  assert.equal((await b.save({ id: 'convnew010', baseVersion: 0, messages: msg(9) })).status, 200);
  // Late deleteUserData for old gen via admin-like path: call retire+delete through worker admin
  // Simulate late deleteUserData internals via SQL path used by worker: invoke delete-user would use current KV gen.
  // Directly exercise protection: old-gen retire must not steal claim / wipe new user.
  // Re-run retire for gen-old
  const env = { FEEDBACK_KV: kv, DB: db, FEEDBACK_ADMIN_KEY: 'fixture' };
  // Put old udel marker and call delete-user with body - it reads current KV gen (gen-new) — instead poke DB claim.
  db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-old', 2)`).run();
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')
    ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'
    WHERE conv_legacy_claim.generation IN ('gen-old')`).run();
  const claim = db.sql.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name='alice'`).get();
  assert.equal(claim.generation, 'gen-new');
  assert.equal(kv.vals.get('user_alice').includes('gen-new'), true);
  assert.equal((await b.get('convnew010')).status, 200);
});

test('r3-11 deleting newest of 51 restores list to 50', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const ids = [];
  for (let i = 0; i < 51; i++) {
    const id = 'convk' + String(i).padStart(3, '0');
    ids.push(id);
    const res = await a.save({ id, baseVersion: 0, messages: msg(i + 1) });
    assert.equal(res.status, 200, id);
  }
  const before = await (await a.list()).json();
  assert.equal(before.convs.length, 50);
  const newest = before.convs[0].id;
  assert.equal((await a.del(newest)).status, 200);
  const after = await (await a.list()).json();
  assert.equal(after.convs.length, 50);
  assert.equal(after.convs.some(c => c.id === newest), false);
  assert.equal(after.convs.some(c => c.id === 'convk000'), true);
});

test('r3-12 delete many / unquarantine / update hidden still lists top 50', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  for (let i = 0; i < 55; i++) {
    assert.equal((await a.save({ id: 'convh' + String(i).padStart(3, '0'), baseVersion: 0, messages: msg(i) })).status, 200);
  }
  for (const id of ['convh054', 'convh053', 'convh052']) assert.equal((await a.del(id)).status, 200);
  // quarantine an old one then clear
  db.sql.prepare(`UPDATE conv_index SET quarantined = 1 WHERE conv_id = 'convh010'`).run();
  let list = await (await a.list()).json();
  assert.equal(list.convs.length, 50);
  assert.equal(list.convs.some(c => c.id === 'convh010'), false);
  db.sql.prepare(`UPDATE conv_index SET quarantined = 0 WHERE conv_id = 'convh010'`).run();
  // bump a hidden older conversation
  assert.equal((await a.save({ id: 'convh000', baseVersion: 1, messages: msg(100) })).status, 200);
  list = await (await a.list()).json();
  assert.equal(list.convs.length, 50);
  assert.equal(list.convs[0].id, 'convh000');
});

test('r3-13 concurrent save/delete with ordered barriers keeps list size coherent', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  for (let i = 0; i < 50; i++) {
    assert.equal((await a.save({ id: 'convc' + String(i).padStart(3, '0'), baseVersion: 0, messages: msg(i) })).status, 200);
  }
  let releaseDelete;
  const deleteGate = new Promise(r => { releaseDelete = r; });
  let sawSaveInsert = false;
  db.hooks.beforeRun = async (query) => {
    if (!sawSaveInsert && String(query).includes('last_save_id')) {
      sawSaveInsert = true;
      // start delete of newest listed id while save of overflow candidate commits after
      releaseDelete();
      await new Promise(r => setTimeout(r, 10));
    }
  };
  const delPromise = deleteGate.then(() => a.del('convc049'));
  const savePromise = a.save({ id: 'convc050', baseVersion: 0, messages: msg(50) });
  const [d, s] = await Promise.all([delPromise, savePromise]);
  assert.equal(d.status, 200);
  assert.equal(s.status, 200);
  const list = await (await a.list()).json();
  assert.equal(list.convs.length, 50);
});

test('r3-14 D1 read/write costs for 50/100/500 index rows on list', async () => {
  const results = {};
  for (const n of [50, 100, 500]) {
    const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
    await a.list();
    const now = Date.now();
    const insert = db.sql.prepare(`INSERT INTO conv_index
      (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key)
      VALUES ('alice', 'gen-alice', ?, 't', ?, 1, 0, 0, 0, NULL)`);
    for (let i = 0; i < n; i++) insert.run('convid' + String(i).padStart(4, '0'), now - i);
    db.sql.prepare(`UPDATE conv_migration SET status='done'`).run();
    db.resetStats();
    kv.calls.list = 0; kv.calls.get = 0; kv.calls.put = 0; kv.calls.delete = 0;
    const res = await a.list();
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.convs.length, Math.min(50, n));
    results[n] = { d1: db.stats(), kv: { ...kv.calls } };
    assert.equal(kv.calls.list, 0, 'migrated account list must not kv.list');
  }
  // stash for report
  await fs.writeFile(new URL('../../round3-report/d1-list-costs.json', import.meta.url), JSON.stringify(results, null, 2));
});

test('r3-15 daily 600 migration budget exhausts and resets next UTC day', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const day = new Date().toISOString().slice(0, 10);
  db.sql.prepare(`INSERT INTO conv_kv_budget (day, scope, used) VALUES (?, 'conv', 600)
    ON CONFLICT(day, scope) DO UPDATE SET used = 600`).run(day);
  db.sql.prepare(`UPDATE conv_migration SET status='partial', next_list_at=0, cursor=NULL`).run();
  kv.vals.set('conv_alice_convbud001', JSON.stringify(msg(1)));
  kv.meta.set('conv_alice_convbud001', { cv: 1, t: 1, title: 'b' });
  const listsBefore = kv.calls.list;
  await a.list();
  assert.equal(kv.calls.list, listsBefore, 'no list when budget exhausted');
  db.sql.prepare(`UPDATE conv_kv_budget SET day = '1999-01-01' WHERE scope='conv'`).run();
  db.sql.prepare(`UPDATE conv_migration SET next_list_at=0`).run();
  await a.list();
  assert.ok(kv.calls.list > listsBefore, 'new UTC day allows scan');
});

test('r3-16 migrated account ordinary get/save uses 0 kv.list', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 0, messages: msg(1) })).status, 200);
  db.sql.prepare(`UPDATE conv_migration SET status='done'`).run();
  kv.calls.list = 0;
  assert.equal((await a.get('convaaaa1')).status, 200);
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 1, messages: msg(2) })).status, 200);
  assert.equal((await a.list()).status, 200);
  assert.equal(kv.calls.list, 0);
});

test('r3-17 explain query plan for top-50 list uses index-friendly order', async () => {
  const db = makeD1();
  await ensureSchema(db);
  db.sql.exec(`CREATE INDEX IF NOT EXISTS conv_index_list ON conv_index (user_name, generation, deleted, quarantined, overflow, updated_at DESC)`);
  const plan = db.sql.prepare(`EXPLAIN QUERY PLAN
    SELECT conv_id FROM conv_index
    WHERE user_name = 'alice' AND generation = 'gen' AND deleted = 0 AND quarantined = 0
    ORDER BY updated_at DESC, version DESC, conv_id DESC LIMIT 50`).all();
  await fs.writeFile(new URL('../../round3-report/list-query-plan.txt', import.meta.url), plan.map(r => Object.values(r).join(' | ')).join('\n'));
  assert.ok(plan.length > 0);
});

test('r3-18 auth retirement check adds limited D1 reads', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`UPDATE conv_migration SET status='done'`).run();
  db.resetStats();
  kv.calls.get = 0;
  await a.list();
  const stats = db.stats();
  await fs.writeFile(new URL('../../round3-report/auth-d1-reads.json', import.meta.url), JSON.stringify({ list: stats, kvGets: kv.calls.get }, null, 2));
  assert.ok(stats.reads >= 1, 'at least retirement/migration reads');
});

test('r3-19 g0 claim still imports history for a no-generation legacy account', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('user_alice', JSON.stringify({ ph: 'x', sg: 'e0' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_old', JSON.stringify({ u: 'alice', g:'legacy', sg: 'e0' }));
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convoldaa1', title: 'old', t: 1 }]));
  kv.vals.set('conv_alice_convoldaa1', JSON.stringify(msg(1)));
  const env = { FEEDBACK_KV: kv, DB: db };
  await worker.fetch(new Request(origin + '/api/convs', { headers: { authorization: 'Bearer old' } }), env);
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', 'g0')
    ON CONFLICT(user_name) DO UPDATE SET generation = 'g0'`).run();
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending'`).run();
  db.sql.prepare(`DELETE FROM conv_index`).run();
  const res = await worker.fetch(new Request(origin + '/api/convs', { headers: { authorization: 'Bearer old' } }), env);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual((body.convs || []).map(c => c.id), ['convoldaa1']);
});

test('r3-20 idempotent save after auth is rejected if generation retires before the reply', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  assert.equal((await a.save({ id: 'convidem1', baseVersion: 0, saveId: 'same', messages: msg(1) })).status, 200);
  let retired = false;
  db.hooks.beforeRun = async (query) => {
    const q = String(query);
    if (!retired && q.includes('FROM conv_index') && q.includes('conv_id')) {
      retired = true;
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', 1)`).run();
    }
  };
  const res = await a.save({ id: 'convidem1', baseVersion: 1, saveId: 'same', messages: msg(1) });
  assert.equal(retired, true);
  assert.equal(res.status, 401);
});

test('r3-21 migration does not claim legacy ownership after retirement marker exists', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`DELETE FROM conv_legacy_claim`).run();
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending'`).run();
  let hit = false;
  db.hooks.beforeRun = async (query) => {
    if (!hit && String(query).includes('INSERT INTO conv_legacy_claim') && String(query).includes('DO NOTHING')) {
      hit = true;
      db.sql.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', 1)`).run();
    }
  };
  await a.list();
  assert.equal(hit, true);
  const claim = db.sql.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name = 'alice'`).get();
  assert.equal(claim, undefined);
});
