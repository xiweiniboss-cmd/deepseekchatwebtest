import {reserveConversationScan} from '../_worker.js';
import {frozenAccount} from './frozen-account-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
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
      if (hooks.beforePut) await hooks.beforePut(k);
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
  kv.vals.set('sess4_' + token, JSON.stringify({u:user,g:gen || 'gen-'+user,sg:''}));
  if (!kv.vals.has('user_' + user)) kv.vals.set('user_' + user, JSON.stringify({ g: gen || ('gen-' + user) }));
  fixtureAccount(db,kv,user);
  const env = { FEEDBACK_KV: kv, DB: db, FEEDBACK_ADMIN_KEY: 'fixture' };
  const call = (method, path, body, headers = {}) => worker.fetch(new Request(origin + path, {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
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

test('1 D1 index with temporarily missing KV body returns 503, not an empty 200', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  assert.equal((await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'keep', t: 1 }] })).status, 200);
  const bodyKey = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convaaaa1').body_key;
  kv.vals.delete(bodyKey);
  const res = await a.get('convaaaa1');
  assert.equal(res.status, 503);
  const json = await res.json();
  assert.equal(json.ok, false);
  assert.equal(json.messages, undefined);
});

test('2 body becomes readable again after KV recovers', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'keep', t: 1 }] });
  const bodyKey = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convaaaa1').body_key;
  const saved = kv.vals.get(bodyKey);
  kv.vals.delete(bodyKey);
  assert.equal((await a.get('convaaaa1')).status, 503);
  kv.vals.set(bodyKey, saved);
  const res = await a.get('convaaaa1');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).messages[0].content, 'keep');
});

test('4 new account cannot read old legacy body by old conversation id', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('conv_alice_convold001', JSON.stringify([{ role: 'user', content: 'old-account', t: 1 }]));
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-new', sg: 'epoch-new' }));
  kv.vals.set('sess4_new', JSON.stringify({ u: 'alice', g: 'gen-new', sg: 'epoch-new' }));
  const a = client(kv, db, 'alice', 'new', 'gen-new');
  kv.vals.set('sess4_new', JSON.stringify({ u: 'alice', g: 'gen-new', sg: 'epoch-new' }));
  await a.list();
  db.sql.prepare(`DELETE FROM conv_index`).run();
  db.sql.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES ('alice', '__retired__') ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).run();
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending'`).run();
  db.sql.prepare("UPDATE account_generation SET legacy_key=0 WHERE user_name='alice' AND generation='gen-new'").run();
  kv.vals.set('credential:alice:gen-new',kv.vals.get('user_alice'));
  const res = await a.get('convold001');
  assert.equal(res.status, 404);
  const json = await res.json();
  assert.equal(JSON.stringify(json).includes('old-account'), false);
});

test('5 old session is rejected after same-name re-registration', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-new', sg: 'epoch-new' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_old', 'alice');
  kv.vals.set('sess4_oldjson', JSON.stringify({ u: 'alice', g: 'gen-old', sg: 'epoch-old' }));
  const env = { FEEDBACK_KV: kv, DB: db };
  for (const token of ['old', 'oldjson']) {
    const res = await worker.fetch(new Request(origin + '/api/convs', { headers: { authorization: 'Bearer ' + token } }), env);
    assert.equal(res.status, 401, token);
  }
});

test('6 quarantined conversation cannot be read by direct GET', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`INSERT INTO conv_index (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key)
    VALUES ('alice', 'gen-alice', 'convqua001', 'q', 1, 0, 0, 0, 1, 'conv_alice_convqua001')`).run();
  kv.vals.set('conv_alice_convqua001', JSON.stringify([{ role: 'user', content: 'secret', t: 1 }]));
  const res = await a.get('convqua001');
  assert.equal(res.status, 503);
  assert.equal(JSON.stringify(await res.json()).includes('secret'), false);
});

test('7 account retirement blocks a save that has not committed', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`INSERT INTO conv_retired_generation (user_name, generation, retired_at) VALUES ('alice', 'gen-alice', 1)`).run();
  const res = await a.save({ id: 'convlate01', baseVersion: 0, messages: [{ role: 'user', content: 'late', t: 1 }] });
  assert.notEqual(res.status, 200);
  const rows = db.sql.prepare(`SELECT deleted FROM conv_index WHERE conv_id = 'convlate01'`).all();
  assert.equal(rows.length, 0);
});

