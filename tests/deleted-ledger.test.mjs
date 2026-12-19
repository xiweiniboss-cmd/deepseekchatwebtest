import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeD1} from './d1-shim.mjs';

const source=readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
const load=n=>import('data:text/javascript;base64,'+Buffer.from(source+
  '\nexport {ensureConvDb, deleteAccounts, storeActual, projectWeekly, finishWeekly, recoverWeekly, foldRetired, settlePending};').toString('base64')+'#'+n);
const workers=await Promise.all(Array.from({length:16},(_,i)=>load(i)));
const [a,b]=workers;
const start=Date.parse('2027-01-03T23:59:59+08:00');
const price=(costMicros,estimate=1000)=>({charge:{costMicros},estimate,hasUsage:false,searched:false});
const key=u=>'pend_'+u+'_w-test';
async function fixture(t,base=55) {
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const db=makeD1(), {sql}=db;
  t.after(()=>sql.close());
  const data=new Map([['cost_deleted',JSON.stringify({c6:base,n:1})]]);
  const kv={
    get:async k=>Array.isArray(k)?new Map(k.map(i=>[i,data.get(i)??null])):data.get(k)??null,
    async put(k,v){assert.notEqual(k,'cost_deleted');data.set(k,v);},
    async delete(k){data.delete(k);},
    async list({prefix,limit=1000}){
      const keys=[...data.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name}));
      return {keys:keys.slice(0,limit),list_complete:keys.length<=limit};
    }
  };
  const env={DB:db,FEEDBACK_KV:kv,FEEDBACK_ADMIN_KEY:'fixture'};
  await a.ensureConvDb(db);
  function seed(u,g='g',pending=true) {
    data.set('user_'+u,JSON.stringify({g}));
    if (pending) data.set(key(u),JSON.stringify({g,c6:1000,t:start}));
    sql.prepare("INSERT INTO chat_weekly_receipt VALUES(?,?,?,?,1000,'pending')").run(u,g,start,key(u));
  }
  async function retire(u,w=a,g='g') {
    const r=await w.deleteAccounts(env,[u],{username:u,generation:g});
    assert.equal(r.status,200,await r.text());
  }
  function total(){return sql.prepare('SELECT * FROM deleted_total').get()?.c6;}
  function job(u){return sql.prepare('SELECT * FROM weekly_job WHERE receipt=?').get(key(u));}
  function entry(u){return sql.prepare('SELECT * FROM deleted_entry WHERE receipt=?').get(key(u));}
  async function admin(route='users') {
    const origin='https://local.test';
    const headers={origin,'content-type':'application/json'};
    const login=await a.default.fetch(new Request(origin+'/api/admin/login',{method:'POST',headers,body:'{"key":"fixture"}'}),env);
    headers.cookie=login.headers.get('set-cookie').split(';')[0];
    return a.default.fetch(new Request(origin+'/api/admin/'+route,{headers,method:route==='users'?'GET':'POST'}),env);
  }
  return {db,sql,env,kv,data,seed,retire,total,job,entry,admin,advance:ms=>now+=ms};
}

for (const actual of [0,400,1000,1700]) test('retirement replaces 1000 with '+actual+' micros only once',async t=>{
  const {seed,retire,total,env,data,entry,job,advance,admin}=await fixture(t);
  seed('alice');await retire('alice');
  assert.equal(total(),1055);
  assert.equal(entry('alice').actual,null);
  data.set('user_alice','{"g":"new"}');
  data.set('tokens_alice','{"g":"new","v2":{"c6":99}}');
  data.delete('udel_alice_g');
  advance(32*86400000);
  for (const w of [b,a,b]) await w.finishWeekly(env,key('alice'),price(actual),{});
  assert.equal(total(),55+actual);
  assert.equal(job('alice'),undefined);
  assert.equal(entry('alice').actual,actual);
  assert.equal(entry('alice').estimate,1000);
  assert.equal((await (await admin()).json()).deleted.cost,(55+actual)/1e6);
  assert.equal(JSON.parse(data.get('tokens_alice')).v2.c6,99);
});

