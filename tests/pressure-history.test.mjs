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
