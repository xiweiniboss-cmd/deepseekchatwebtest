import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeD1} from './d1-shim.mjs';
import {siteAssets} from './site-assets.mjs';

const source=readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
const load=id=>import('data:text/javascript;base64,'+Buffer.from(source+
  '\nexport {finishWeekly, reserveWeeklyCredit, recoverWeekly};').toString('base64')+'#'+id);
const [first,second,restarted]=await Promise.all(['first','second','restart'].map(load));
const origin='https://local.test';
const monday=Date.parse('2027-01-04T00:00:00+08:00');
const receipt='pend_alice_w-request';
const confirmation={expectedUsername:'Alice',confirmation:'DELETE MY ACCOUNT'};

async function fixture(t) {
  let time=monday-1000;
  t.mock.method(Date,'now',()=>time);
  const db=makeD1(), {sql}=db, values=new Map(), events=[];
  t.after(()=>sql.close());
  let intercept;
  async function operation(op,key,run) {
    events.push([op,key]);
    return intercept ? intercept(op,key,run) : run();
  }
  const batch=db.batch;
  db.batch=ss=>operation('batch',ss,()=>batch(ss));
  const kv={
    get:key=>operation('get',key,()=>Array.isArray(key)?new Map(key.map(k=>[k,values.get(k)??null])):values.get(key)??null),
    put:(key,v)=>operation('put',key,()=>values.set(key,v)),
    delete:key=>operation('delete',key,()=>values.delete(key)),
    list:({prefix,cursor,limit=1000})=>operation('list',prefix,()=>{
      const all=[...values.keys()].filter(x=>x.startsWith(prefix)).sort();
      const start=Number(cursor || 0);
      const keys=all.slice(start,start+Math.min(limit,2)).map(name=>({name}));
      return {keys,list_complete:start+keys.length>=all.length,cursor:String(start+keys.length)};
    })
  };
  const env={DB:db,FEEDBACK_KV:kv,FEEDBACK_ADMIN_KEY:'fixture',ASSETS:siteAssets};
  async function call(w,path,body,token,extra={}) {
    const headers={origin,'content-type':'application/json',...extra};
    if (token) headers.authorization='Bearer '+token;
    return w.default.fetch(new Request(origin+'/api/'+path,{method:body?'POST':'GET',headers,
      body:body?JSON.stringify(body):undefined}),env);
  }
  const auth=(name,action='register',w=first,extra={})=>call(w,'auth',{action,username:name,password:'123'},null,extra);
  const alice=(await (await auth('Alice')).json()).token, other=(await (await auth('Alice','login')).json()).token;
  const bob=(await (await auth('Bob')).json()).token;
  const user=values.get('user_alice'), {g,sg}=JSON.parse(user);
  const cookie=(await call(first,'admin/login',{key:'fixture'})).headers.get('set-cookie').split(';')[0];
  const target={user:'alice',generations:{alice:g},cleanupOnly:true};
  const admin=(body=target,w=second,headers={})=>call(w,'admin/delete-user',body,null,{cookie,...headers});
  const users=async()=> (await call(second,'admin/users',null,null,{cookie})).json();
  const remove=(w=first,token=alice)=>call(w,'user/delete',confirmation,token);
  const balance=token=>call(second,'user/balance',null,token);
  const job=()=>sql.prepare("SELECT * FROM retirement_cleanup WHERE user_name='alice' AND generation=?").get(g);
  const total=()=>sql.prepare('SELECT c6 FROM deleted_total').get()?.c6 ?? 0;
  const marker='udel_alice_'+g;
  values.set('tokens_alice',JSON.stringify({g,v2:{c6:10000}}));
  values.set(receipt,JSON.stringify({g,c6:7000,t:time}));
  values.set('pend_alice_other',JSON.stringify({g:'other',c6:1357,t:time}));
  values.set('tokens_bob',JSON.stringify({g:JSON.parse(values.get('user_bob')).g,v2:{c6:3000}}));
  values.set('conv_bob_id','keep');
  for (const id of ['a','b','c','d']) values.set('conv_alice_'+id,'private');
  values.set('convdel_alice_id','private');
  sql.prepare("INSERT INTO chat_weekly_receipt VALUES('alice',?,?,?,7000,'pending')").run(g,time,receipt);
  const late=w=>w.finishWeekly(env,receipt,{charge:{costMicros:11000},estimate:7000,hasUsage:false,searched:false},{});
  return {env,sql,values,events,g,sg,user,alice,other,bob,auth,call,remove,admin,users,balance,job,total,marker,target,late,
    advance:n=>time+=n,hook:fn=>intercept=fn};
}