test('legacy retirement p supplies a prepaid estimate, including zero actual',async t=>{
  const {data,env,seed,total,entry}=await fixture(t,1055);
  seed('alice');
  data.delete('user_alice');
  data.set('udel_alice_g',JSON.stringify({p:[key('alice')],s:[]}));
  await b.finishWeekly(env,key('alice'),price(0),{});
  assert.equal(total(),55);
  assert.equal(entry('alice').included,1000);
  assert.equal(entry('alice').actual,0);
});

test('two isolates read the same historical 100, add 400 and 700 atomically',async t=>{
  const {data,env,seed,total,sql}=await fixture(t,100);
  await Promise.all(['amy','ben'].map(async (u,i)=>{
    seed(u);
    data.delete('user_'+u);
    data.set('udel_'+u+'_g','{"p":[],"s":[]}');
    await workers[i].finishWeekly(env,key(u),price(i?700:400),{});
  }));
  assert.equal(total(),1200);
  assert.equal(sql.prepare('SELECT count(*) n FROM deleted_entry').get().n,2);
  assert.equal(sql.prepare('SELECT count(*) n FROM weekly_job').get().n,0);
});

test('16 independent workers retire, promote and replay against stale KV',async t=>{
  const {seed,retire,env,total,sql,kv,advance,data}=await fixture(t,100);
  const names=workers.map((_,i)=>String.fromCharCode(97+i));
  for (const u of names) {
    seed(u);
    data.set('tokens_'+u,'{"g":"g","v2":{"c6":10}}');
  }
  await Promise.all(names.map((u,i)=>retire(u,workers[i])));
  assert.equal(total(),100+16*1010);
  const get=kv.get;
  kv.get=async k=>k==='cost_deleted'?'{"c6":0,"n":0}':k.startsWith('user_')?'{"g":"g"}':k.startsWith('udel_')?null:get(k);
  advance(3600001);
  await Promise.all(names.map((u,i)=>workers[i].projectWeekly(env,key(u),{})));
  assert.equal(total(),100+16*1010);
  await Promise.all(names.flatMap((u,i)=>[workers[i],workers[(i+1)%16]].map(w=>w.finishWeekly(env,key(u),price(i*150),{}))));
  assert.equal(total(),100+16*10+120*150);
  assert.equal(sql.prepare('SELECT n FROM deleted_total').get().n,17);
  assert.deepEqual(sql.prepare("SELECT receipt FROM deleted_entry WHERE source='pending' ORDER BY receipt").all().map(r=>r.receipt),names.map(key));
  assert.equal(sql.prepare('SELECT count(*) n FROM weekly_job').get().n,0);
  assert.ok(![...data.keys()].some(k=>k.startsWith('tokens_')));
});

test('promotion before retirement transfers st and an already settled pp is never charged twice',async t=>{
  const {seed,retire,env,total,advance,entry,data}=await fixture(t);
  seed('amy');seed('ben');
  await a.finishWeekly(env,key('ben'),price(250),{});
  advance(3600001);
  await b.recoverWeekly(env,{});
  data.set(key('ben'),JSON.stringify({g:'g',c6:1000,t:start}));
  await retire('amy');await retire('ben');
  assert.equal(total(),1305);
  assert.equal(entry('ben').actual,250);
  await a.finishWeekly(env,key('amy'),price(0),{});
  assert.equal(total(),305);
});

for (const failure of ['abort','lost response','lease','cleanup']) test('durable replay after '+failure,async t=>{
  const {env,db,kv,data,seed,retire,advance,job,total,entry}=await fixture(t);
  seed('amy');await retire('amy');
  data.set(key('amy'),'pending recovery');
  const prepare=db.prepare,del=kv.delete;
  db.prepare=(q,...args)=>{
    const stmt=prepare(q,...args);
    if (!q.includes('INSERT INTO deleted_entry')) return stmt;
    return {bind(...values){return {async run(){
      if (failure==='abort') throw Error('D1 write failure');
      if (failure==='lease') {
        advance(60001);
        db.sql.exec("UPDATE weekly_writer SET holder='other',expires=0");
      }
      const response=await stmt.bind(...values).run();
      if (failure==='lost response') throw Error('ack lost');
      return response;
    }};}};
  };
  if (failure==='cleanup') kv.delete=async()=>{throw Error('KV delete failure');};
  await a.finishWeekly(env,key('amy'),price(0),{}).catch(()=>{});
  assert.ok(job('amy').payload);
  assert.equal(job('amy').applied,failure==='cleanup'?1:0);
  assert.equal(data.has(key('amy')),true);
  assert.equal(total(),['abort','lease'].includes(failure)?1055:55);
  db.prepare=prepare;kv.delete=del;
  advance(60001);
  for (const w of [b,a,b]) await w.recoverWeekly(env,{});
  assert.equal(total(),55);
  assert.equal(entry('amy').actual,0);
  assert.equal(job('amy'),undefined);
  assert.equal(data.has(key('amy')),false);
});

