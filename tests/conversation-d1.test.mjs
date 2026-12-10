import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fixtureAccount, makeD1 } from './d1-shim.mjs';

const workerText = await fs.readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'))).default;
const origin = 'https://cola.example';

function makeKV() {
  const vals = new Map();
  const meta = new Map();
  const calls = { list: 0 };
  return {
    vals, meta, calls,
    async list({ prefix }) {
      calls.list++;
      const keys = [...vals.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({ name, metadata: meta.get(name) }));
      return { keys, list_complete: true };
    },
    async put(k, v, opts) { vals.set(k, v); if (opts && opts.metadata) meta.set(k, opts.metadata); },
    async delete(k) { vals.delete(k); meta.delete(k); },
    async get(k) {
      if (Array.isArray(k)) return new Map(k.map(n => [n, vals.get(n) ?? null]));
      return vals.get(k) ?? null;
    },
  };
}

function client(kv, db, user, token = 'tok') {
  kv.vals.set('sess4_' + token, JSON.stringify({u:user,g:'gen-'+user,sg:''}));
  if (!kv.vals.has('user_' + user)) kv.vals.set('user_' + user, JSON.stringify({ g: 'gen-' + user }));
  fixtureAccount(db,kv,user);
  const env = { FEEDBACK_KV: kv, DB: db };
  const call = (method, path, body) => worker.fetch(new Request(origin + path, {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), env);
  return {
    save: (body) => call('POST', '/api/conv', body),
    get: (id) => call('GET', '/api/conv?id=' + id),
    del: (id) => call('DELETE', '/api/conv?id=' + id),
    list: () => call('GET', '/api/convs'),
  };
}

test('reopened conversation keeps server version so the next save is not stale', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const saved = await a.save({ id: 'convaaaa1', messages: [{ role: 'user', content: 'one', t: 1 }] });
  assert.equal(saved.status, 200);
  const opened = await (await a.get('convaaaa1')).json();
  assert.equal(opened.version, 1);
  const again = await a.save({ id: 'convaaaa1', baseVersion: opened.version, saveId: 'save-2', messages: [{ role: 'user', content: 'two', t: 2 }] });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).version, 2);
});

test('same saveId with a newer base does not pretend an unsaved edit succeeded', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 0, saveId: 'same', messages: [{ role: 'user', content: 'v1', t: 1 }] })).status, 200);
  const stale = await a.save({ id: 'convaaaa1', baseVersion: 0, saveId: 'other', messages: [{ role: 'user', content: 'old', t: 2 }] });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).stale, true);
  const retrySame = await a.save({ id: 'convaaaa1', baseVersion: 1, saveId: 'same', messages: [{ role: 'user', content: 'v1 again', t: 3 }] });
  // 相同 saveId 但正文不同，不能当成上一次成功保存的重试。
  assert.equal(retrySame.status, 409);
  const body = await (await a.get('convaaaa1')).json();
  assert.equal(body.messages[0].content, 'v1');
});

test('deleted legacy conversation is not revived by later migration', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  kv.vals.set('conv_alice_convdead01', JSON.stringify([{ role: 'user', content: 'old', t: 1 }]));
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convdead01', title: 'old', t: 1 }]));
  assert.equal((await a.del('convdead01')).status, 200);
  const listed = await (await a.list()).json();
  assert.deepEqual((listed.convs || []).map(c => c.id), []);
  const late = await a.save({ id: 'convdead01', messages: [{ role: 'user', content: 'late', t: 2 }] });
  assert.equal(late.status, 409);
  assert.equal((await late.json()).deleted, true);
});

test('saves and reads of indexed conversations do not call kv.list', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convaaaa1', messages: [{ role: 'user', content: 'one', t: 1 }] });
  await a.get('convaaaa1');
  assert.equal(kv.calls.list, 0);
});

test('users cannot read each other conversations', async () => {
  const kv = makeKV(), db = makeD1();
  const alice = client(kv, db, 'alice', 'ta');
  const bob = client(kv, db, 'bob', 'tb');
  await alice.save({ id: 'convaaaa1', messages: [{ role: 'user', content: 'alice', t: 1 }] });
  const listed = await (await bob.list()).json();
  assert.deepEqual(listed.convs, []);
  const gotRes = await bob.get('convaaaa1');
  assert.equal(gotRes.status, 404);
  const got = await gotRes.json();
  assert.equal(got.messages, undefined);
});

test('retention hides overflow without deleting bodies', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  for (let i = 0; i < 51; i++) {
    const id = 'conv' + String(i).padStart(5, '0');
    const res = await a.save({ id, messages: [{ role: 'user', content: 'm' + i, t: i + 1 }] });
    assert.equal(res.status, 200);
  }
  const listed = await (await a.list()).json();
  assert.equal(listed.convs.length, 50);
  const bodies = [...kv.vals.keys()].filter(k => k.startsWith('convb_alice_'));
  assert.equal(bodies.length, 51);
});

test('superseded body is reclaimed only after 24h and only if unreferenced', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 0, saveId: 's1', messages: [{ role: 'user', content: 'one', t: 1 }] })).status, 200);
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 1, saveId: 's2', messages: [{ role: 'user', content: 'two', t: 2 }] })).status, 200);
  const gc = db.sql.prepare('SELECT body_key, created_at FROM conv_body_gc').all();
  assert.equal(gc.length, 1);
  const oldKey = gc[0].body_key;
  assert.equal(kv.vals.has(oldKey), true, 'fresh superseded body stays during grace');
  const current = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convaaaa1').body_key;
  assert.notEqual(current, oldKey);
  db.sql.prepare('UPDATE conv_body_gc SET created_at = ?').run(Date.now() - 25 * 60 * 60 * 1000);
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 2, saveId: 's3', messages: [{ role: 'user', content: 'three', t: 3 }] })).status, 200);
  assert.equal(kv.vals.has(oldKey), false, 'expired unreferenced convb body is deleted');
  assert.equal(kv.vals.has(current), true, 'current body stays');
});

