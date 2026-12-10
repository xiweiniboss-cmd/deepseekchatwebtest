import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fixtureAccount, makeD1 } from './d1-shim.mjs';

const workerText = await fs.readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'))).default;
const origin = 'https://cola.example';
function makeKV() {
  const vals = new Map(), meta = new Map(), hooks = {}, calls = {list:0, get:0, bulk:0};
  return { vals, meta, hooks, calls,
    async list({prefix}) { calls.list++; return {keys:[...vals.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({name,metadata:meta.get(name)})), list_complete:true}; },
    async put(k, v, opts) { if (hooks.beforePut) await hooks.beforePut(k); vals.set(k, v); meta.set(k, opts?.metadata); },
    async delete(k) { vals.delete(k); meta.delete(k); },
    async get(k) {
      if (Array.isArray(k)) { calls.bulk++; if (hooks.failMarkers && k.some(x => x.startsWith('convdel_'))) throw new Error('marker read down'); return new Map(k.map(n => [n, vals.get(n) ?? null])); }
      calls.get++;
      if (hooks.failMarkers && k.startsWith('convdel_')) throw new Error('marker read down');
      if (hooks.beforeGet) await hooks.beforeGet(k);
      return vals.get(k) ?? null;
    } };
}
// 每个测试用自己的用户名：列表接口的“定期找回”时间戳是按用户记在 isolate 里的
let seq = 0;
function api(kv) {
  const user = 'user' + (++seq);
  kv.vals.set('sess4_tok', JSON.stringify({u:user,g:'gen-'+user,sg:''}));
  kv.vals.set('user_' + user, JSON.stringify({ g: 'gen-' + user }));
  const env = {FEEDBACK_KV: kv, DB: makeD1()};
  fixtureAccount(env.DB,kv,user);
  const call = (method, path, body) => worker.fetch(new Request(origin + path, {method, headers:{authorization:'Bearer tok','content-type':'application/json'}, body:body && JSON.stringify(body)}), env);
  return { user, env,
    save: (id, text, extra) => call('POST', '/api/conv', {id, messages:[{role:'user', content:text, t:1}], ...extra}),
    del: id => call('DELETE', '/api/conv?id=' + id),
    list: async () => (await (await call('GET', '/api/convs')).json()).convs,
  };
}
const ids = convs => convs.map(c => c.id).sort();

test('two conversations saved concurrently both stay listed even when the summary list is overwritten', async () => {
  const kv = makeKV(), a = api(kv);
  let waiting = [];
  kv.hooks.beforeGet = key => key === 'convs_' + a.user ? new Promise(resolve => {
    waiting.push(resolve);
    if (waiting.length === 2) { const r = waiting; waiting = []; setImmediate(() => r.forEach(f => f())); }
  }) : undefined;
  const [r1, r2] = await Promise.all([a.save('convaaaa1', 'first'), a.save('convbbbb2', 'second')]);
  assert.deepEqual([r1.status, r2.status], [200, 200]);
  kv.hooks.beforeGet = null;
  // 索引改到 D1 后不再写 convs_ 汇总，所以不再要求汇总被覆盖成 1 条。
  assert.deepEqual(ids(await a.list()), ['convaaaa1', 'convbbbb2']);
});

test('list requests do not call kv.list each time: one recovery per hour per user, none on saves of existing conversations', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'one'); await a.save('convbbbb2', 'two');
  const afterSaves = kv.calls.list;
  assert.equal(afterSaves, 0, 'saves below 51 conversations never list keys');
  for (let i = 0; i < 20; i++) await a.list();
  assert.equal(kv.calls.list, 1, '20 list opens -> a single kv.list (the first one)');
  const realNow = Date.now; const t0 = realNow();
  Date.now = () => t0 + 61 * 60 * 1000;
  try { await a.list(); await a.list(); } finally { Date.now = realNow; }
  // 前缀扫描完成后不再周期性 kv.list。未完成时同一用户至少隔 1 小时才再扫 1 页。
  assert.equal(kv.calls.list, 1, 'completed migration does not list again after the hour');
  // 非恢复路径也没有批量读删除标记
  const bulkBefore = kv.calls.bulk; await a.list(); assert.equal(kv.calls.bulk, bulkBefore);
});

