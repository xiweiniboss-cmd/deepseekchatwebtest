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
  const balance = await (await request('/api/user/balance','GET')).json();
  assert.equal(balance.spentMicros,receipt.costMicros);
  assert.equal(balance.balanceMicros,1000000 - receipt.costMicros);
  assert.equal(balance.estimated,false);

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

test('周额度按北京时间周一零点重置，隔离同名旧账号和其他用户，超额不出现负数', async t => {
  const { request, sql, data } = session();
  const monday = Date.parse('2027-01-04T00:00:00+08:00');
  let now = monday - 1;
  t.mock.method(Date, 'now', () => now);
  const balance = async () => {
    const r = await request('/api/user/balance?username=someone', 'GET');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('Cache-Control'), /no-store/);
    return r.json();
  };
  assert.deepEqual(await balance(), {ok:true, serverTime:now, resetsAt:monday, limitMicros:1000000,
    spentMicros:0, balanceMicros:1000000, estimated:false});
  const add = sql.prepare(`INSERT INTO account_charge (user_name,generation,started,receipt,micros,status,searched)
    VALUES (?,?,?,?,?,?,0)`);
  add.run('someone','test-generation',now,'a',750000,'actual');
  add.run('demo','previous',now,'b',400000,'actual');
  add.run('demo','test-generation',now,'c',12345,'pending');
  add.run('demo','test-generation',now,'d',1,'actual');
  const pending = await balance();
  assert.equal(pending.balanceMicros,987654);
  assert.equal(pending.estimated,true);
  sql.exec("UPDATE account_charge SET micros=1070000, status='actual' WHERE receipt='c'");
  const over = await balance();
  assert.equal(over.balanceMicros,0);
  assert.equal(over.spentMicros,1070001);
  assert.equal(over.estimated,false);
  now = monday;
  const fresh = await balance();
  assert.equal(fresh.balanceMicros,1000000);
  assert.equal(fresh.spentMicros,0);
  assert.equal(fresh.resetsAt,Date.parse('2027-01-11T00:00:00+08:00'));
  add.run('demo','test-generation',now,'e',775,'actual');
  assert.equal((await balance()).balanceMicros,999225);
  now += 1;
  assert.equal((await balance()).balanceMicros,999225);
  data.delete('sess4_testtoken');
  assert.equal((await request('/api/user/balance','GET')).status,401);
});

test('周余额读取失败时不返回虚假满额', async () => {
  const { request, sql } = session();
  assert.equal((await request('/api/user/balance','GET')).status,200);
  sql.exec('DROP TABLE chat_weekly_receipt');
  const r = await request('/api/user/balance','GET');
  assert.equal(r.status,503);
  assert.equal((await r.json()).balanceMicros,undefined);
});

test('并发请求分别结算，周日的迟到用量不会计入下周', async t => {
  const { request, pending } = session();
  let now = Date.parse('2027-01-03T23:59:59.900+08:00');
  t.mock.method(Date,'now',()=>now);
  const controllers = [];
  t.mock.method(globalThis,'fetch',async () => new Response(new ReadableStream({
    start(controller){ controllers.push(controller); },
  })));
  const send = () => request('/api/chat','POST',{model:'deepseek-v4-pro',messages:[{role:'user',content:'hey'}]});
  const read = async () => (await request('/api/user/balance','GET')).json();
  const streams = [await send(), await send()];
  for (const r of streams) assert.equal(r.status,200,r.ok ? "" : await r.text());
  const inFlight = await read();
  assert.equal(inFlight.estimated,true);
  assert.ok(inFlight.spentMicros > 0);
  now += 100;
  const today = await send();
  for (const c of controllers) {
    c.enqueue(new TextEncoder().encode('data: {"usage":{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105}}\n\ndata: [DONE]\n\n'));
    c.close();
  }
  await Promise.all([...streams,today].map(r => r.text()));
  await Promise.all(pending);
  const current = await read();
  assert.equal(current.spentMicros,450);
  assert.equal(current.estimated,false);
  now -= 100;
  assert.equal((await read()).spentMicros,900);
});

test('切换前的本周费用保留，已移入新账本的同一收据只算一次', async () => {
  const { request, sql } = session();
  await request('/api/user/balance','GET');
  const now = Date.now();
  const add = sql.prepare("INSERT INTO chat_weekly_receipt VALUES('demo','test-generation',?,?,?,'pending')");
  add.run(now,'old',100);
  add.run(now,'imported',200);
  sql.prepare(`INSERT INTO account_charge(user_name,generation,receipt,micros,searched,started,status)
    VALUES('demo','test-generation','imported',300,0,?,'actual')`).run(now);
  const result = await (await request('/api/user/balance','GET')).json();
  assert.equal(result.spentMicros,400);
});

test('上游明确失败时释放预估费用，已完成的联网搜索只收一次', async t => {
  const { request, pending } = session();
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/tools/search')
    ? Response.json({results:[]}) : Response.json({error:{message:'unavailable'}}, {status:503}));
  for (const websearch of [false, true]) {
    const r = await request('/api/chat','POST',{
      model:'deepseek-v4-pro',websearch,messages:[{role:'user',content:'weather'}],
    });
    assert.equal(r.status,503);
    await Promise.all(pending);
    const balance = await (await request('/api/user/balance','GET')).json();
    assert.equal(balance.spentMicros, websearch ? 7000 : 0);
    assert.equal(balance.estimated,false);
  }
});