test('retirement D1 rollback and lost acknowledgement preserve recovery keys',async t=>{
  const {env,seed,retire,db,sql,data,total}=await fixture(t);
  seed('amy');
  const batch=db.batch;
  db.batch=ss=>batch([...ss,db.prepare('INSERT INTO missing VALUES(1)')]);
  await assert.rejects(retire('amy'));
  assert.equal(total(),55);
  assert.equal(sql.prepare('SELECT count(*) n FROM conv_retired_generation').get().n,0);
  db.batch=async ss=>{await batch(ss);throw Error('lost confirmation');};
  await assert.rejects(retire('amy'));
  assert.equal(total(),1055);
  assert.ok(data.has(key('amy')) && data.has('user_amy'));
  db.batch=batch;
  await b.deleteAccounts(env,['amy']);
  await a.finishWeekly(env,key('amy'),price(0),{});
  assert.equal(total(),55);
  assert.equal(data.has(key('amy')),false);
});

test('failed retirement marker, mismatched token revision and an active writer block cleanup',async t=>{
  const {seed,retire,db,data,kv,total}=await fixture(t);
  seed('amy');
  const put=kv.put;
  kv.put=async()=>{throw Error('KV write failed');};
  await assert.rejects(retire('amy'));
  kv.put=put;
  db.sql.exec("INSERT INTO weekly_writer VALUES('amy/g','other',0,'v3',NULL)");
  await assert.rejects(retire('amy'));
  data.set('tokens_amy','{"weeklyRevision":"v3","g":"g","v2":{"c6":12}}');
  db.sql.exec("UPDATE weekly_writer SET inflight='active',expires=9999999999999");
  await assert.rejects(retire('amy'));
  assert.ok(data.has('user_amy') && data.has(key('amy')));
  assert.equal(total(),55);
});

test('invalid micros, conflicting ownership or a refund exceeding the total is never acknowledged',async t=>{
  const {db,env,seed,retire,job,total,data}=await fixture(t);
  seed('amy');await retire('amy');
  for (const p of [price(-1),price(1.1),price(2**53),price(1,999),price(1,-1)])
    await assert.rejects(a.storeActual(db,key('amy'),JSON.stringify(p)));
  assert.equal(job('amy').payload,null);
  db.sql.exec("UPDATE deleted_entry SET generation='other' WHERE source='pending'");
  await b.finishWeekly(env,key('amy'),price(0),{});
  assert.equal(job('amy').applied,0);
  assert.equal(total(),1055);
  seed('ben');data.delete('user_ben');
  data.set('udel_ben_g',JSON.stringify({p:[key('ben')],s:[]}));
  db.sql.exec('UPDATE deleted_total SET c6=10');
  await assert.rejects(a.finishWeekly(env,key('ben'),price(0),{}));
  assert.equal(job('ben').applied,0);
  assert.equal(total(),10);
});

test('legacy residual fold is signed, idempotent and only cleans up after confirmation',async t=>{
  const {kv,env,data,total,admin}=await fixture(t,1055);
  const raw=JSON.stringify({g:'g',v2:{c6:0,pp:{pend_amy_old:{c:1000,actual:0,started:start}}}});
  data.set('tokens_amy',raw);
  data.set('udel_amy_g','{"p":["pend_amy_old"],"s":[]}');
  const del=kv.delete;
  kv.delete=async()=>{throw Error('delete failed');};
  assert.equal((await (await admin('reconcile')).json()).deferred,1);
  assert.equal(total(),55);
  assert.ok(data.has('tokens_amy'));
  kv.delete=del;
  assert.equal((await (await admin('reconcile')).json()).merged,1);
  assert.equal(total(),55);
  assert.ok(!data.has('tokens_amy'));
});