test('unreadable delete markers fail closed: metadata-only conversations are not recovered, summary entries stay', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'in summary');
  kv.vals.set('conv_' + a.user + '_convlost01', '[]');
  kv.meta.set('conv_' + a.user + '_convlost01', {cv:1, title:'lost', t: Date.now() + 1});
  kv.hooks.failMarkers = true;
  assert.deepEqual(ids(await a.list()), ['convaaaa1'], 'recovered-only entry hidden while markers cannot be read');
  // 恢复后（标记可读）它才出现
  kv.hooks.failMarkers = false;
  kv.vals.set('sess4_tok2', JSON.stringify({u:a.user,g:'gen-'+a.user,sg:''}));
  const r = await worker.fetch(new Request(origin + '/api/convs', {headers:{authorization:'Bearer tok2'}}), {FEEDBACK_KV: kv, DB: a.env.DB});
  assert.deepEqual(ids((await r.json()).convs), ['convaaaa1'], 'still inside the hourly window, so no new recovery yet');
  const realNow = Date.now; Date.now = () => realNow() + 61 * 60 * 1000;
  try {
    const r2 = await worker.fetch(new Request(origin + '/api/convs', {headers:{authorization:'Bearer tok2'}}), {FEEDBACK_KV: kv, DB: a.env.DB});
    assert.deepEqual(ids((await r2.json()).convs), ['convaaaa1', 'convlost01']);
  } finally { Date.now = realNow; }
});

test('a save whose delete-marker check cannot be read answers 503 instead of assuming "not deleted"', async () => {
  const kv = makeKV(), a = api(kv);
  kv.hooks.failMarkers = true;
  const res = await a.save('convaaaa1', 'x');
  assert.equal(res.status, 503);
  assert.equal(kv.vals.has('conv_' + a.user + '_convaaaa1'), false);
});

test('a save arriving after delete is refused and does not resurrect the conversation', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'keep'); await a.save('convdead01', 'doomed');
  assert.equal((await a.del('convdead01')).status, 200);
  const late = await a.save('convdead01', 'late retry');
  assert.equal(late.status, 409);
  assert.equal((await late.json()).deleted, true);
  assert.equal(kv.vals.has('conv_' + a.user + '_convdead01'), false);
  assert.deepEqual(ids(await a.list()), ['convaaaa1']);
});

test('a delete landing between a save\'s checks and its write is honoured', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convdead01', 'v1');
  let fired = false;
  kv.hooks.beforePut = async key => { if (key.startsWith('convb_' + a.user + '_') && key.includes('_convdead01_') && !fired) { fired = true; kv.hooks.beforePut = null; await a.del('convdead01'); } };
  const res = await a.save('convdead01', 'v2 racing the delete', { baseVersion: 1 });
  assert.equal(res.status, 409);
  assert.equal(kv.vals.has('conv_' + a.user + '_convdead01'), false);
  assert.deepEqual(await a.list(), []);
});

test('a deleted conversation re-added by a stale writer is dropped by the next save and by recovery', async () => {
  const kv = makeKV(), a = api(kv);
  await a.save('convaaaa1', 'keep'); await a.save('convdead01', 'doomed');
  await a.del('convdead01');
  // 陈旧汇总即使把已删对话写回去，列表也以 D1 墓碑为准。
  kv.vals.set('convs_' + a.user, JSON.stringify([{id:'convaaaa1', title:'keep', t:1},{id:'convdead01', title:'doomed', t:2}]));
  await a.save('convbbbb2', 'next save');
  kv.vals.set('conv_' + a.user + '_convdead01', '[]'); kv.meta.set('conv_' + a.user + '_convdead01', {cv:1, title:'x', t: Date.now() + 5});
  assert.deepEqual(ids(await a.list()), ['convaaaa1', 'convbbbb2'], 'deleted conversation stays hidden despite stale summary');
});

test('delete keeps the other conversations and a legacy conversation without metadata still lists', async () => {
  const kv = makeKV(), a = api(kv);
  kv.vals.set('conv_' + a.user + '_oldconv1', '[]');
  kv.vals.set('convs_' + a.user, JSON.stringify([{id:'oldconv1', title:'旧', t:5}]));
  await a.save('convaaaa1', 'new');
  await a.save('convbbbb2', 'new2');
  await a.del('convbbbb2');
  assert.deepEqual(ids(await a.list()), ['convaaaa1', 'oldconv1']);
});