for (const [name,op,key,after,lost=false,nth=1] of [
  ['credential read','get','user_alice',false],
  ['snapshot','get','tokens_alice',false],
  ['pending receipt','get',receipt,false],
  ['historical total','get','cost_deleted',false],
  ['price','get','pricing2',false],
  ['pending list','list','pend_alice_',false],
  ['marker write','put','udel_',false],
  ['marker ack','put','udel_',false,true],
  ['retirement rollback','batch',null,false],
  ['retirement ack','batch',null,false,true],
  ['owner read','get','user_alice',true],
  ['last owner read','get','user_alice',true,false,5],
  ['token read','get','tokens_alice',true],
  ['receipt read','get',receipt,true],
  ['receipt delete','delete',receipt,true],
  ['receipt ack','delete',receipt,true,true],
  ['list second page','list','conv_alice_',true,false,2],
  ['tombstone list','list','convdel_alice_',true],
  ['partial page delete','delete','conv_alice_b',true],
  ['token delete','delete','tokens_alice',true],
  ['credential delete','delete','user_alice',true],
  ['credential ack','delete','user_alice',true,true],
  ['completion rollback','batch',null,true],
  ['completion ack','batch',null,true,true]
]) test('restart and replay after '+name,async t=>{
  const f=await fixture(t);
  let injected=false, hits=0;
  f.hook(async (kind,k,run)=>{
    if (!injected && op===kind && (!key || k.startsWith(key)) && after===!!f.job() && ++hits===nth) {
      injected=true;
      if (lost) await run();
      throw Error(name);
    }
    return run();
  });
  const result=await f.remove();
  f.hook(null);
  assert.ok(injected,name);
  const retired=after || op==='batch' && lost;
  assert.equal(result.status,f.job()?.done?200:503);
  if (!retired) {
    assert.equal(f.total(),0);
    assert.equal(f.job(),undefined);
    assert.ok(!f.events.some(([kind])=>kind==='delete'),'no destructive KV operation before D1 retirement');
    assert.equal(f.values.get('user_alice'),f.user);
    assert.ok(f.values.has(receipt));
    assert.equal((await f.balance(f.other)).status,200);
    assert.equal((await f.remove(restarted)).status,200);
  } else {
    if (!f.job().done) {
      assert.equal((await result.json()).cleanup,'pending');
      if (!f.values.has('user_alice')) assert.equal((await f.auth('Alice')).status,503);
    }
    assert.equal(f.total(),17000);
    assert.equal((await f.balance(f.other)).status,401);
    assert.equal((await f.remove()).status,401);
    assert.equal((await f.auth('Alice','login')).ok,false);
    const view=await f.users();
    assert.deepEqual(view.users.map(u=>[u.username,u.cost]),[['bob',0.003]]);
    assert.deepEqual(view.deleted,{cost:0.017,n:1});
    assert.equal(view.cleanup.length,f.job().done?0:1);
    const retry=await f.admin(f.target,restarted);
    assert.equal(retry.status,200,await retry.text());
  }
  assert.equal(f.job().done,1);
  assert.equal(f.total(),17000);
  assert.equal(f.values.has('user_alice'),false);
  assert.equal(f.values.has('tokens_alice'),false);
  assert.equal(f.values.has(receipt),false);
  assert.ok(f.values.has('pend_alice_other'));
  assert.ok(![...f.values.keys()].some(k=>/^conv(del)?_alice_/.test(k)));
  assert.equal(f.values.get('conv_bob_id'),'keep');
  assert.equal((await f.balance(f.bob)).status,200);
  const marker=f.values.get(f.marker);
  assert.deepEqual(JSON.parse(marker).p,[receipt]);
  const fresh=await (await f.auth('Alice')).json();
  assert.ok(fresh.token);
  const replacement=f.values.get('user_alice');
  assert.notEqual(replacement,f.user);
  f.values.set('conv_alice_new','keep');
  f.advance(2000);
  for (const w of [first,second,restarted]) {
    assert.equal((await f.admin(f.target,w)).status,200);
    await f.late(w);
    assert.equal(f.total(),21000);
    assert.equal(f.values.get(f.marker),marker);
    assert.equal(f.values.get('user_alice'),replacement);
    assert.equal(f.values.get('conv_alice_new'),'keep');
  }
  assert.equal((await f.admin({user:'alice'})).status,409);
  assert.equal((await f.balance(f.other)).status,401);
  assert.equal((await (await f.balance(fresh.token)).json()).balanceMicros,1000000);
  assert.equal((await f.users()).deleted.cost,0.021);
  assert.equal(f.sql.prepare('SELECT micros FROM chat_weekly_receipt WHERE receipt=?').get(receipt).micros,11000);
  assert.ok(!f.events.some(([op,k])=>op==='list' && k==='sess_'));
});

