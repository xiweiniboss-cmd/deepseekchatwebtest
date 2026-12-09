import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {setImmediate as later} from 'node:timers/promises';

const html = readFileSync(new URL('../index.html', import.meta.url),'utf8');
const section = (a,b) => html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)+a.length));
function fixture(){
  const requests = [];
  const rendered = [];
  const timers = new Map();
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
    setTimeout(fn){timers.set(++timerId,fn);return timerId;},
    clearTimeout(id){timers.delete(id);},
    fetch(url,opts){
      return new Promise(resolve=>requests.push({
        url, token:opts.headers.Authorization, payload:JSON.parse(opts.body),
        complete(body, status=200){resolve({status,ok:status<400,json:async()=>body});}
      }));
    },
  };
  vm.createContext(state);
  vm.runInContext(section('var convListCache = []','function renderHistList(){'),state);
  return {state,requests,timers,rendered};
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
test('in-flight saves serialize writes per ID and never overwrite a different conversation',async()=>{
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
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id]);
  requests[1].complete({ok:true,id:b.id,title:'B'});
  requests[0].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.deepEqual(requests.map(r=>r.payload.id),[a.id,b.id,a.id]);
  assert.deepEqual(requests[2].payload.messages.map(m=>m.content),['A','final from A']);
  requests[2].complete({ok:true,id:a.id,title:'A'});
  await later();
  assert.equal(s.activeConv,b);
});
test('cloud history snapshot keeps newest 60 and copies receipt but does not upload image bytes',()=>{
  const {state:s}=fixture();
  const a=s.activeConv;
  a.messages.push(...Array.from({length:61},(_,i)=>item(String(i))));
  a.messages.push(item([{type:'image_url',image_url:{url:'data:image/jpeg;base64,test-image'}},{type:'text',text:'question'}]));
  const r={costMicros:12,inputTokens:3};
  a.messages.push({role:'assistant',content:'full long content',t:2,receipt:r,toks:9,ms:300});
  const payload=JSON.parse(JSON.stringify(s.historySnapshot(a)));
  assert.equal(payload.messages.length,60);
  assert.equal(payload.messages[0].content,'3');
  assert.deepEqual(payload.messages.at(-2).content,[{type:'text',text:'[图片]'},{type:'text',text:'question'}]);
  assert.deepEqual(payload.messages.at(-1).receipt,r);
  assert.equal(payload.messages.at(-1).ms,300);
});