test('pruning uses the union: a conversation missing from the summary is kept, the oldest are removed', async () => {
  const kv = makeKV(), a = api(kv);
  const realNow = Date.now; let clock = realNow(); Date.now = () => ++clock;
  try {
    for (let i = 0; i < 50; i++) await a.save('conv' + String(i).padStart(5, '0'), 'm' + i);
    assert.equal(kv.calls.list, 0, 'saving existing/new conversations up to 50 does not list keys');
    await a.save('conv00050', 'm50');
    await a.save('conv00051', 'm51');
    assert.equal(kv.calls.list, 0, 'saves do not scan KV');
  } finally { Date.now = realNow; }
  const listed = await a.list();
  assert.equal(listed.length, 50);
  assert.ok(listed.some(c => c.id === 'conv00048'));
  // 超出 50 条只从列表隐藏，不物理删除正文。
  const bodies = [...kv.vals.keys()].filter(k => k.startsWith('convb_' + a.user + '_'));
  assert.ok(bodies.length >= 52, 'overflow bodies stay in KV');
});

test('union count beyond 50 with a summary under 51 is pruned by the periodic recovery', async () => {
  const kv = makeKV(), a = api(kv);
  const realNow = Date.now; let clock = realNow(); Date.now = () => ++clock;
  try {
    for (let i = 0; i < 53; i++) { const id = 'conv' + String(i).padStart(5, '0'); kv.vals.set('conv_' + a.user + '_' + id, '[]'); kv.meta.set('conv_' + a.user + '_' + id, {cv:1, title:'t' + i, t: 100 + i}); }
    kv.vals.set('convs_' + a.user, JSON.stringify([{id:'conv00052', title:'t52', t:152}]));
    const listed = await a.list();
    assert.equal(listed.length, 50);
    assert.equal(kv.vals.has('conv_' + a.user + '_conv00000'), true, 'legacy body is not physically deleted');
    assert.equal(kv.vals.has('conv_' + a.user + '_conv00003'), true);
  } finally { Date.now = realNow; }
});

test('marker read failure never lets pruning delete metadata-only conversations (list recovery and save)', async () => {
  const kv = makeKV(), a = api(kv);
  const realNow = Date.now; let clock = realNow(); Date.now = () => ++clock;
  try {
    // 53 个只在 metadata 里的对话（汇总里没有），外加汇总里的 1 个
    for (let i = 0; i < 53; i++) { const id = 'conv' + String(i).padStart(5, '0'); kv.vals.set('conv_' + a.user + '_' + id, '[]'); kv.meta.set('conv_' + a.user + '_' + id, {cv:1, title:'t' + i, t: 100 + i}); }
    kv.vals.set('convs_' + a.user, JSON.stringify([{id:'convsum01', title:'s', t: 500}]));
    kv.vals.set('conv_' + a.user + '_convsum01', '[]');
    const convKeys = () => [...kv.vals.keys()].filter(k => k.startsWith('conv_' + a.user + '_') || k.startsWith('convb_' + a.user + '_')).length;
    assert.equal(convKeys(), 54);
    kv.hooks.failMarkers = true;
    const listed = await a.list();                       // 首次打开列表 -> 找回，标记读失败
    assert.ok(listed.every(c => c.id === 'convsum01'));
    assert.equal(convKeys(), 54, 'list recovery must not delete anything when markers are unreadable');
    // 保存路径：让汇总超过 50 个，触发并集清理
    const big = []; for (let i = 0; i < 51; i++) big.push({id:'conv' + String(i).padStart(5, '0'), title:'t', t: 100 + i});
    kv.vals.set('convs_' + a.user, JSON.stringify(big));
    kv.hooks.failMarkers = false;
    // 保存前后自己的删除标记检查用单个 get，要放行；只让批量（以及对其它对话的逐个）标记读失败
    kv.hooks.failMarkers = false;
    const origGet = kv.get.bind(kv);
    const own = 'convdel_' + a.user + '_convnew001';
    kv.get = async (k, t) => {
      const ks = Array.isArray(k) ? k : [k];
      if (ks.some(x => x.startsWith('convdel_') && x !== own)) throw new Error('down');
      return origGet(k, t);
    };
    const res = await a.save('convnew001', 'new');
    assert.equal(res.status, 200);
    assert.equal(convKeys(), 55, 'save-triggered prune must not delete anything when markers are unreadable');
  } finally { Date.now = realNow; }
});
