import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {setImmediate as tick} from 'node:timers/promises';

const page=process.env.COMPARE_MAIN==='1' ? execFileSync('git',['show','e90a7dd:index.html'],{encoding:'utf8'}) : ['account', 'history'].map(name =>
  readFileSync(new URL('../client/' + name + '.js', import.meta.url), 'utf8')).join('\n');
function section(start,end) {
  const i=page.indexOf(start), j=page.indexOf(end,i+1);
  assert.ok(i>=0 && j>i);
  return page.slice(i,j);
}
const phrase='DELETE MY ACCOUNT';
function fixture(){
  let id=0;
  const timers=new Map(), requests=[], events={}, elements=new Map();
  function $(name){
    if (!elements.has(name)) elements.set(name,{value:'',textContent:'',style:{},dataset:{},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
      focus(){},showModal(){this.open=true;},close(){this.open=false;},
      addEventListener(k,f){this[k]=f;},classList:{contains(){return false;},add(){},remove(){}}});
    return elements.get(name);
  }
  const storage=new Map([['ds_token','old'],['ds_user','alice']]);
  const s={
    $,document:{getElementById:$,addEventListener(){}},window:{addEventListener(k,f){events[k]=f;}},
    authToken:'old',authUser:'alice',loginEpoch:0,messages:[{role:'user',content:'private'}],
    localStorage:{getItem:k=>storage.get(k),removeItem:k=>storage.delete(k),setItem:(k,v)=>storage.set(k,v)},
    crypto,AbortController,sending:false,aborter:null,balancePauseTimer:null,balanceBoundary:null,pendingImage:'old image',
    authHeaders(){return {Authorization:'Bearer '+s.authToken};},
    setTimeout(f,ms){timers.set(++id,{f,ms});return id;},clearTimeout(k){timers.delete(k);},
    fetch(path,opts){
      const {promise,resolve}=Promise.withResolvers();
      // Deliberately ignore abort: a response may already be buffered.
      requests.push({path,...opts,reply:(status,j)=>resolve(Response.json(j,{status}))});
      return promise;
    },
    async ensureLoginTs(){return false;},async ensureChatTs(){},getDeviceId(){return '';},
    setChatTsVisible(){},renderMessages(){},loadHistory(){},syncSiteLoad(){},refreshDialogRate(){},
    stopBalance(){},clearBalanceMeter(){},refreshUserBalance(){},clearImage(){s.pendingImage=null;},
    updateChatPause(){s.resetBalance();},resetBalance(){s.loginEpoch++;}
  };
  vm.createContext(s);
  vm.runInContext(section('function showLogin()', 'var balanceRequest')+
    section('var deletion = null;', 'function resumeBalance')+
    section('function doLogout()', 'function ensureLoginTs')+
    section('var convListCache =', 'function renderHistList'),s);
  $('deletePhrase').textContent=phrase;
  $('input').value='private';
  const old=s.activeConv;
  old.drafts=[{text:'private'}];
  old.submitting={text:'old'};
  s.saveHistory(old);
  function type(){
    for(const c of phrase) {
      $('deleteInput').value+=c;
      $('deleteInput').input({inputType:'insertText',data:c});
    }
  }
  $('deleteAccount').onclick();
  type();
  const submit=()=>$('confirmDeletion').onclick();
  function clean(){
    assert.equal(s.authToken,null);
    assert.equal(s.authUser,null);
    assert.equal(s.convRecords.size,0);
    assert.equal(old.deleted,true);
    assert.equal(old.pending,null);
    assert.equal(old.submitting,null);
    assert.equal(old.drafts.length,0);
    assert.equal(timers.size,0);
    assert.equal(s.pendingImage,null);
    assert.equal($('input').value,'');
    assert.equal(storage.has('ds_token'),false);
  }
  return {s,$,timers,requests,submit,type,clean,old,events,storage};
}

