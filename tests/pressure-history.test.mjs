import { inventory, seedAccount } from './d1-shim.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../_worker.js';

// Exercise the Worker routes and their actual SQL against an isolated, empty database.
function fixture(t, start = '2026-12-08T15:59:00Z') {
  const sql = new DatabaseSync(':memory:');
  inventory(sql);
  seedAccount(sql,'demo',{g:'gen-demo'});
  t.after(() => sql.close());
  let now = Date.parse(start);
  t.mock.method(Date, 'now', () => now);
  function statement(query, args = []) {
    return {
      bind: (...values) => statement(query, values),
      run: () => sql.prepare(query).columns().length ? {results:sql.prepare(query).all(...args)} : {meta:sql.prepare(query).run(...args)},
      all: () => ({ results: sql.prepare(query).all(...args) }),
    };
  }
  const env = {
    DB: {
      prepare: statement,
      batch(statements) {
        sql.exec('BEGIN');
        try {
          const results = statements.map(s => s.all());
          sql.exec('COMMIT');
          return results;
        } catch (error) {
          sql.exec('ROLLBACK');
          throw error;
        }
      },
    },
    FEEDBACK_KV: {
      get: async key => key === 'sess4_example' ? JSON.stringify({u:'demo',g:'gen-demo',sg:''}) : key === 'user_demo' ? JSON.stringify({ g: 'gen-demo', ph:'fixture' }) : null,
      list: async () => ({ keys: [], list_complete: true }),
    },
  };
  const pending = [];
  const ctx = { waitUntil: p => pending.push(p) };
  const request = (history, loggedIn = true) => worker.fetch(new Request(
    'https://example.test/api/chat-load' + (history ? '/history' : ''), {
      method: history ? 'GET' : 'POST',
      headers: loggedIn ? { Authorization: 'Bearer example' } : {},
    }), env, ctx);
  return { sql, env, pending, request, advance: ms => { now += ms; } };
}

test('history requires login and returns thirty ordered Beijing dates without backfilling', async t => {
  const f = fixture(t);
  assert.equal((await f.request(true, false)).status, 401);
  assert.equal((await f.request(false, false)).status, 401);
  const { days } = await (await f.request(true)).json();
  assert.equal(days.length, 30);
  assert.equal(days[0].day, '2026-11-09');
  assert.equal(days.at(-1).day, '2026-12-08');
  assert.ok(days.every(d => d.samples === 0 && d.average === null && d.level === 'no-data'));
  assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM chat_pressure_daily').get().n, 0);
});

test('concurrent polls count once per minute, including at Beijing midnight, and expire old days', async t => {
  const f = fixture(t);
  await f.request(true);
  for (const day of ['2026-11-08', '2026-11-09']) {
    f.sql.prepare('INSERT INTO chat_pressure_daily VALUES (?, 1, 5, 1, 0, 0, 0)').run(day);
  }
  async function poll() {
    const responses = await Promise.all(Array.from({ length: 8 }, () => f.request(false)));
    assert.ok(responses.every(r => r.status === 200));
    await Promise.all(f.pending.splice(0));
  }
  await poll();
  f.advance(60000);
  const task = f.sql.prepare("INSERT INTO chat_load VALUES ('task', ?, 'demo', ?)");
  for (let i = 0; i < 10; i++) task.run(i, Date.now() + 600000);
  await poll();
  f.advance(60000);
  for (let i = 10; i < 16; i++) task.run(i, Date.now() + 600000);
  await poll();
  const { days } = await (await f.request(true)).json();
  assert.deepEqual(days.slice(-2), [
    { day:'2026-12-08', samples:1, average:0, level:'low' },
    { day:'2026-12-09', samples:2, average:65, level:'medium' },
  ]);
  const rows = f.sql.prepare('SELECT day, low_n, mid_n, high_n FROM chat_pressure_daily ORDER BY day').all();
  assert.deepEqual(rows.map(r => r.day), ['2026-11-09','2026-12-08','2026-12-09']);
  assert.deepEqual([rows[2].low_n, rows[2].mid_n, rows[2].high_n], [0, 1, 1]);
});

