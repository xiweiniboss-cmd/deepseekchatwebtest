import { inventory, seedAccount } from './d1-shim.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../_worker.js';
import { ensureAlarm, onAlarm } from '../workers/pressure-sampler/clock.mjs';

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
      query,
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

test('concurrent polls count once per ten-minute window, including at Beijing midnight, and expire old days', async t => {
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
  for (let i = 0; i < 10; i++) task.run(i, Date.now() + 1200000);
  await poll();
  f.advance(599999);
  for (let i = 10; i < 16; i++) task.run(i, Date.now() + 600000);
  await poll();
  assert.equal(history(f).at(-1).samples, 1);
  f.advance(1);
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

async function freshWorker() {
  return (await import('../_worker.js?instance=' + crypto.randomUUID())).default;
}

async function scheduler(t, f, keyDelay = 0) {
  const instance = await freshWorker();
  const url = 'https://deepseekchatkele.pages.dev/api/chat-load/sample';
  const issuer = 'https://token.actions.githubusercontent.com';
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  async function signingKey(kid) {
    const pair = await crypto.subtle.generateKey({ ...alg, modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]) }, false, ['verify', 'sign']);
    return { pair, jwk: { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid, use: 'sig' } };
  }
  let { pair, jwk } = await signingKey('fixture');
  let redirect = false;
  t.mock.method(globalThis, 'fetch', async (u, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(u, issuer + '/.well-known/jwks');
    f.advance(keyDelay);
    if (redirect) return Response.redirect('https://other.test/keys');
    return Response.json({ keys: [jwk] });
  });
  async function token(overrides = {}) {
    const timestamp = Math.floor(Date.now() / 1000);
    const encode = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const data = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + encode({
      iss: issuer, aud: url, iat: timestamp, exp: timestamp + 300, nbf: timestamp,
      run_id: '12345678901234567890', run_attempt: '1',
      repository_id: '1408316394', ref: 'refs/heads/main', event_name: 'workflow_dispatch',
      workflow_ref: 'xiweiniboss-cmd/deepseekchatwebtest/.github/workflows/pressure-sample.yml@refs/heads/main',
      ...overrides,
    });
    const signature = await crypto.subtle.sign(alg, pair.privateKey, Buffer.from(data));
    return data + '.' + Buffer.from(signature).toString('base64url');
  }
  // No KV, user session, or waitUntil in this request.
  const sample = (bearer, method = 'POST', target = instance, db = f.env.DB) => target.fetch(new Request(url, {
    method, headers: bearer ? { Authorization: 'Bearer ' + bearer, 'X-Run-Id': crypto.randomUUID() } : {},
  }), { DB: db });
  return {
    token, sample,
    rotate: async () => { ({ pair, jwk } = await signingKey('next')); },
    redirect: () => { redirect = true; },
  };
}