test('admin recovery requires cookie, same origin, exact generation and a committed job',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call(second,'admin/delete-user',f.target,f.alice)).status,403);
  assert.equal((await f.admin(f.target,first,{origin:'https://other.test'})).status,403);
  assert.equal((await f.admin({user:'alice',cleanupOnly:true})).status,400);
  assert.equal((await f.admin(f.target)).status,503);
  assert.equal((await f.admin({user:'alice',generations:{alice:'other'}})).status,409);
  assert.equal(f.job(),undefined);
  assert.equal(f.values.get('user_alice'),f.user);
});

test('stalled cleaner loses lease, stale page cannot delete a newly registered account',async t=>{
  const f=await fixture(t), blocked=Promise.withResolvers(), release=Promise.withResolvers();
  f.hook(async (op,k,run)=>{
    if (op==='list' && k==='conv_alice_') {
      const page=run();
      f.hook(null); blocked.resolve();
      await release.promise;
      return page;
    }
    return run();
  });
  const removal=f.remove();
  await blocked.promise;
  assert.equal((await f.admin()).status,503);
  assert.equal((await f.users()).cleanup[0].state,'running');
  f.advance(121000);
  assert.equal((await f.admin(f.target,restarted)).status,200);
  const fresh=await (await f.auth('Alice')).json();
  f.values.set('conv_alice_a','keep');
  f.values.set('tokens_alice','{"v2":{"c6":555}}');
  release.resolve();
  await removal;
  assert.equal(f.values.get('conv_alice_a'),'keep');
  assert.equal(f.values.get('tokens_alice'),'{"v2":{"c6":555}}');
  assert.equal((await f.balance(fresh.token)).status,200);
});

test('pre-journal KV marker and cost_deleted are preserved during legacy admin cleanup',async t=>{
  const f=await fixture(t);
  const marker=JSON.stringify({p:[receipt],s:['pend_alice_done']});
  f.values.set(f.marker,marker);
  f.values.set('cost_deleted','{"c6":17000,"n":1}');
  f.sql.prepare("INSERT INTO conv_retired_generation VALUES('alice',?,?)").run(f.g,Date.now());
  const view=await f.users();
  assert.deepEqual(view.users.map(x=>x.username),['bob']);
  assert.equal(view.cleanup[0].state,'legacy');
  assert.equal((await f.admin()).status,200);
  assert.equal((await f.admin()).status,200);
  assert.equal(f.values.get(f.marker),marker);
  await f.late(second); await f.late(restarted);
  assert.equal(f.total(),21000);
  assert.equal(f.values.get('cost_deleted'),'{"c6":17000,"n":1}');
});

