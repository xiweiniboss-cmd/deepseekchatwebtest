import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setImmediate as later } from 'node:timers/promises';

const source = readFileSync(new URL('../client/history.js', import.meta.url), 'utf8');
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a) + a.length));

function fixture() {
  const requests = [];
  const state = {
    crypto: globalThis.crypto,
    messages: [],
    authToken: 'fixture',
    aborter: null,
    imageBusy: false,
    authHeaders() { return { Authorization: 'Bearer ' + state.authToken }; },
    setChatTsVisible() {},
    renderMessages() {},
    $() { return { classList: { contains() { return false; }, add() {}, remove() {} } }; },
    fbToast() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    AbortController,
    fetch(url, opts = {}) {
      return new Promise((resolve, reject) => {
        const request = {
          url, method: opts.method || 'GET',
          payload: opts.body ? JSON.parse(opts.body) : null,
          complete(body, status = 200) { resolve({ status, ok: status < 400, json: async () => body }); },
        };
        requests.push(request);
        if (opts.signal) opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
      });
    },
  };
  vm.createContext(state);
  vm.runInContext(section('var convListCache = []', 'async function delConv(id){'), state);
  return { state, requests };
}

test('opening a saved conversation records the server version for the next save', async () => {
  const { state: s, requests } = fixture();
  const opening = s.openConv('convaaaa1');
  await later();
  assert.equal(requests.length, 1);
  requests[0].complete({ ok: true, version: 4, messages: [{ role: 'user', content: 'old', t: 1 }] });
  await opening;
  assert.equal(s.activeConv.cloudVersion, 4);
  s.activeConv.messages.push({ role: 'user', content: 'edit', t: 2 });
  s.saveHistory(s.activeConv, true);
  await later();
  const save = requests.find(r => r.method === 'POST');
  assert.equal(save.payload.baseVersion, 4);
});

test('a stale save clears saveId so the next edit is a new save, and reopening refetches the server version', async () => {
  const { state: s, requests } = fixture();
  const conv = s.activeConv;
  conv.id = 'convaaaa1';
  conv.cloudVersion = 1;
  conv.messages.push({ role: 'user', content: 'local', t: 1 });
  s.saveHistory(conv, true);
  await later();
  const firstId = requests[0].payload.saveId;
  assert.ok(firstId);
  requests[0].complete({ ok: false, stale: true, version: 3, error: 'stale' }, 409);
  await later();
  assert.equal(conv.saveId, '');
  assert.equal(conv.conflict, true);
  assert.equal(conv.cloudVersion, 1);

  const reopening = s.openConv('convaaaa1');
  await later();
  const get = requests.find(r => r.method === 'GET' && String(r.url).includes('/api/conv?id='));
  assert.ok(get, 'conflicted active conversation is reloaded from the server');
  get.complete({ ok: true, version: 3, messages: [{ role: 'user', content: 'server', t: 2 }] });
  await reopening;
  assert.equal(s.activeConv.cloudVersion, 3);
  assert.equal(s.activeConv.messages[0].content, 'server');

  s.activeConv.messages.push({ role: 'user', content: 'after reopen', t: 3 });
  s.saveHistory(s.activeConv, true);
  await later();
  const saves = requests.filter(r => r.method === 'POST');
  assert.equal(saves.length, 2);
  assert.notEqual(saves[1].payload.saveId, firstId);
  assert.equal(saves[1].payload.baseVersion, 3);
});

test('a save queued behind an in-flight save of the same conversation sends the version that save returned', async () => {
  const { state: s, requests } = fixture();
  const conv = s.activeConv;
  conv.id = 'convaaaa1';
  conv.messages.push({ role: 'user', content: 'one', t: 1 });
  s.saveHistory(conv, true);
  await later();
  conv.messages.push({ role: 'user', content: 'two', t: 2 });
  s.saveHistory(conv, true);
  await later();
  assert.equal(requests.length, 1);
  requests[0].complete({ ok: true, id: 'convaaaa1', version: 1 });
  await later();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].payload.baseVersion, 1);
  assert.deepEqual(requests[1].payload.messages.map(m => m.content), ['one', 'two']);
});

test('a 503 body read does not replace the local conversation history', async () => {
  const { state: s, requests } = fixture();
  const local = s.makeConversation('convaaaa1', [{ role: 'user', content: 'local-history', t: 1 }]);
  s.convRecords.set('convaaaa1', local);
  const opening = s.openConv('convaaaa1');
  await later();
  const get = requests.find(r => r.method === 'GET');
  assert.ok(get);
  get.complete({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
  await opening;
  const kept = s.convRecords.get('convaaaa1');
  assert.equal(kept.messages[0].content, 'local-history');
});