test('manual samples require a signed workflow dispatch and use live D1 measurements', async t => {
  const f = fixture(t, '2026-12-19T15:59:00Z');
  const { token, sample } = await scheduler(t, f);
  assert.equal((await sample(null, 'GET')).status, 405);
  assert.equal((await sample(null)).status, 401);
  for (const invalid of [{ aud: 'other' }, { iss: 'other' }, { exp: 0 }, { nbf: Date.now() },
    { workflow_ref: 'other' }, { repository_id: '0' }, { ref: 'refs/heads/other' }, { event_name: 'pull_request' },
    { event_name: 'push' }, { event_name: 'schedule' }]) {
    assert.equal((await sample(await token(invalid))).status, 401);
  }
  const signed = await token();
  const badSig = signed.slice(0, signed.lastIndexOf('.') + 1) + Buffer.alloc(256).toString('base64url');
  assert.equal((await sample(badSig)).status, 401);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'chat_pressure_%'").get().n, 0);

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
  const current = await token({ run_id: '2' });
  f.sql.exec("CREATE TRIGGER fail_sampling BEFORE INSERT ON chat_pressure_daily BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await sample(current)).status, 503);
  assert.equal(rows().length, 1);
  f.sql.exec('DROP TRIGGER fail_sampling');
  assert.equal((await sample(current)).status, 204);
  assert.equal((await sample(current)).status, 204);
  assert.deepEqual(rows(), [['2026-12-19', 1, 0], ['2026-12-20', 1, 50]]);
});

function history(f) {
  return f.sql.prepare('SELECT * FROM chat_pressure_daily ORDER BY day').all();
}

function clockStorage() {
  let next = null;
  return { getAlarm: async () => next, setAlarm: async value => { next = value; } };
}

test('clock initialization is idempotent and aligns with the next ten-minute boundary', async t => {
  const f = fixture(t, '2026-12-19T15:50:02Z');
  const storage = clockStorage();
  const next = Date.parse('2026-12-19T16:00:00Z');
  assert.equal(await ensureAlarm(storage), next);
  f.advance(600000);
  assert.equal(await ensureAlarm(storage), next);
  await onAlarm(storage, f.env.DB);
  assert.equal(await storage.getAlarm(), next + 600000);
});

test('clock runs without visitors and shares each ten-minute window with live polls', async t => {
  const f = fixture(t, '2026-12-19T15:50:02Z');
  const storage = clockStorage();
  const tick = () => onAlarm(storage, f.env.DB);
  await tick();
  assert.equal(f.sql.prepare('SELECT COUNT(*) n FROM chat_load').get().n, 0);
  const insert = f.sql.prepare("INSERT INTO chat_load VALUES ('task', ?, 'demo', ?)");
  for (let i = 0; i < 10; i++) insert.run(i, Date.now() + 1200000);
  insert.run(10, Date.now() + 600000); // expires exactly at the next measurement
  f.advance(597999);
  const live = await (await f.request(false)).json();
  assert.equal(live.activeTasks, 11);
  await Promise.all(f.pending.splice(0));
  await tick();
  assert.deepEqual(history(f).map(r => [r.samples, r.score_sum]), [[1, 0]]);
  f.advance(2001);
  assert.equal(history(f).length, 1);
  await Promise.all([tick(), tick()]);
  assert.deepEqual(history(f).map(r => [r.day, r.samples, r.score_sum]), [
    ['2026-12-19', 1, 0], ['2026-12-20', 1, 50],
  ]);
  f.advance(600000);
  await f.request(false);
  await Promise.all(f.pending.splice(0));
  await tick();
  assert.deepEqual(history(f).map(r => [r.samples, r.score_sum]), [[1, 0], [2, 50]]);
});

test('temporary D1 failure retries the same slot and permanent failure is reported', async t => {
  const f = fixture(t);
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { f.advance(ms); fn(); });
  const storage = clockStorage();
  const tick = () => onAlarm(storage, f.env.DB);
  const batch = f.env.DB.batch;
  let writes = 0;
  f.env.DB.batch = statements => {
    if (statements.some(s => s.query.includes('INSERT INTO chat_pressure_daily'))) {
      if (++writes !== 2) throw new Error('storage unavailable');
    }
    return batch(statements);
  };
  await tick();
  assert.equal(writes, 2);
  assert.equal(history(f)[0].samples, 1);
  f.advance(600000);
  await assert.rejects(tick(), /storage unavailable/);
  assert.equal(writes, 5);
  assert.equal(await storage.getAlarm(), Date.parse('2026-12-08T16:10:00Z'));
  assert.equal(history(f).length, 1);
});

test('a lost 204 across a minute and a freshly signed retry leave the first sample intact', async t => {
  const f = fixture(t, '2026-12-19T10:00:59Z');
  const { token, sample } = await scheduler(t, f);
  const signed = await token();
  assert.equal((await sample(signed)).status, 204);
  const first = history(f);
  assert.equal(first[0].samples, 1);
  f.advance(2000);
  assert.equal((await sample(signed)).status, 204);
  assert.equal((await sample(await token({ jti: 'new' }))).status, 204);
  assert.deepEqual(history(f), first);
});