for (const field of ['ph','g','sg','missing','failed']) test('login cannot adopt second snapshot: '+field,async t=>{
  const f=await fixture(t);
  let reads=0;
  const sessions=()=>[...f.values.keys()].filter(k=>k.startsWith('sess_'));
  const before=sessions();
  f.hook((op,k,run)=>{
    if (op==='get' && k==='user_alice' && ++reads===2) {
      if (field==='failed') throw Error('read failed');
      if (field==='missing') f.values.delete(k);
      else f.values.set(k,JSON.stringify({...JSON.parse(f.user),[field]:'different'}));
    }
    return run();
  });
  const result=await f.auth('Alice','login',second,{'x-device-id':'tablet'});
  assert.equal(result.ok,false);
  assert.deepEqual(sessions(),before);
});

test('retirement between login verification and session write cannot transfer identity or device',async t=>{
  const f=await fixture(t);
  let fresh, oldKey;
  f.hook(async (op,k,run)=>{
    if (op==='put' && k.startsWith('sess_')) {
      oldKey=k;
      f.hook(null);
      assert.equal((await f.remove(second)).status,200);
      fresh=await (await f.auth('Alice','register',second,{'x-device-id':'new'})).json();
    }
    return run();
  });
  const result=await (await f.auth('Alice','login',first,{'x-device-id':'old'})).json();
  assert.equal(result.ok,false);
  assert.equal(result.token,undefined);
  assert.deepEqual(JSON.parse(f.values.get(oldKey)),{u:'alice',g:f.g,sg:f.sg});
  assert.equal((await f.balance(oldKey.slice(5))).status,401);
  assert.equal((await f.balance(fresh.token)).status,200);
  assert.equal((await f.users()).users.find(u=>u.username==='alice').dev,'new');
});

test('a stale empty page cannot erase a known partial delete, registration waits through an unacknowledged unlink',async t=>{
  const f=await fixture(t);
  f.hook((op,k,run)=>{
    if (op==='delete' && k==='conv_alice_b') throw Error('partial');
    return run();
  });
  assert.equal((await f.remove()).status,503);
  assert.ok(JSON.parse(f.job().page_keys).includes('conv_alice_b'));
  f.hook((op,k,run)=>{
    if (op==='list' && k==='conv_alice_') return {keys:[],list_complete:true};
    if (op==='delete' && k==='user_alice') { run(); throw Error('lost'); }
    return run();
  });
  assert.equal((await f.admin()).status,503);
  assert.ok(!f.values.has('conv_alice_b'));
  assert.ok(!f.values.has('user_alice'));
  f.advance(11*60000); // registration_hold would have expired
  assert.equal((await f.auth('Alice')).status,503);
  f.hook(null);
  assert.equal((await f.admin(f.target,restarted)).status,200);
  assert.equal((await f.auth('Alice')).status,200);
});

test('broken pagination and duplicate recovery requests do not authorize unconfirmed cleanup',async t=>{
  const f=await fixture(t);
  f.hook((op,k,run)=>op==='list' && k==='conv_alice_'?{keys:[],list_complete:false}:run());
  assert.equal((await f.remove()).status,503);
  const retry=await f.admin();
  assert.equal(retry.status,503);
  assert.equal((await retry.json()).results[0].state,'pending');
  assert.ok(f.values.has('user_alice'));
  f.hook(null);
  const responses=await Promise.all([f.admin(),f.admin(f.target,restarted)]);
  assert.ok(responses.some(r=>r.ok));
  assert.equal(f.job().done,1);
  assert.equal(f.total(),17000);
});

test('a paused admin snapshot filters retirements and reads the deleted total in one D1 batch',async t=>{
  const f=await fixture(t);
  f.hook(async(op,k,run)=>{
    if (op==='batch') {
      f.hook(null);
      assert.equal((await f.remove()).status,200);
    }
    return run();
  });
  const view=await f.users();
  assert.deepEqual(view.users.map(u=>u.username),['bob']);
  assert.equal(view.deleted.cost,0.017);
});

