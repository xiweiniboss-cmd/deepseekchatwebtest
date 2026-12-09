import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const workerText = await fs.readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'))).default;
const origin = 'https://cola.example';
function makeKV() {
  const vals = new Map(), meta = new Map(), hooks = {};
  return { vals, meta, hooks,
    async list({prefix}) { return {keys:[...vals.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({name,metadata:meta.get(name)})), list_complete:true}; },
    async put(k, v, opts) { if (hooks.beforePut) await hooks.beforePut(k); vals.set(k, v); meta.set(k, opts?.metadata); },
    async delete(k) { vals.delete(k); meta.delete(k); },
    async get(k) {
      if (Array.isArray(k)) return new Map(k.map(n => [n, vals.get(n) ?? null]));
      if (hooks.beforeGet) await hooks.beforeGet(k);
      return vals.get(k) ?? null;
    } };
}
function api(kv) {
  kv.vals.set('sess_tok', 'alice');
  const env = {FEEDBACK_KV: kv};
  const call = (method, path, body) => worker.fetch(new Request(origin + path, {method, headers:{authorization:'Bearer tok','content-type':'application/json'}, body:body && JSON.stringify(body)}), env);
  return {
    save: (id, text, extra) => call('POST', '/api/conv', {id, messages:[{role:'user', content:text, t:1}], ...extra}),
    del: id => call('DELETE', '/api/conv?id=' + id),
    list: async () => (await (await call('GET', '/api/convs')).json()).convs,
  };
}
const ids = convs => convs.map(c => c.id).sort();

test('two conversations saved concurrently both stay listed even when the summary list is overwritten', async () => {
  const kv = makeKV(), a = api(kv);
  // 让两个保存请求同时读到同一份旧汇总列表，再各自写回：这正是原来会互相覆盖的时序
  let waiting = [];
  kv.hooks.beforeGet = key => key === 'convs_alice' ? new Promise(resolve => {
    waiting.push(resolve);
    if (waiting.length === 2) { const r = waiting; waiting = []; setImmediate(() => r.forEach(f => f())); }
  }) : undefined;
  const [r1, r2] = await Promise.all([a.save('convaaaa1', 'first'), a.save('convbbbb2', 'second')]);
  assert.deepEqual([r1.status, r2.status], [200, 200]);
  kv.hooks.beforeGet = null;
  assert.equal(JSON.parse(kv.vals.get('convs_alice')).length, 1, 'fixture must actually lose one summary entry');
  assert.deepEqual(ids(await a.list()), ['convaaaa1', 'convbbbb2']);
});

test('a save arriving after delete is refused and does not resurrect the conversation', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'keep'); await a.save('convdead01', 'doomed');
  assert.equal((await a.del('convdead01')).status, 200);
  const late = await a.save('convdead01', 'late retry');
  assert.equal(late.status, 409);
  assert.equal((await late.json()).deleted, true);
  assert.equal(kv.vals.has('conv_alice_convdead01'), false);
  assert.deepEqual(ids(await a.list()), ['convaaaa1']);
});

test('a delete landing between a save\'s checks and its write is honoured', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convdead01', 'v1');
  let fired = false;
  kv.hooks.beforePut = async key => { if (key === 'conv_alice_convdead01' && !fired) { fired = true; kv.hooks.beforePut = null; await a.del('convdead01'); } };
  const res = await a.save('convdead01', 'v2 racing the delete');
  assert.equal(res.status, 409);
  assert.equal(kv.vals.has('conv_alice_convdead01'), false);
  assert.deepEqual(await a.list(), []);
});

test('a deleted conversation re-added to the summary by a stale writer, or only visible in metadata, stays hidden', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'keep'); await a.save('convdead01', 'doomed');
  const stale = kv.vals.get('convs_alice');
  await a.del('convdead01');
  kv.vals.set('convs_alice', stale);
  kv.vals.set('conv_alice_convdead01', '[]'); kv.meta.set('conv_alice_convdead01', {cv:1, title:'x', t: Date.now() + 5});
  assert.deepEqual(ids(await a.list()), ['convaaaa1']);
});

test('delete keeps the other conversations and a legacy conversation without metadata still lists', async () => {
  const kv = makeKV(), a = api(kv);
  kv.vals.set('conv_alice_oldconv1', '[]');
  kv.vals.set('convs_alice', JSON.stringify([{id:'oldconv1', title:'旧', t:5}]));
  await a.save('convaaaa1', 'new');
  await a.save('convbbbb2', 'new2');
  await a.del('convbbbb2');
  assert.deepEqual(ids(await a.list()), ['convaaaa1', 'oldconv1']);
});

test('pruning past 50 conversations keeps the newest 50 and never deletes one the summary lost', async () => {
  const kv = makeKV(), a = api(kv);
  const realNow = Date.now; let clock = 1_000_000; Date.now = () => ++clock;
  try {
    for (let i = 0; i < 49; i++) await a.save('conv' + String(i).padStart(5, '0'), 'm' + i);
    // 汇总列表丢了一个较新的条目（模拟并发覆盖），它的 metadata 仍在
    const summary = JSON.parse(kv.vals.get('convs_alice')).filter(c => c.id !== 'conv00048');
    kv.vals.set('convs_alice', JSON.stringify(summary));
    await a.save('conv00049', 'm49'); await a.save('conv00050', 'm50');
  } finally { Date.now = realNow; }
  const listed = await a.list();
  assert.equal(listed.length, 50);
  assert.ok(listed.some(c => c.id === 'conv00048'));
  assert.equal(kv.vals.has('conv_alice_conv00000'), false);
  assert.equal(kv.vals.has('conv_alice_conv00048'), true);
});