test('a stale estimated writer resuming after another isolate settles cannot change the actual',async t=>{
  const {db,env,seed,retire,advance,entry,total,job}=await fixture(t);
  seed('amy');await retire('amy');advance(3600001);
  const paused=Promise.withResolvers(), resume=Promise.withResolvers();
  db.hooks.beforeRun=async q=>{
    if (!q.includes('INSERT INTO deleted_entry')) return;
    db.hooks.beforeRun=null;
    paused.resolve();
    await resume.promise;
  };
  const stuck=a.projectWeekly(env,key('amy'),{});
  await paused.promise;
  advance(60001);
  await b.finishWeekly(env,key('amy'),price(0),{});
  resume.resolve();
  assert.equal(await stuck,false);
  assert.equal(entry('amy').actual,0);
  assert.equal(total(),55);
  assert.equal(job('amy'),undefined);
});

test('a settlement winning between snapshot and retirement forces a fresh retirement snapshot',async t=>{
  const {env,seed,retire,kv,data,total,entry}=await fixture(t);
  seed('amy');
  const put=kv.put;
  kv.put=async(k,v)=>{
    await put(k,v);
    if (k==='udel_amy_g') await b.finishWeekly(env,key('amy'),price(400),{});
  };
  await assert.rejects(retire('amy'),/unconfirmed retirement/);
  assert.ok(data.has('user_amy'));
  assert.equal(total(),55);
  kv.put=put;
  await retire('amy');
  assert.equal(total(),455);
  assert.equal(entry('amy').actual,400);
});

test('stale pending metadata, missing KV reservation and an immutable fallback after D1 commit',async t=>{
  const {env,seed,retire,kv,data,total,entry,admin}=await fixture(t);
  seed('amy');
  data.set(key('amy'),JSON.stringify({t:start,c6:900,g:'g'}));
  await assert.rejects(retire('amy'),/unverified pending/);
  data.delete(key('amy'));
  await retire('amy');
  assert.equal(total(),55);
  const p=price(400);
  await b.finishWeekly(env,key('amy'),p,{});
  data.set('weekly_actual_'+key('amy'),JSON.stringify(p));
  await a.recoverWeekly(env,{});
  assert.equal(data.has('weekly_actual_'+key('amy')),false);
  assert.equal(entry('amy').source,'late');
  assert.equal(total(),455);
  data.set('user_amy','{"g":"g"}');
  data.set('tokens_amy','{"g":"g","v2":{"c6":400}}');
  const get=kv.get;
  kv.get=k=>k==='cost_deleted'?'{"c6":0,"n":0}':get(k);
  const body=await (await admin()).json();
  assert.deepEqual(body.users,[]);
  assert.equal(body.deleted.cost,455/1e6);
});

test('legacy pending, repeated reconciliation, invalid metadata and g0 isolation',async t=>{
  const {seed,retire,env,admin,advance,total,data,entry}=await fixture(t);
  seed('amy','legacy');
  data.set('user_amy','{}');
  await retire('amy',a,'legacy');
  await b.finishWeekly(env,key('amy'),price(0),{});
  assert.equal(entry('amy').generation,'legacy');
  data.set('pend_amy_old',JSON.stringify({g:'g0',c6:1000,t:start}));
  data.set('pend_amy_invalid',JSON.stringify({g:'g0',c6:-1,t:start}));
  data.set('user_amy','{"g":"new"}');
  advance(3600001);
  for (let i=0;i<2;i++) {
    data.set('pend_amy_old',JSON.stringify({g:'g0',c6:1000,t:start}));
    const body=await (await admin('reconcile')).json();
    assert.equal(body.deferred,1);
    assert.equal(total(),1055);
    assert.equal(data.has('pend_amy_old'),false);
    assert.equal(data.has('pend_amy_invalid'),true);
    assert.equal(data.has('tokens_amy'),false);
  }
});