test('8 legacy body missing during migration is quarantined and restored later', async () => {
  const f=frozenAccount([{id:'convold001',content:'back'}]);
  const key='conv_alice_convold001', original=f.values[key];
  delete f.values[key];
  assert.throws(f.run,/Snapshot/);
  assert.equal((await f.call('/api/conv?id=convold001')).status,503);
  assert.equal(f.db.sql.prepare('SELECT count(*) n FROM conv_index WHERE deleted=1').get().n,0);
  f.values[key]=original;
  f.run();
  const row=f.db.sql.prepare("SELECT deleted,quarantined FROM conv_index WHERE conv_id='convold001'").get();
  assert.equal(row.deleted,0);
  assert.equal(row.quarantined,0);
  const got=await f.call('/api/conv?id=convold001');
  assert.equal(got.status,200);
  assert.equal((await got.json()).messages[0].content,'back');
});

test('10 new conversation rejects nonzero baseVersion', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const res = await a.save({ id: 'convnew001', baseVersion: 999, messages: [{ role: 'user', content: 'x', t: 1 }] });
  assert.equal(res.status, 409);
});

test('11 missing baseVersion cannot overwrite an existing conversation', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'v1', t: 1 }] });
  const res = await a.save({ id: 'convaaaa1', messages: [{ role: 'user', content: 'old-client', t: 2 }] });
  assert.equal(res.status, 409);
  const got = await (await a.get('convaaaa1')).json();
  assert.equal(got.messages[0].content, 'v1');
});

test('12 illegal version and same saveId with different content are rejected', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const bad = await a.save({ id: 'convnew001', baseVersion: -1, messages: [{ role: 'user', content: 'x', t: 1 }] });
  assert.equal(bad.status, 400);
  const frac = await a.save({ id: 'convnew002', baseVersion: 1.5, messages: [{ role: 'user', content: 'x', t: 1 }] });
  assert.equal(frac.status, 400);
  await a.save({ id: 'convaaaa1', baseVersion: 0, saveId: 'same', messages: [{ role: 'user', content: 'v1', t: 1 }] });
  const retry = await a.save({ id: 'convaaaa1', baseVersion: 1, saveId: 'same', messages: [{ role: 'user', content: 'other', t: 2 }] });
  assert.equal(retry.status, 409);
  const same = await a.save({ id: 'convaaaa1', baseVersion: 0, saveId: 'same', messages: [{ role: 'user', content: 'v1', t: 1 }] });
  assert.equal(same.status, 200);
  assert.equal((await same.json()).version, 1);
});

test('13 committed save whose response is lost is idempotent on retry', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const payload = { id: 'convaaaa1', baseVersion: 0, saveId: 'once', messages: [{ role: 'user', content: 'v1', t: 1 }] };
  assert.equal((await a.save(payload)).status, 200);
  const retry = await a.save(payload);
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).version, 1);
  assert.equal(db.sql.prepare('SELECT version FROM conv_index WHERE conv_id = ?').get('convaaaa1').version, 1);
});

test('14 deleted conversation body enters GC and is removed after grace', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convdead01', baseVersion: 0, messages: [{ role: 'user', content: 'bye', t: 1 }] });
  const bodyKey = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convdead01').body_key;
  assert.equal((await a.del('convdead01')).status, 200);
  const queued = db.sql.prepare('SELECT body_key FROM conv_body_gc WHERE body_key = ?').get(bodyKey);
  assert.ok(queued);
  db.sql.prepare('UPDATE conv_body_gc SET created_at = ?').run(Date.now() - 48 * 3600 * 1000);
  await a.save({ id: 'convnext01', baseVersion: 0, messages: [{ role: 'user', content: 'next', t: 2 }] });
  assert.equal(kv.vals.has(bodyKey), false);
  assert.equal(db.sql.prepare('SELECT deleted FROM conv_index WHERE conv_id = ?').get('convdead01').deleted, 1);
});

test('16 KV body written before D1 commit is already queued for GC', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const original = db.prepare.bind(db);
  db.prepare = (query) => {
    const stmt = original(query);
    if (String(query).includes('INSERT INTO conv_index') && String(query).includes('last_save_hash')) {
      return {
        bind() { return this; },
        async run() { throw new Error('d1 commit failed'); },
        async all() { throw new Error('d1 commit failed'); },
      };
    }
    return stmt;
  };
  const res = await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'orphan', t: 1 }] });
  assert.equal(res.status, 503);
  const gc = db.sql.prepare(`SELECT reason FROM conv_body_gc`).all();
  assert.ok(gc.length >= 1);
});