test('four committed requests, first three responses lost, cross Beijing midnight once', async t => {
  const f = fixture(t, '2026-12-19T15:59:55Z');
  const { token, sample } = await scheduler(t, f);
  const signed = await token();
  let requests = 0;
  async function send() {
    const response = await sample(signed);
    assert.equal(response.status, 204);
    if (++requests < 4) throw new Error('lost response');
    return response;
  }
  for (const delay of [0, 10, 25, 45]) {
    f.advance(delay * 1000);
    if (requests < 3) await assert.rejects(send(), /lost response/);
    else assert.equal((await send()).status, 204);
  }
  assert.deepEqual(history(f).map(r => [r.day, r.samples]), [['2026-12-19', 1]]);
});

test('distinct runs and explicit reruns still count at most once per ten-minute window', async t => {
  const f = fixture(t);
  const { token, sample } = await scheduler(t, f);
  const sameMinute = await token({ run_id: '2' });
  for (const signed of [await token(), sameMinute, sameMinute]) {
    assert.equal((await sample(signed)).status, 204);
  }
  assert.equal(history(f)[0].samples, 1);
  f.advance(60000);
  assert.equal((await sample(sameMinute)).status, 204);
  assert.equal(history(f).length, 1);
  assert.equal((await sample(await token({ run_attempt: '2' }))).status, 204);
  f.advance(60000);
  assert.equal((await sample(await token({ run_id: '12345678901234567891' }))).status, 204);
  assert.deepEqual(history(f).map(r => r.samples), [1, 1]);
  f.advance(9 * 60000);
  assert.equal((await sample(await token({ run_id: '3' }))).status, 204);
  assert.deepEqual(history(f).map(r => r.samples), [1, 2]);
});

test('independent Workers race across minutes after both measured an unclaimed run', async t => {
  const f = fixture(t, '2026-12-19T10:00:00Z');
  const { token, sample } = await scheduler(t, f);
  const signed = await token();
  const measured = Promise.withResolvers();
  const release = Promise.withResolvers();
  const db = f.env.DB;
  // Hold the first write batch until another isolate has read the same initial state.
  const firstDb = { ...db, async batch(statements) {
    if (statements.some(s => s.query.includes('INSERT INTO chat_pressure_daily'))) {
      measured.resolve();
      await release.promise;
    }
    return db.batch(statements);
  }};
  const first = sample(signed, 'POST', await freshWorker(), firstDb);
  await Promise.race([measured.promise, first.then(() => assert.fail('missing write batch'))]);
  f.advance(60000);
  const second = sample(signed, 'POST', await freshWorker(), { ...db, async batch(statements) {
    if (statements.some(s => s.query.includes('INSERT INTO chat_pressure_daily'))) {
      release.resolve();
      await first;
    }
    return db.batch(statements);
  }});
  assert.equal((await second).status, 204);
  assert.equal((await first).status, 204);
  assert.equal(history(f)[0].samples, 1);
});

test('a user poll consuming the same minute also completes the scheduled run', async t => {
  const f = fixture(t);
  const { token, sample } = await scheduler(t, f);
  const signed = await token();
  const [poll, scheduled] = await Promise.all([f.request(false), sample(signed)]);
  assert.equal(poll.status, 200);
  assert.equal(scheduled.status, 204);
  await Promise.all(f.pending);
  assert.equal(history(f)[0].samples, 1);
  f.advance(60000);
  assert.equal((await sample(signed)).status, 204);
  assert.equal(history(f).length, 1);
});

test('missing or malformed signed run identity cannot be supplied by headers', async t => {
  const f = fixture(t);
  const { token, sample } = await scheduler(t, f);
  const before = f.sql.prepare('SELECT total_changes() n').get().n;
  for (const field of ['run_id', 'run_attempt']) {
    for (const value of [undefined, null, 1, ['1'], '0', '01', '-1', '1:2', '1 ', '1'.repeat(21)]) {
      assert.equal((await sample(await token({ [field]: value }))).status, 401);
    }
  }
  assert.equal(f.sql.prepare('SELECT total_changes() n').get().n, before);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'chat_pressure_%'").get().n, 0);
});

