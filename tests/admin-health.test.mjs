import {toolTurn,firstToolTurn} from './tool-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFixture } from './reset-card-fixture.mjs';

const origin = 'https://cola.example';
const path = origin + '/api/admin/model-health';
const output = 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\n';
const done = 'data: [DONE]\n\n';
async function fixture(t) {
  const f = cardFixture();
  let now = Date.parse('2026-12-24T15:56:00Z');
  t.mock.method(Date,'now',()=>now);
  const headers = {'content-type':'application/json',origin};
  const login = await f.handle(new Request(origin+'/api/admin/login',{
    method:'POST', headers, body:JSON.stringify({key:f.env.FEEDBACK_ADMIN_KEY})
  }));
  headers.cookie = login.headers.get('set-cookie').split(';')[0];
  const get = () => f.handle(new Request(path,{headers}));
  const probe = (extra={},body={confirm:true}) => f.handle(new Request(path,{
    method:'POST',headers:{...headers,...extra},body:JSON.stringify(body),
  }));
  const chat = async (opts={}) => {
    const r = await f.handle(new Request(origin+'/api/chat',{
      method:'POST',headers:{authorization:'Bearer demo','content-type':'application/json'},
      body:JSON.stringify({messages:[{role:'user',content:'private-text'}], ...opts}),
    }));
    await r.text();
    await Promise.all(f.pending);
    return r.status;
  };
  return {...f,get,probe,chat,advance(ms){now+=ms;}};
}

test('监控限管理员同源访问，拒绝未确认、无密钥或无法限流的检测，不发付费调用',async t=>{
  const f = await fixture(t);
  const fetch = t.mock.method(globalThis,'fetch',async()=>new Response(''));
  assert.equal((await f.handle(new Request(path))).status,403);
  assert.equal((await f.probe({cookie:''})).status,403);
  assert.equal((await f.probe({origin:'https://other.example'})).status,403);
  assert.equal((await f.probe({},{})).status,400);
  assert.equal((await f.probe({'content-type':'text/plain'})).status,400);
  const r = await f.get();
  assert.equal(r.headers.get('Cache-Control'),'no-store');
  assert.ok((await r.json()).services.every(s=>!s.last && !s.probe && !s.calls && s.ms===null));
  f.env.DEEPSEEK_API_KEY = '';
  assert.equal((await f.probe()).status,503);
  assert.equal((await (await f.get()).json()).configured,false);
  f.env.DEEPSEEK_API_KEY = 'fixture';
  f.env.DB = null;
  assert.equal((await f.probe()).status,503);
  assert.equal(fetch.mock.callCount(),0);
});

test('手动检测使用短请求，并发仅一次生效，不写用户用量或泄露响应',async t=>{
  const f = await fixture(t);
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const body = JSON.parse(init.body);
    calls.push(body);
    if (url.endsWith('/search')) return Response.json({results:[{url:'https://example.org',title:'private-title'}]});
    if (body.model.endsWith('pro')) return new Response('secret-detail',{status:402});
    return new Response(output+done);
  });
  const both = await Promise.all([f.probe({}, {confirm:true,model:'untrusted',query:'ignored'}),f.probe()]);
  assert.deepEqual(both.map(r=>r.status).sort(),[200,429]);
  const result = await both.find(r=>r.status===200).json();
  assert.equal(calls.length,3);
  assert.ok(calls.filter(x=>x.model).every(x=>x.stream===true && x.max_tokens===12));
  assert.ok(!JSON.stringify(calls).includes('untrusted'));
  assert.deepEqual(result.services.map(s=>s.probe.code),['ok','http_402','ok']);
  assert.ok(result.services.every(s=>!s.last && s.calls===0));
  assert.equal(result.retryAfter,60);
  assert.doesNotMatch(JSON.stringify(result),/private-title|secret-detail|local-test-only/);
  assert.deepEqual((await (await f.get()).json()).services,result.services);
  assert.equal(f.data.has('tokens_demo'),false);
  f.advance(60000);
  assert.equal((await f.probe()).status,200);
  assert.equal(calls.length,6);
});

test('没有正文、断流、空搜索、超时和无效密钥不会被误判正常',async t=>{
  const f = await fixture(t);
  const responses = [
    new Response('data: {"choices":[{"delta":{"reasoning_content":"plan"}}]}\n'+done),
    new Response(output),Response.json({results:[]}),
    new DOMException('timeout','AbortError'),new Response('bad key',{status:401}),new Response(null,{status:503})
  ];
  t.mock.method(globalThis,'fetch',async()=>{
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  for (const expected of [['empty','interrupted','empty'],['timeout','http_401','http_503']]) {
    const data = await (await f.probe()).json();
    assert.deepEqual(data.services.map(s=>s.probe.code),expected);
    f.advance(60001);
  }
});

test('真实聊天按服务统计首次正文延迟和成功率，排除手动检测，滚动窗口换日复用',async t=>{
  const f = await fixture(t);
  let status = 200;
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(firstToolTurn(url,opts))return toolTurn('web_search',{query:'health'});
    f.advance(125);
    if (url.endsWith('/search')) return Response.json({results:[{url:'https://example.org',title:'private-title'}]});
    if (status!==200) return new Response('private-detail',{status});
    return new Response(output+done);
  });
  assert.equal(await f.chat({websearch:true}),200);
  status = 429;
  assert.equal(await f.chat(),429);
  status = 401;
  assert.equal(await f.chat({model:'deepseek-v4-pro'}),401);
  let [flash,pro,search] = (await (await f.get()).json()).services;
  assert.deepEqual([flash.calls,flash.passed,flash.ms,flash.last.code],[2,1,250,'http_429']);
  assert.ok(flash.successAt);
  assert.deepEqual(flash.history.at(-1),{calls:2,passed:1});
  assert.equal(pro.last.code,'http_401');
  assert.deepEqual([search.calls,search.ms,search.passed],[1,125,1]);
  assert.doesNotMatch(JSON.stringify(f.sql.prepare('SELECT * FROM model_health').all()),/private|demo|local-test-only/);
  f.advance(3600000);
  assert.equal((await (await f.get()).json()).services[0].calls,0);
  status = 200;
  assert.equal(await f.chat(),200);
  [flash] = (await (await f.get()).json()).services;
  assert.deepEqual([flash.calls,flash.passed],[1,1]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM model_health').get().n,3);
});

test('监控存储故障不影响聊天，搜索错误单独统计，不误报模型故障',async t=>{
  const f = await fixture(t);
  t.mock.method(globalThis,'fetch',async (url,opts)=>firstToolTurn(url,opts) ? toolTurn('web_search',{query:'test'}) : url.endsWith('/search') ? new Response(null,{status:429}) : new Response(output+done));
  assert.equal(await f.chat({websearch:true}),200);
  const data = await (await f.get()).json();
  assert.equal(data.services[2].last.code,'http_429');
  assert.equal(data.services[0].passed,1);
  f.env.DB.hooks.beforeRun = sql=>{ if(sql.includes('model_health')) throw Error('monitor unavailable'); };
  assert.equal(await f.chat(),200);
  assert.equal((await f.get()).status,503);
});
