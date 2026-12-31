import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {setImmediate as later} from 'node:timers/promises';

const source = readFileSync(new URL('../client/history.js', import.meta.url), 'utf8');
const section = (a,b) => source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+a.length));
function fixture(){
  const requests = [];
  const rendered = [];
  const timers = new Map(), timerMs = new Map();
  let timerId = 0;
  const state = {
    crypto:globalThis.crypto,
    messages:[],
    authToken:'fixture',
    aborter:null,
    imageBusy:false,
    authHeaders(){return {Authorization:'Bearer '+state.authToken};},
    setChatTsVisible(){},
    renderMessages(){rendered.push(state.messages);},
    $(){return {classList:{contains(){return false;}}};},
    fbToast(){},
    setTimeout(fn,ms){timers.set(++timerId,fn);timerMs.set(timerId,ms);return timerId;},
    clearTimeout(id){timers.delete(id);timerMs.delete(id);},
    AbortController,
    fetch(url,opts){
      return new Promise((resolve,reject)=>{
        const request={
          url, token:opts.headers.Authorization, payload:JSON.parse(opts.body), signal:opts.signal,
          complete(body, status=200){resolve({status,ok:status<400,json:async()=>body});}
        };
        requests.push(request);
        if(opts.signal) opts.signal.addEventListener('abort',()=>{const e=new Error('aborted');e.name='AbortError';reject(e);});
      });
    },
  };
  vm.createContext(state);
  vm.runInContext(section('var convListCache = []','function renderHistList(){'),state);
  // 排除 20 秒请求超时定时器，只看重试定时器
  const retryTimers=()=>[...timers].filter(([id])=>timerMs.get(id)!==20000);
  const timeoutTimers=()=>[...timers].filter(([id])=>timerMs.get(id)===20000);
  return {state,requests,timers,rendered,retryTimers,timeoutTimers};
}
const item = value=>({role:'user',content:value,t:1});
test('navigation flushes the old conversation with its own id, snapshot and bearer token',async()=>{
  const {state:s,requests}=fixture();
  const a=s.activeConv;
  a.messages.push(item('A'));
  s.saveHistory(a);
  a.messages[0].content='mutation after scheduling';
  const b=s.makeConversation();
  s.activateConversation(b);
  await later();
  assert.equal(requests.length,1);
  assert.equal(requests[0].payload.id,a.id);
  assert.equal(requests[0].payload.messages[0].content,'A');
  assert.equal(requests[0].token,'Bearer fixture');
  assert.equal(s.activeConv,b);
  assert.equal(b.messages.length,0);
  requests[0].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.equal(s.activeConv,b);
});
test('all conversation saves go through one queue: one request in flight, repeated saves coalesce',async()=>{
  const {state:s,requests}=fixture();
  const a=s.activeConv;
  a.messages.push(item('A'));
  s.saveHistory(a,true);
  a.messages.push({role:'assistant',content:'final from A'});
  s.saveHistory(a,true);
  const b=s.makeConversation();
  s.activateConversation(b);
  b.messages.push(item('B'));
  s.saveHistory(b,true);
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id],'B waits for A instead of racing it');
  assert.deepEqual(requests[0].payload.messages.map(m=>m.content),['A','final from A'],'two saves of A before it ran became one');
  // A changes again while its request is in flight: it is queued behind B, never sent in parallel
  a.messages.push({role:'user',content:'A edited in flight',t:3});
  s.saveHistory(a,true);
  await later();
  assert.equal(requests.length,1);
  requests[0].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id],'next queued save starts only after the previous one finished');
  requests[1].complete({ok:true,id:b.id,title:'B'});
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id,a.id]);
  assert.deepEqual(requests[2].payload.messages.map(m=>m.content),['A','final from A','A edited in flight']);
  requests[2].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.equal(s.activeConv,b);
  assert.equal(requests.length,3);
});
test('many saves of one conversation queued behind another collapse to one request with the latest snapshot',async()=>{
  const {state:s,requests}=fixture();
  const a=s.activeConv, b=s.makeConversation();
  a.messages.push(item('A1')); s.saveHistory(a,true);
  b.messages.push(item('B1')); s.saveHistory(b,true);
  for (const text of ['B2','B3','B4']) { b.messages.push(item(text)); s.saveHistory(b,true); }
  await later();
  assert.equal(requests.length,1);
  requests[0].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.equal(requests.length,2);
  assert.deepEqual(requests[1].payload.messages.map(m=>m.content),['B1','B2','B3','B4']);
  requests[1].complete({ok:true,id:b.id,title:'B'});
  await later();
  assert.equal(requests.length,2);
});
test('a failed save retries on its own timer without blocking other conversations',async()=>{
  const {state:s,requests,timers,retryTimers}=fixture();
  const a=s.activeConv, b=s.makeConversation();
  a.messages.push(item('A')); s.saveHistory(a,true);
  b.messages.push(item('B')); s.saveHistory(b,true);
  await later();
  requests[0].complete({ok:false,error:'busy'},503);
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id]);
  assert.equal(retryTimers().length,1);
  requests[1].complete({ok:true,id:b.id,title:'B'});
  await later();
  const [retryId,retry]=retryTimers()[0]; timers.delete(retryId); retry();
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id,a.id]);
});
test('server says the conversation was deleted: no retry, conversation stays deleted',async()=>{
  const {state:s,requests,retryTimers}=fixture();
  const a=s.activeConv;
  a.messages.push(item('A')); s.saveHistory(a,true);
  await later();
  requests[0].complete({ok:false,deleted:true,error:'gone'},409);
  await later();
  assert.equal(a.deleted,true);
  assert.equal(a.pending,null);
  assert.equal(retryTimers().length,0);
  s.saveHistory(a,true);
  assert.equal(requests.length,1);
});
test('a hung save request is aborted after 20 s, counted as a failure with the normal retry, and the queue moves on',async()=>{
  const {state:s,requests,timers,retryTimers,timeoutTimers}=fixture();
  const a=s.activeConv, b=s.makeConversation();
  a.messages.push(item('A')); s.saveHistory(a,true);
  b.messages.push(item('B')); s.saveHistory(b,true);
  await later();
  assert.equal(requests.length,1,'B is queued behind the hung A');
  assert.equal(timeoutTimers().length,1);
  const [timeoutId,fire]=timeoutTimers()[0];
  fire();                                              // 20 秒到：中止 A
  await later();
  assert.equal(requests[0].signal.aborted,true);
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id],'queue unblocked: B is sent');
  assert.equal(retryTimers().length,1,'A goes through the existing retry path');
  assert.equal(a.pending.payload.messages[0].content,'A','A keeps its latest snapshot for the retry');
  requests[1].complete({ok:true,id:b.id,title:'B'});
  await later();
  const [rid,retry]=retryTimers()[0]; timers.delete(rid); retry();
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id,a.id]);
  requests[2].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.equal(timeoutTimers().length,0,'timeout timers are cleared when requests finish');
});
test('cloud history snapshot keeps newest 60 and copies receipt but does not upload image bytes',()=>{
  const {state:s}=fixture();
  const a=s.activeConv;
  a.messages.push(...Array.from({length:61},(_,i)=>item(String(i))));
  a.messages.push(item([{type:'image_url',image_url:{url:'data:image/jpeg;base64,test-image'}},{type:'text',text:'question'}]));
  const r={costMicros:12,inputTokens:3};
  a.messages.push({role:'assistant',content:'full long content',model:'deepseek-v4-flash',t:2,receipt:r,toks:9,ms:300});
  const payload=JSON.parse(JSON.stringify(s.historySnapshot(a)));
  assert.equal(payload.messages.length,60);
  assert.equal(payload.messages[0].content,'3');
  assert.deepEqual(payload.messages.at(-2).content,[{type:'text',text:'[图片]'},{type:'text',text:'question'}]);
  assert.deepEqual(payload.messages.at(-1).receipt,r);
  assert.equal(payload.messages.at(-1).model,'deepseek-v4-flash');
  assert.equal(payload.messages.at(-1).ms,300);
});