test('9 failed migration page does not mark migration done or rewind cursor', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`UPDATE conv_migration SET status = 'partial', cursor = 'keep-me', next_list_at = 0`).run();
  kv.hooks.list = async () => { throw new Error('list down'); };
  await a.list();
  const state = db.sql.prepare(`SELECT status, cursor FROM conv_migration WHERE user_name = 'alice'`).get();
  assert.notEqual(state.status, 'done');
  assert.equal(state.cursor, 'keep-me');
});

test('15 GC does not delete a body that is still the current index reference', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'live', t: 1 }] });
  const bodyKey = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convaaaa1').body_key;
  db.sql.prepare(`INSERT OR REPLACE INTO conv_body_gc (body_key, created_at, reason) VALUES (?, ?, 'pending-save')`).run(bodyKey, Date.now() - 48 * 3600 * 1000);
  await a.save({ id: 'convbbbb2', baseVersion: 0, messages: [{ role: 'user', content: 'other', t: 2 }] });
  assert.equal(kv.vals.has(bodyKey), true);
});

test('17 retention does not rewrite unchanged overflow flags at 50, 100 and 500 indexes', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  const counts = {};
  for (const n of [50, 100, 500]) {
    const user = 'u' + n;
    const c = client(kv, db, user, 't' + n);
    for (let i = 0; i < n; i++) {
      const id = 'conv' + String(i).padStart(5, '0');
      const res = await c.save({ id, baseVersion: 0, messages: [{ role: 'user', content: 'm', t: i + 1 }] });
      assert.equal(res.status, 200);
    }
    const before = db.sql.prepare(`SELECT total_changes() AS n`).get().n;
    const extra = 'convx' + String(n).padStart(4, '0');
    assert.equal((await c.save({ id: extra, baseVersion: 0, messages: [{ role: 'user', content: 'extra', t: n + 2 }] })).status, 200);
    const after = db.sql.prepare(`SELECT total_changes() AS n`).get().n;
    counts[n] = after - before;
  }
  console.log('retention changes', JSON.stringify(counts));
  assert.ok(counts[50] < 50, JSON.stringify(counts));
  assert.ok(counts[100] < 100, JSON.stringify(counts));
  assert.ok(counts[500] < 500, JSON.stringify(counts));
});

test('18 concurrent saves from many isolates keep distinct conversations', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-alice' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_tok', JSON.stringify({u:'alice',g:'gen-alice',sg:''}));
  const sizes = [1, 2, 10, 42, 100];
  for (const n of sizes) {
    const workers = [];
    for (let i = 0; i < n; i++) {
      const mod = await import(workerUrl + '#' + n + '-' + i);
      workers.push(mod.default);
    }
    const ids = [];
    const jobs = workers.map((w, i) => {
      const id = 'c' + String(n).padStart(3, '0') + String(i).padStart(4, '0');
      ids.push(id);
      return w.fetch(new Request(origin + '/api/conv', {
        method: 'POST',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        body: JSON.stringify({ id, baseVersion: 0, messages: [{ role: 'user', content: 'x', t: 1 }] }),
      }), { FEEDBACK_KV: kv, DB: db });
    });
    const results = await Promise.all(jobs);
    assert.equal(results.every(r => r.status === 200), true, 'n=' + n);
    const stored = db.sql.prepare(`SELECT conv_id FROM conv_index WHERE user_name = 'alice' AND deleted = 0`).all().map(r => r.conv_id);
    for (const id of ids) assert.ok(stored.includes(id), 'missing ' + id);
  }
});

test('19 exhausted daily migration scan budget skips KV list and resets next day', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'bob');
  await a.list();
  const day = new Date().toISOString().slice(0, 10);
  db.sql.prepare(`INSERT INTO conv_kv_budget (day, scope, used) VALUES (?, 'conv', 600)
    ON CONFLICT(day, scope) DO UPDATE SET used = 600`).run(day);
  db.sql.prepare(`UPDATE conv_migration SET status = 'partial', next_list_at = 0`).run();
  assert.equal(await reserveConversationScan(db,Date.now()),false);
  const before = kv.calls.list;
  await a.list();
  assert.equal(kv.calls.list, before);
  db.sql.prepare(`UPDATE conv_kv_budget SET day = '1999-01-01' WHERE scope = 'conv'`).run();
  db.sql.prepare(`UPDATE conv_migration SET next_list_at = 0, status = 'partial'`).run();
  assert.equal(await reserveConversationScan(db,Date.now()),true);
  await a.list();
  assert.equal(kv.calls.list,before,'opening a history list never consumes the renewed scan budget');
});