test('history write failures leave live responses intact and failed live reads schedule no sample', async t => {
  const f = fixture(t);
  await f.request(true);
  f.sql.exec("CREATE TRIGGER reject_sample BEFORE INSERT ON chat_pressure_daily BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  const live = await f.request(false);
  assert.equal(live.status, 200);
  assert.equal((await live.json()).activeTasks, 0);
  await Promise.all(f.pending.splice(0));
  assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM chat_pressure_daily').get().n, 0);
  f.sql.exec('DROP TABLE account_inventory');
  f.sql.exec('UPDATE registration_count_cache SET valid_until = 0');
  assert.equal((await f.request(false)).status, 503);
  assert.equal(f.pending.length, 0);
});

test('chat-load returns the server statistics timestamp in milliseconds', async t => {
  const f = fixture(t, '2026-12-09T08:59:42.789Z');
  const response = await f.request(false);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).updatedAt, Date.parse('2026-12-09T08:59:42.789Z'));
  await Promise.all(f.pending);
});

test('scheduled samples use only signed workflow identity, live D1 measurements and the existing minute deduplication', async t => {
  const f = fixture(t, '2026-12-19T15:59:00Z');
  const url = 'https://deepseekchatkele.pages.dev/api/chat-load/sample';
  const issuer = 'https://token.actions.githubusercontent.com';
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const pair = await crypto.subtle.generateKey({ ...alg, modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]) }, false, ['verify', 'sign']);
  const jwk = { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid: 'fixture', use: 'sig' };
  t.mock.method(globalThis, 'fetch', async (u, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(u, issuer + '/.well-known/jwks');
    return Response.json({ keys: [jwk] });
  });
  async function token(overrides = {}) {
    const timestamp = Math.floor(Date.now() / 1000);
    const encode = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + encode({
      iss: issuer, aud: url, iat: timestamp, exp: timestamp + 300, nbf: timestamp,
      repository_id: '1408316394', ref: 'refs/heads/main', event_name: 'schedule',
      workflow_ref: 'xiweiniboss-cmd/deepseekchatwebtest/.github/workflows/pressure-sample.yml@refs/heads/main',
      ...overrides,
    });
    const signature = await crypto.subtle.sign(alg, pair.privateKey, Buffer.from(data));
    return data + '.' + Buffer.from(signature).toString('base64url');
  }
  // No KV, user session, or waitUntil in this request.
  const sample = (bearer, method = 'POST') => worker.fetch(new Request(url, {
    method, headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
  }), { DB: f.env.DB });
  assert.equal((await sample(null, 'GET')).status, 405);
  assert.equal((await sample(null)).status, 401);
  for (const invalid of [{ aud: 'other' }, { iss: 'other' }, { exp: 0 }, { nbf: Date.now() },
    { workflow_ref: 'other' }, { repository_id: '0' }, { ref: 'refs/heads/other' }, { event_name: 'pull_request' }]) {
    assert.equal((await sample(await token(invalid))).status, 401);
  }
  const signed = await token();
  const badSig = signed.slice(0, signed.lastIndexOf('.') + 1) + Buffer.alloc(256).toString('base64url');
  assert.equal((await sample(badSig)).status, 401);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name='chat_pressure_daily'").get().n, 0);

  assert.equal((await sample(signed)).status, 204);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM chat_load').get().n, 0);
  assert.equal((await f.request(false)).status, 200);
  await Promise.all(f.pending.splice(0));
  const rows = () => f.sql.prepare('SELECT day, samples, score_sum FROM chat_pressure_daily ORDER BY day').all()
    .map(r => [r.day, r.samples, r.score_sum]);
  assert.deepEqual(rows(), [['2026-12-19', 1, 0]]);

  f.advance(300000);
  assert.equal((await sample(signed)).status, 401);
  const insert = f.sql.prepare("INSERT INTO chat_load VALUES ('task', ?, 'demo', ?)");
  for (let i = 0; i < 10; i++) insert.run(i, Date.now() + 60000);
  insert.run(10, Date.now()); // expired
  const current = await token();
  f.sql.exec("CREATE TRIGGER fail_sampling BEFORE INSERT ON chat_pressure_daily BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await sample(current)).status, 503);
  assert.equal(rows().length, 1);
  f.sql.exec('DROP TRIGGER fail_sampling');
  assert.equal((await sample(current)).status, 204);
  assert.equal((await sample(current)).status, 204);
  assert.deepEqual(rows(), [['2026-12-19', 1, 0], ['2026-12-20', 1, 50]]);
});