test('re-registered same username does not inherit retired legacy conversations', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convold001', title: 'old', t: 1 }]));
  kv.vals.set('conv_alice_convold001', JSON.stringify([{ role: 'user', content: 'old', t: 1 }]));
  assert.deepEqual((await (await a.list()).json()).convs.map(c => c.id), ['convold001']);
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__')
    ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).run();
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-new' }));
  db.sql.exec("UPDATE account_generation SET state='retired' WHERE user_name='alice'");
  assert.equal((await a.list()).status,401);
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_tok',JSON.stringify({u:'alice',g:'gen-new',sg:''}));
  assert.deepEqual((await (await a.list()).json()).convs, []);
});

test('conversation prefix scans share one daily KV list budget of 600', async () => {
  const kv = makeKV(), db = makeD1();
  const day = new Date().toISOString().slice(0, 10);
  // 先让建表发生
  const seed = client(kv, db, 'seed');
  await seed.list();
  db.sql.prepare(`INSERT INTO conv_kv_budget (day, scope, used) VALUES (?, 'conv', 600)
    ON CONFLICT(day, scope) DO UPDATE SET used = 600`).run(day);
  const before = kv.calls.list;
  const bob = client(kv, db, 'bob');
  kv.vals.set('conv_bob_convlost01', '[]');
  kv.meta.set('conv_bob_convlost01', { cv: 1, title: 'lost', t: Date.now() });
  await bob.list();
  assert.equal(kv.calls.list, before, 'exhausted budget skips prefix scan');
});

test('summary entry with no legacy body and expired delete marker is not revived', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convdead01', title: 'dead', t: 1 }]));
  const listed = await (await a.list()).json();
  assert.deepEqual(listed.convs.map(c => c.id), []);
  const save = await a.save({ id: 'convdead01', baseVersion: 0, saveId: 'n1', messages: [{ role: 'user', content: 'revived', t: 3 }] });
  // 一次读到 null 不能写成永久墓碑，先隔离并让客户端重试。
  assert.equal(save.status, 503);
  assert.equal((await save.json()).deleted, undefined);
});

test('a failed legacy-body read does not import or revive a summary entry', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convdead01', title: 'dead', t: 1 }]));
  const originalGet = kv.get.bind(kv);
  kv.get = async (k) => {
    if (k === 'conv_alice_convdead01') throw new Error('body read down');
    return originalGet(k);
  };
  const listed = await (await a.list()).json();
  assert.deepEqual(listed.convs.map(c => c.id), []);
  const rows = db.sql.prepare('SELECT conv_id FROM conv_index').all();
  assert.equal(rows.length, 0);
  const save = await a.save({ id: 'convdead01', baseVersion: 0, saveId: 'n1', messages: [{ role: 'user', content: 'revived', t: 3 }] });
  assert.equal(save.status, 503);
});

test('a failed summary-body read leaves migration retryable so the conversation can be imported later', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convlive01', title: 'live', t: 1 }]));
  const originalGet = kv.get.bind(kv);
  let failBody = true;
  kv.get = async (k) => {
    if (k === 'conv_alice_convlive01') {
      if (failBody) throw new Error('body read down');
      return '[]';
    }
    return originalGet(k);
  };
  const first = await (await a.list()).json();
  assert.deepEqual(first.convs.map(c => c.id), []);
  const mig = db.sql.prepare("SELECT status FROM conv_migration WHERE user_name = 'alice'").all();
  assert.equal(mig[0].status, 'partial');
  failBody = false;
  const second = await (await a.list()).json();
  assert.deepEqual(second.convs.map(c => c.id), ['convlive01']);
});

test('a failed summary-list read leaves migration retryable for summary-only conversations', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const originalGet = kv.get.bind(kv);
  let failSummary = true;
  kv.get = async (k) => {
    if (k === 'convs_alice') {
      if (failSummary) throw new Error('summary read down');
      return JSON.stringify([{ id: 'convsumonly', title: 'only summary', t: 1 }]);
    }
    if (k === 'conv_alice_convsumonly') return '[]';
    return originalGet(k);
  };
  const first = await (await a.list()).json();
  assert.deepEqual(first.convs.map(c => c.id), []);
  const mig = db.sql.prepare("SELECT status FROM conv_migration WHERE user_name = 'alice'").all();
  assert.equal(mig[0].status, 'partial');
  failSummary = false;
  const second = await (await a.list()).json();
  assert.deepEqual(second.convs.map(c => c.id), ['convsumonly']);
});

test('a failed legacy hist read leaves migration retryable', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const originalGet = kv.get.bind(kv);
  let failHist = true;
  kv.get = async (k) => {
    if (k === 'hist_alice') {
      if (failHist) throw new Error('hist read down');
      return JSON.stringify([{ role: 'user', content: 'old', t: 1 }]);
    }
    return originalGet(k);
  };
  const first = await (await a.list()).json();
  assert.deepEqual(first.convs.map(c => c.id), []);
  const mig = db.sql.prepare("SELECT status FROM conv_migration WHERE user_name = 'alice'").all();
  assert.equal(mig[0].status, 'partial');
  failHist = false;
  const second = await (await a.list()).json();
  assert.deepEqual(second.convs.map(c => c.id), ['legacyhist']);
});