for (const [status,data,message] of [
  [200,{ok:true},/账户已注销/],[401,{ok:false},/登录状态已失效/],
  [503,{ok:false,cleanup:'pending'},/清理尚未完成/]
]) test('delete '+status+' discards drafts, save timers and credentials',async()=>{
  const f=fixture();
  const task=f.submit();
  await f.submit();
  f.$('cancelDeletion').onclick();
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].headers.Authorization,'Bearer old');
  assert.deepEqual(JSON.parse(f.requests[0].body),{expectedUsername:'alice',confirmation:phrase});
  f.requests[0].reply(status,data);
  await task;
  f.clean();
  assert.match(f.$('loginErr').textContent,message);
  assert.equal(f.requests.length,1);
});

test('unconfirmed 503 needs a new phrase, cancellation leaves the current session intact',async()=>{
  const f=fixture(), task=f.submit();
  f.requests[0].reply(503,{ok:false,error:'模拟失败'});
  await task;
  assert.match(f.$('deleteMessage').textContent,/模拟失败/);
  assert.equal(f.$('deleteInput').value,'');
  assert.equal(f.$('confirmDeletion').disabled,true);
  await f.submit();
  f.$('cancelDeletion').onclick();
  assert.equal(f.s.deletion,null);
  assert.equal(f.s.authToken,'old');
  assert.ok(f.old.pending);
  assert.equal(f.requests.length,1);
});

test('25s timeout, retry, stale success and late 401',async()=>{
  const f=fixture(), first=f.submit();
  const [id,timer]=[...f.timers].find(([,x])=>x.ms===25000);
  f.timers.delete(id);
  timer.f();
  assert.ok(f.requests[0].signal.aborted);
  assert.match(f.$('deleteMessage').textContent,/超时.*未确认/);
  f.type();
  const retry=f.submit();
  f.requests[0].reply(200,{ok:true});
  await first;
  assert.equal(f.s.authToken,'old');
  assert.equal(f.s.deletion.busy,true);
  f.s.doLogout();
  f.s.authToken='new'; f.s.authUser='bob';
  f.$('input').value='bob draft';
  f.requests[1].reply(401,{ok:false});
  await retry;
  assert.equal(f.s.authToken,'new');
  assert.equal(f.$('input').value,'bob draft');
});

test('cross-tab switch and late deletion/save leave the new token and history alone',async()=>{
  const f=fixture();
  const flight=f.s.flushConversation(f.old);
  await tick();
  const task=f.submit();
  f.storage.set('ds_token','new');
  f.events.storage?.({key:'ds_token',newValue:'new'});
  assert.equal(f.storage.get('ds_token'),'new');
  assert.equal(f.requests[0].signal.aborted,true);
  f.s.authToken='new'; f.s.authUser='bob';
  f.requests[0].reply(200,{ok:true,id:f.old.id,title:'private'});
  f.requests[1].reply(200,{ok:true});
  await Promise.all([flight,task]);
  assert.equal(f.s.authToken,'new');
  assert.equal(f.s.convListCache.length,0);
  assert.equal(f.s.convRecords.size,0);
  assert.equal(f.requests.length,2);
});

test('a stalled challenge configuration times out and the next attempt fetches a fresh key',async()=>{
  const f=fixture();
  f.s.doLogout();
  vm.runInContext(section('window.colaTurnstile = (function(){','var chatTsId'),f.s);
  let calls=0;
  f.s.fetch=async(path,{signal})=>{
    assert.equal(path,'/api/turnstile-key');
    if (++calls===1) return new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    });
    return Response.json({ok:true,siteKey:'new-key'});
  };
  const loader=f.s.window.colaTurnstile;
  const first=loader.getSiteKey();
  assert.equal(first,loader.getSiteKey());
  [...f.timers.values()].find(t=>t.ms===10000).f();
  await assert.rejects(first,/超时/);
  assert.equal(await loader.getSiteKey(),'new-key');
  assert.equal(calls,2);
  assert.equal(f.timers.size,0);
});

test('login, registration and Enter share one attempt across verification and submission',async()=>{
  const f=fixture();
  f.s.doLogout();
  f.$('loginPass').value='123';
  f.$('loginUser').value='alice';
  const key=Promise.withResolvers();
  f.s.ensureLoginTs=()=>key.promise;
  const task=f.s.doAuth('register');
  assert.equal(f.$('loginBtn').disabled,true);
  assert.equal(f.$('regBtn').disabled,true);
  await f.s.doAuth('login');
  assert.equal(f.requests.length,0);
  key.resolve(false);
  await tick();
  await f.s.doAuth('register');
  await f.s.doAuth('login');
  assert.equal(f.requests.length,1);
  assert.equal(JSON.parse(f.requests[0].body).action,'register');
  f.requests[0].reply(200,{ok:true,username:'alice',token:'new'});
  await task;
  assert.equal(f.s.authToken,'new');
  assert.equal(f.$('loginBtn').disabled,false);
  assert.equal(f.$('regBtn').disabled,false);
  assert.equal(f.timers.size,0);
});