test('a pre-authorized request cannot make a new weekly reservation after retirement',async t=>{
  const f=await fixture(t);
  const who={username:'alice',generation:f.g};
  assert.equal((await f.remove()).status,200);
  const response=await second.reserveWeeklyCredit(f.env.DB,who,Date.now(),'pend_alice_w-denied',1000);
  assert.equal(response.status,401);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM weekly_job WHERE receipt='pend_alice_w-denied'").get().n,0);
});

test('late actual after D1 write failure and lost fallback KV put acknowledgement is replayed exactly once',async t=>{
  const f=await fixture(t);
  assert.equal((await f.remove()).status,200);
  f.env.DB.hooks.beforeRun=q=>{ if (q.startsWith('UPDATE weekly_job SET payload')) throw Error('offline'); };
  f.hook((op,k,run)=>{
    if (op==='put' && k==='weekly_actual_'+receipt) { run(); throw Error('lost fallback ack'); }
    return run();
  });
  await assert.rejects(f.late(first),/lost fallback ack/);
  assert.equal(f.total(),17000);
  f.advance(1001);
  f.hook(null);
  f.env.DB.hooks.beforeRun=null;
  await restarted.recoverWeekly(f.env,{});
  await second.recoverWeekly(f.env,{});
  assert.equal(f.total(),21000);
  assert.equal(f.values.has('weekly_actual_'+receipt),false);
});

test('an expired cleanup lease is recoverable even when its claim response is lost',async t=>{
  const f=await fixture(t), db=f.env.DB;
  const prepare=db.prepare;
  db.prepare=q=>{
    const statement=prepare(q);
    if (!q.startsWith('UPDATE retirement_cleanup SET holder=?,expires=?')) return statement;
    return {bind:(...args)=>({async run(){ await statement.bind(...args).run(); throw Error('claim lost'); }})};
  };
  assert.equal((await f.remove()).status,503);
  db.prepare=prepare;
  assert.ok(f.job().expires>Date.now());
  assert.equal((await f.balance(f.alice)).status,401);
  f.advance(120001);
  assert.equal((await f.admin(f.target,restarted)).status,200);
  assert.equal(f.job().done,1);
});

test('Turnstile remains required before login and registration with a configured secret',async t=>{
  const f=await fixture(t);
  f.env.TURNSTILE_SECRET_KEY='fixture';
  let attempts=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    attempts++;
    assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    return Response.json({success:options.body.get('response')==='pass'});
  });
  assert.equal((await f.auth('Alice','login')).status,400);
  assert.equal((await f.auth('Carol')).status,400);
  assert.equal(attempts,0);
  const login=turnstile=>f.call(first,'auth',{username:'Alice',password:'123',action:'login',turnstile});
  assert.equal((await login('deny')).status,400);
  assert.equal((await login('pass')).status,200);
  assert.equal(attempts,2);
});

test('D1 actual and fallback put both fail: retain the estimate until the known actual is resubmitted',async t=>{
  const f=await fixture(t);
  assert.equal((await f.remove()).status,200);
  f.env.DB.hooks.beforeRun=q=>{ if (q.startsWith('UPDATE weekly_job SET payload')) throw Error('offline'); };
  f.hook((op,k,run)=>{
    if (op==='put' && k==='weekly_actual_'+receipt) throw Error('fallback offline');
    return run();
  });
  await assert.rejects(f.late(first),/fallback offline/);
  assert.equal(f.total(),17000);
  assert.equal(f.values.has('weekly_actual_'+receipt),false);
  assert.equal(f.sql.prepare('SELECT payload FROM weekly_job WHERE receipt=?').get(receipt).payload,null);
  f.hook(null);
  f.env.DB.hooks.beforeRun=null;
  await f.late(restarted);
  await f.late(second);
  assert.equal(f.total(),21000);
});
