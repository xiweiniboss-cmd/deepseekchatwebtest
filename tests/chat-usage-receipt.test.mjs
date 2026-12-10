import { siteAssets } from './site-assets.mjs';
import { makeD1, seedAccount } from './d1-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
const origin = 'https://deepseekchatkele.pages.dev';

function session() {
  const data = new Map([
    ['sess4_testtoken', JSON.stringify({u:'demo',g:'test-generation',sg:''})],
    ['user_demo', JSON.stringify({ g:'test-generation',ph:'fixture' })],
    ['pricing2', JSON.stringify({ pro_hit:0.5, pro_miss:4, pro_out:10, peak_mult:2, search:7 })],
  ]);
  const env = {
    ASSETS: siteAssets,
    DEEPSEEK_API_KEY: 'fixture',
    FEEDBACK_KV: {
      get: async key => data.get(key) ?? null,
      put: async (key, value) => data.set(key, value),
      delete: async key => data.delete(key),
    },
    DB: makeD1(),
  };
  seedAccount(env.DB.sql,'demo',{g:'test-generation'},{verified:true});
  const pending = [];
  const ctx = { waitUntil: promise => pending.push(promise) };
  function request(path, method, body) {
    return worker.fetch(new Request(origin + path, {
      method,
      headers: { 'Content-Type':'application/json', Authorization:'Bearer testtoken' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx);
  }
  return { request, data, pending,sql:env.DB.sql };
}

test('回复账单按模型、缓存、高峰倍率和搜索费计价，与实际记账一致', async (t) => {
  const { request, data, pending,sql } = session();
  t.mock.method(Date, 'now', () => Date.parse('2026-12-08T02:00:00Z'));
  const answer = 'data: {"choices":[{"delta":{"content":"示例回复"}}]}\n\n';
  const usage = 'data: {"usage":{"prompt_tokens":1000,"prompt_tokens_details":{"cached_tokens":400},"completion_tokens":50,"total_tokens":1050}}\n\n';
  let outbound;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.deepseek.com/v1/tools/search') return Response.json({ results:[] });
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    outbound = JSON.parse(options.body);
    return new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of [answer, usage.slice(0, 44), usage.slice(44), 'data: [DONE]\n\n']) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    }));
  });
  const response = await request('/api/chat','POST', {
    model:'deepseek-v4-pro', websearch:true, messages:[{ role:'user', content:'weather' }],
  });
  assert.equal(response.status, 200);
  const stream = await response.text();
  assert.ok(stream.startsWith(answer + usage + 'data: [DONE]'));
  assert.match(outbound.messages.at(-1).content, /联网搜索结果/);
  const receipts = stream.split('\n').filter(line => line.startsWith('data: {"cola_receipt"'));
  assert.equal(receipts.length, 1);
  const receipt = JSON.parse(receipts[0].slice(6)).cola_receipt;
  assert.deepEqual(receipt, { inputTokens:1000, costMicros:13200, totalTokens:1050 });
  await Promise.all(pending);
  const ledger = sql.prepare('SELECT * FROM account_charge').get();
  assert.equal(ledger.micros,receipt.costMicros);
  assert.equal(ledger.searched,1);
  assert.deepEqual([ledger.model,ledger.peak,ledger.hit,ledger.miss,ledger.output_tokens],['deepseek-v4-pro',1,400,600,50]);
  assert.equal([...data.keys()].some(key => key.startsWith('pend_')), false);

  const saved = await request('/api/conv','POST', { messages:[
    { role:'user', content:'weather', receipt },
    { role:'assistant', content:'older message' },
    { role:'assistant', content:'answer', receipt:{ ...receipt, extra:'discard' } },
    { role:'assistant', content:'bad receipt', receipt:{ inputTokens:1, costMicros:-1 } },
    { role:'assistant', content:'legacy receipt', receipt:{ inputTokens:900, costMicros:1234 } },
    { role:'assistant', content:'invalid total', receipt:{ ...receipt, totalTokens:999 } },
  ] });
  assert.equal(saved.status, 200);
  const { id } = await saved.json();
  const { messages } = await (await request('/api/conv?id=' + id, 'GET')).json();
  assert.equal(messages[0].receipt, undefined);
  assert.equal(messages[1].receipt, undefined);
  assert.deepEqual(messages[2].receipt, receipt);
  assert.equal(messages[3].receipt, undefined);
  assert.deepEqual(messages[4].receipt, { inputTokens:900, costMicros:1234 });
  assert.deepEqual(messages[5].receipt, { inputTokens:1000, costMicros:13200 });
});

test('上游缺少用量时不发送精确账单，继续保留预记账', async (t) => {
  const { request, data, pending,sql } = session();
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'data: {"choices":[{"delta":{"content":"示例回复"}}]}\n\ndata: [DONE]\n\n',
  ));
  const response = await request('/api/chat','POST', { messages:[{ role:'user', content:'hello' }] });
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /cola_receipt/);
  await Promise.all(pending);
  assert.equal(data.has('tokens_demo'), false);
  assert.equal(sql.prepare("SELECT count(*) n FROM account_charge WHERE status='pending'").get().n,1);
});