test('JWKS rotation after cache expiry works and redirects fail closed', async t => {
  const f = fixture(t);
  const { token, sample, rotate, redirect } = await scheduler(t, f);
  const old = await token();
  assert.equal((await sample(old)).status, 204);
  await rotate();
  f.advance(61000);
  assert.equal((await sample(old)).status, 401);
  assert.equal((await sample(await token({ run_id: '2' }))).status, 204);
  const rows = history(f);
  redirect();
  f.advance(61000);
  assert.equal((await sample(await token({ run_id: '3' }))).status, 503);
  assert.deepEqual(history(f), rows);
});

test('a failed run insert rolls history back, a lost batch acknowledgement does not', async t => {
  const f = fixture(t);
  const { token, sample } = await scheduler(t, f);
  assert.equal((await sample(await token())).status, 204);
  f.advance(60000);
  const signed = await token({ run_id: '2' });
  const before = history(f);
  const count = () => f.sql.prepare('SELECT COUNT(*) n FROM chat_pressure_runs').get().n;
  f.sql.exec(`CREATE TRIGGER reject_marker BEFORE INSERT ON chat_pressure_runs
    BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  assert.equal((await sample(signed)).status, 503);
  assert.deepEqual(history(f), before);
  assert.equal(count(), 1);
  f.sql.exec('DROP TRIGGER reject_marker');

  const commit = f.env.DB.batch;
  f.env.DB.batch = statements => {
    commit(statements);
    throw new Error('simulated failure after COMMIT');
  };
  assert.equal((await sample(signed)).status, 503);
  assert.equal(count(), 2);
  const saved = history(f);
  assert.deepEqual(saved.map(r => r.samples), [1, 1]);
  f.advance(60000);
  assert.equal((await sample(signed)).status, 204); // duplicate requires no write batch
  assert.deepEqual(history(f), saved);
  assert.equal(count(), 2);
});

test('cleanup uses the time index, limits backlogs and preserves valid retries', async t => {
  const f = fixture(t);
  const { sample, token } = await scheduler(t, f);
  const db = f.env.DB;
  const batch = db.batch;
  let cleanup;
  db.batch = statements => {
    cleanup = statements.find(s => s.query.includes('DELETE FROM chat_pressure_runs'))?.query;
    return batch(statements);
  };
  const signed = await token();
  assert.equal((await sample(signed)).status, 204);
  const plan = f.sql.prepare('EXPLAIN QUERY PLAN ' + cleanup).all(Date.now()).map(r => r.detail).join('\n');
  assert.match(plan, /SEARCH chat_pressure_runs USING COVERING INDEX chat_pressure_runs_time/);
  assert.doesNotMatch(plan, /SCAN chat_pressure_runs|TEMP B-TREE/);
  const insert = f.sql.prepare('INSERT INTO chat_pressure_runs VALUES (?, ?)');
  for (let i = 0; i < 20; i++) insert.run('old-' + i, Date.now() - 3600000 - i);
  const keys = () => f.sql.prepare('SELECT run_key FROM chat_pressure_runs ORDER BY run_key').all().map(r => r.run_key);
  f.advance(299000);
  assert.equal((await sample(await token({ run_id: '2' }))).status, 204);
  assert.deepEqual(keys().filter(k => k.startsWith('old-')), ['old-0', 'old-1', 'old-2', 'old-3']);
  const before = history(f);
  assert.equal((await sample(signed)).status, 204);
  assert.deepEqual(history(f), before);
  f.advance(3600000 - 299000);
  assert.equal((await sample(await token({ run_id: '3' }))).status, 204);
  assert.deepEqual(keys(), ['2:1', '3:1']);
});

test('a token expiring during JWKS retrieval never reaches D1', async t => {
  const f = fixture(t);
  const { sample, token } = await scheduler(t, f, 300000);
  assert.equal((await sample(await token())).status, 401);
  assert.equal(f.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'chat_pressure_%'").get().n, 0);
});