test('returning to the tour before verification finishes prevents an auth request',async()=>{
  const f=fixture();
  f.s.doLogout();
  f.$('loginPass').value='123';
  f.$('loginUser').value='alice';
  const key=Promise.withResolvers();
  f.s.ensureLoginTs=()=>key.promise;
  const task=f.s.doAuth('login');
  f.s.cancelAuth();
  key.resolve(false);
  await task;
  assert.equal(f.requests.length,0);
  assert.equal(f.$('loginUser').readOnly,false);
  assert.equal(f.$('loginBtn').disabled,false);
});

test('a late response after returning to the tour cannot override a new login',async()=>{
  const f=fixture();
  f.s.doLogout();
  f.$('loginPass').value='123';
  f.$('loginUser').value='alice';
  const a=f.s.doAuth('login');
  await tick();
  f.s.cancelAuth();
  assert.equal(f.requests[0].signal.aborted,true);
  f.$('loginUser').value='bob';
  const b=f.s.doAuth('login');
  await tick();
  const auth=f.requests.filter(x=>x.path==='/api/auth');
  auth[1].reply(200,{ok:true,username:'bob',token:'new'});
  await b;
  auth[0].reply(200,{ok:true,username:'alice',token:'old'});
  await a;
  assert.equal(f.s.authToken,'new');
  assert.equal(f.storage.get('ds_user'),'bob');
});

test('timed out registration does not retry or overwrite a manual login, even if abort is ignored',async()=>{
  const f=fixture();
  f.s.doLogout();
  f.$('loginPass').value='123';
  f.$('loginUser').value='alice';
  const task=f.s.doAuth('register');
  await tick();
  const timeout=[...f.timers.values()].find(t=>t.ms===20000);
  timeout.f();
  assert.equal(f.requests[0].signal.aborted,true);
  assert.equal(f.requests.length,1);
  assert.match(f.$('loginErr').textContent,/注册.*超时.*登录/);
  assert.equal(f.$('regBtn').disabled,false);
  const retry=f.s.doAuth('login');
  await tick();
  f.requests[0].reply(200,{ok:true,username:'alice',token:'late'});
  await task;
  assert.equal(f.s.authToken,null);
  assert.equal(f.$('loginBtn').disabled,true);
  f.requests[1].reply(200,{ok:true,username:'alice',token:'new'});
  await retry;
  assert.equal(f.s.authToken,'new');
  assert.equal(f.timers.size,0);
});

test('a failed or interrupted login refreshes its one-use challenge before retry',async()=>{
  const f=fixture();
  f.s.doLogout();
  const tokens=['first','second','third'];
  f.s.ensureLoginTs=async()=>true;
  f.s.loginTsId=3;
  f.s.window.turnstile=f.s.turnstile={getResponse:()=>tokens[0],reset(id){assert.equal(id,3);tokens.shift();}};
  f.$('loginUser').value='Alice';
  f.$('loginPass').value='123';
  const sent=[];
  f.s.fetch=async(path,opts)=>{
    sent.push(JSON.parse(opts.body).turnstile);
    if (sent.length===1) return Response.json({ok:false,error:'暂时无法确认账号状态，请稍后重试'},{status:503});
    if (sent.length===2) throw Error('network');
    return Response.json({ok:true,username:'Alice',token:'new'});
  };
  await f.s.doAuth('login');
  assert.match(f.$('loginErr').textContent,/暂时无法确认账号状态/);
  await f.s.doAuth('login');
  assert.match(f.$('loginErr').textContent,/网络错误/);
  await f.s.doAuth('login');
  assert.deepEqual(sent,['first','second','third']);
  assert.equal(f.s.authToken,'new');
});