test('20 user and admin reads agree when body is missing or present', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convaaaa1', baseVersion: 0, messages: [{ role: 'user', content: 'same', t: 1 }] });
  const login = await a.call('POST', '/api/admin/login', { key: 'fixture' }, { origin });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const adminGet = () => a.call('GET', '/api/admin/conv?user=alice&id=convaaaa1', null, { cookie });
  const userOk = await a.get('convaaaa1');
  const adminOk = await adminGet();
  assert.equal(userOk.status, 200);
  assert.equal(adminOk.status, 200);
  assert.deepEqual((await userOk.json()).messages, (await adminOk.json()).messages);
  const bodyKey = db.sql.prepare('SELECT body_key FROM conv_index WHERE conv_id = ?').get('convaaaa1').body_key;
  kv.vals.delete(bodyKey);
  assert.equal((await a.get('convaaaa1')).status, 503);
  assert.equal((await adminGet()).status, 503);
});

test('delete between save commit and GC cleanup keeps the body queued and does not report save success', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.save({ id: 'convrace01', baseVersion: 0, messages: [{ role: 'user', content: 'v1', t: 1 }] });
  const original = db.prepare.bind(db);
  let armed = true;
  db.prepare = (query) => {
    const stmt = original(query);
    if (armed && String(query).includes('DELETE FROM conv_body_gc') && String(query).includes('EXISTS')) {
      return {
        bind() { return this; },
        async run() {
          armed = false;
          const del = await a.del('convrace01');
          assert.equal(del.status, 200);
          return stmt.bind().run();
        },
        async all() { return stmt.all(); },
      };
    }
    return stmt;
  };
  const res = await a.save({ id: 'convrace01', baseVersion: 1, messages: [{ role: 'user', content: 'v2', t: 2 }] });
  assert.notEqual(res.status, 200);
  const row = db.sql.prepare(`SELECT deleted, body_key FROM conv_index WHERE conv_id = 'convrace01'`).get();
  assert.equal(row.deleted, 1);
  const queued = db.sql.prepare(`SELECT body_key FROM conv_body_gc WHERE body_key = ?`).get(row.body_key);
  assert.ok(queued, 'deleted body missing from GC queue');
});

test('replacing a legacy conv body queues that legacy key for GC', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  db.sql.prepare(`INSERT INTO conv_index (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key)
    VALUES ('alice', 'gen-alice', 'convleg001', 'old', 1, 1, 0, 0, 0, 'conv_alice_convleg001')`).run();
  kv.vals.set('conv_alice_convleg001', JSON.stringify([{ role: 'user', content: 'legacy', t: 1 }]));
  const res = await a.save({ id: 'convleg001', baseVersion: 1, messages: [{ role: 'user', content: 'new', t: 2 }] });
  assert.equal(res.status, 200);
  const queued = db.sql.prepare(`SELECT reason FROM conv_body_gc WHERE body_key = 'conv_alice_convleg001'`).get();
  assert.ok(queued, 'legacy body was not queued');
});

test('old session cannot use chat after same-name re-registration', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('user_alice', JSON.stringify({ g: 'gen-new', sg: 'epoch-new' }));
  fixtureAccount(db,kv,'alice');
  kv.vals.set('sess4_old', JSON.stringify({u:'alice',g:'gen-old',sg:'epoch-old'}));
  const res = await worker.fetch(new Request(origin + '/api/chat', {
    method: 'POST',
    headers: { authorization: 'Bearer old', 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  }), { FEEDBACK_KV: kv, DB: db });
  assert.equal(res.status, 401);
});

test('missing frozen deletion evidence blocks recovery until the marker reconciles', async () => {
  const f=frozenAccount([{id:'convold001',content:'deleted-old',deleted:true}]);
  delete f.values.convdel_alice_convold001;
  assert.throws(f.run,/Snapshot/);
  assert.equal((await f.call('/api/convs')).status,503);
  const got=await f.call('/api/conv?id=convold001');
  assert.equal(got.status,503);
  assert.equal(JSON.stringify(await got.json()).includes('deleted-old'),false);
  assert.equal(f.db.sql.prepare('SELECT count(*) n FROM conv_index').get().n,0);
  f.values.convdel_alice_convold001='1';
  f.run();
  f.live.delete('convdel_alice_convold001');
  assert.deepEqual((await (await f.call('/api/convs')).json()).convs,[]);
  assert.equal((await f.call('/api/conv?id=convold001')).status,409);
});

