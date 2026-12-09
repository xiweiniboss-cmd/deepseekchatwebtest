import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../_worker.js';
import { siteAssets } from './site-assets.mjs';

function registrationFixture(t, initialCount = 99) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      run() {
        const stmt = sql.prepare(query);
        if (stmt.columns().length) return { results: stmt.all(...args) };
        return { meta: { changes: stmt.run(...args).changes }, results: [] };
      },
    };
  }
  const db = {
    prepare,
    batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(s => s.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const values = new Map();
  for (let i = 0; i < initialCount; i++) values.set('user_old' + i, '{}');
  const invisible = new Set();
  const kv = {
    get: async key => values.get(key) ?? null,
    put: async (key, value) => values.set(key, value),
    delete: async key => values.delete(key),
    async list({ prefix, cursor }) {
      const keys = [...values.keys()].filter(k => k.startsWith(prefix) && !invisible.has(k)).sort();
      const start = Number(cursor || 0);
      const page = keys.slice(start, start + 60);
      return { keys: page.map(name => ({ name })), list_complete: start + page.length >= keys.length, cursor: String(start + page.length) };
    },
  };
  const env = { DB: db, FEEDBACK_KV: kv, ASSETS: siteAssets, FEEDBACK_ADMIN_KEY: 'fixture' };
  const origin = 'https://example.test';
  function post(path, body, extra = {}) {
    return worker.fetch(new Request(origin + path, { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', origin, ...extra } }), env, {});
  }
  function auth(username, action = 'register') {
    return post('/api/auth', { action, username, password: '123' });
  }
  return { env, auth, post, invisible };
}

test('第 100 个账号可注册，第 101 个被拒绝，满员仍可查重和登录', async t => {
  const f = registrationFixture(t);
  const created = await (await f.auth('Alice')).json();
  assert.ok(created.ok && created.token);
  const denied = await f.auth('Betty');
  assert.equal(denied.status, 409);
  assert.match((await denied.json()).error, /注册人数已满（100 人）/);
  const duplicate = await f.auth('ALICE');
  assert.equal(duplicate.status, 400);
  assert.equal((await duplicate.json()).error, '用户名已存在，请直接登录');
  // Login does not depend on the capacity database.
  f.env.DB = undefined;
  assert.ok((await (await f.auth('alice', 'login')).json()).token);
});

test('同抢最后一个名额时，即使 KV 列表尚未显示新账号也只放行一个', async t => {
  const f = registrationFixture(t);
  const names = ['alice', 'betty', 'carol'];
  for (const name of names) f.invisible.add('user_' + name);
  const results = await Promise.all(names.map(name => f.auth(name)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409]);
});

test('管理员删除新账号后可以补位，名额检查故障时不写新账号', async t => {
  const f = registrationFixture(t);
  assert.equal((await f.auth('Alice')).status, 200);
  const login = await f.post('/api/admin/login', { key: 'fixture' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const deleted = await f.post('/api/admin/delete-user', { user: 'alice' }, { cookie });
  assert.equal((await deleted.json()).deleted, 1);
  assert.equal((await f.auth('Betty')).status, 200);
  f.env.DB = undefined;
  assert.equal((await f.auth('Carol')).status, 503);
  assert.equal(await f.env.FEEDBACK_KV.get('user_carol'), null);
});

test('账号写入结果不确定时保留名额，预留到期后可再次注册', async t => {
  const f = registrationFixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const kv = f.env.FEEDBACK_KV;
  const put = kv.put;
  kv.put = async () => { throw Error('unconfirmed KV write'); };
  assert.equal((await f.auth('Alice')).status, 503);
  kv.put = put;
  assert.equal((await f.auth('Betty')).status, 409);
  now += 10 * 60000;
  assert.equal((await f.auth('Betty')).status, 200);
});