test('deleted account session cannot use chat or chat-load', async () => {
  const kv = makeKV(), db = makeD1();
  kv.vals.set('sess4_old',JSON.stringify({u:'alice',g:'gen-old',sg:''}));
  const env = { FEEDBACK_KV: kv, DB: db };
  for (const [path, method] of [['/api/chat', 'POST'], ['/api/chat-load', 'POST'], ['/api/convs', 'GET']]) {
    const res = await worker.fetch(new Request(origin + path, {
      method,
      headers: { authorization: 'Bearer old', 'content-type': 'application/json' },
      body: method === 'POST' ? JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) : undefined,
    }), env);
    assert.equal(res.status, 401, path);
  }
});

test('migration does not reattach a legacy body that GC is purging', async () => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  await a.list();
  const key = 'conv_alice_convold001';
  kv.vals.set(key, JSON.stringify([{ role: 'user', content: 'old', t: 1 }]));
  kv.vals.set('convs_alice', JSON.stringify([{ id: 'convold001', title: 'old', t: 1 }]));
  db.sql.prepare(`INSERT INTO conv_body_gc (body_key, created_at, reason) VALUES (?, ?, 'purging')`).run(key, Date.now() - 48 * 3600 * 1000);
  db.sql.prepare(`UPDATE conv_migration SET status = 'pending', next_list_at = 0`).run();
  await a.list();
  const row = db.sql.prepare(`SELECT conv_id FROM conv_index WHERE body_key = ? AND deleted = 0`).get(key);
  assert.equal(row, undefined);
});

test('saves advance GC past a failing key and retry it after a minute', async t => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  t.after(() => db.sql.close());
  await a.list();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const first = 'convb_alice_g0_abcde_a', next = 'convb_alice_g0_abcde_b';
  const enqueue = db.sql.prepare("INSERT INTO conv_body_gc VALUES(?,?,'orphan')");
  enqueue.run(first, 1);
  enqueue.run(next, 2);
  const attempts = [];
  let failing = true;
  kv.delete = async key => {
    attempts.push(key);
    if (key === first && failing) throw Error('simulated KV delete failure');
    kv.vals.delete(key);
  };
  const state = key => db.sql.prepare('SELECT reason FROM conv_body_gc WHERE body_key=?').get(key).reason;
  const save = async id => assert.equal((await a.save({id,baseVersion:0,messages:[{role:'user',content:'test'}]})).status,200);
  await save('entry1');
  assert.equal(state(first),'purging');
  await save('entry2');
  assert.equal(state(next),'purged');
  failing = false;
  now += 59999;
  await save('entry3');
  assert.deepEqual(attempts,[first,next]);
  now += 1;
  await save('entry4');
  assert.deepEqual(attempts,[first,next,first]);
  assert.equal(state(first),'purged');
});

test('two concurrent saves do not delete the same queued body twice', async t => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  t.after(() => db.sql.close());
  await a.list();
  const key = 'convb_alice_g0_abcde_old';
  db.sql.prepare("INSERT INTO conv_body_gc VALUES(?,0,'orphan')").run(key);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let deletes = 0;
  kv.delete = async k => {
    assert.equal(k,key);
    if (++deletes === 1) {
      entered.resolve();
      await release.promise;
    }
  };
  const save = id => a.save({id,baseVersion:0,messages:[{role:'user',content:'fixture'}]});
  const first = save('entry1');
  try {
    await entered.promise;
    assert.equal((await save('entry2')).status,200);
  } finally {
    release.resolve();
    assert.equal((await first).status,200);
  }
  assert.equal(deletes,1);
  assert.equal(db.sql.prepare('SELECT reason FROM conv_body_gc WHERE body_key=?').get(key).reason,'purged');
});

test('a late GC failure leaves the recovered claim purged', async t => {
  const kv = makeKV(), db = makeD1(), a = client(kv, db, 'alice');
  t.after(() => db.sql.close());
  await a.list();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const key = 'convb_alice_g0_abcde_old';
  db.sql.prepare("INSERT INTO conv_body_gc VALUES(?,0,'orphan')").run(key);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let attempts = 0;
  kv.delete = async () => {
    if (++attempts === 1) {
      entered.resolve();
      await release.promise;
      throw Error('late KV failure');
    }
  };
  const save = id => a.save({id,baseVersion:0,messages:[{role:'user',content:'fixture'}]});
  const first = save('entry1');
  const row = () => db.sql.prepare('SELECT created_at,reason FROM conv_body_gc WHERE body_key=?').get(key);
  let recovered;
  try {
    await entered.promise;
    now += 60000;
    assert.equal((await save('entry2')).status,200);
    recovered = row();
    assert.equal(recovered.reason,'purged');
  } finally {
    release.resolve();
    assert.equal((await first).status,200);
  }
  assert.equal(attempts,2);
  assert.deepEqual(row(),recovered);
});
