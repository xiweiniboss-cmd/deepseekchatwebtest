import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import {reviewFor} from './frozen-account-fixture.mjs';
import worker, {CONVERSATION_TABLES} from '../_worker.js';
import { siteAssets } from './site-assets.mjs';
import { makeD1, seedAccount } from './d1-shim.mjs';
import { importInventory } from '../scripts/import-account-inventory.mjs';

function barrier() {
  const reached = Promise.withResolvers(), release = Promise.withResolvers();
  return { reached:reached.promise, resume:release.resolve, async pause(){ reached.resolve(); await release.promise; } };
}
function memoryKV() {
  const data = new Map(), stale = new Map(), hooks = {}, calls = {get:0,put:0,delete:0,list:0};
  return {
    data,stale,hooks,calls,
    size:() => [...data].reduce((n,[k,v]) => n+Buffer.byteLength(k)+Buffer.byteLength(v),0),
    async get(k) {
      calls.get++;
      await hooks.get?.(k);
      const read = name => stale.has(name) ? stale.get(name) : data.get(name) ?? null;
      return Array.isArray(k) ? new Map(k.map(n=>[n,read(n)])) : read(k);
    },
    async put(k,v) {
      calls.put++;
      await hooks.beforePut?.(k,v);
      data.set(k,v);
      await hooks.afterPut?.(k,v);
    },
    async delete(k) {
      calls.delete++;
      await hooks.beforeDelete?.(k);
      data.delete(k);
      await hooks.afterDelete?.(k);
    },
    async list({prefix}) {
      calls.list++;
      return {list_complete:true,keys:[...data.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name}))};
    }
  };
}
const hash = (name,password) => createHash('sha256').update('ds:'+name+':'+password).digest('hex');
function conversationSnapshot(db) {
  for (const query of CONVERSATION_TABLES) db.exec(query);
}
async function fixture() {
  const DB = makeD1(), kv = memoryKV(), env = {DB,FEEDBACK_KV:kv,ASSETS:siteAssets,FEEDBACK_ADMIN_KEY:'fixture'};
  const origin = 'https://local.test';
  let cookie = '';
  const pending = [];
  async function call(path,body,headers={},instance=worker) {
    return instance.fetch(new Request(origin+path,{
      method:body ? 'POST' : 'GET',headers:{origin,cookie,'content-type':'application/json',...headers},
      body:body ? JSON.stringify(body) : undefined
    }),env,{waitUntil:p=>pending.push(p)});
  }
  const admin = await call('/api/admin/login',{key:'fixture'});
  cookie = admin.headers.get('set-cookie').split(';')[0];
  const auth = (action,password,name='alice',dev='',instance) => call('/api/auth',{action,password,username:name},{'x-device-id':dev},instance);
  const account = (name='alice') => DB.sql.prepare("SELECT * FROM account_generation WHERE user_name=? AND state='active'").get(name);
  const del = (generation,name='alice') => call('/api/admin/delete-user',{user:name,generations:{[name]:generation}});
  const list = token => call('/api/convs',null,{authorization:'Bearer '+token});
  return {DB,kv,env,call,pending,auth,account,del,list};
}

for (const action of ['login','register']) {
  test(action+' issues only for the verified generation, including a committed session write',async()=>{
    const f = await fixture(), b = barrier();
    if (action==='login') assert.equal((await f.auth('register','123')).status,200);
    let written;
    f.kv.hooks.afterPut = async (k) => {
      if (k.startsWith('sess4_') && !written) { written=k.slice(6); await b.pause(); }
    };
    const waiting = f.auth(action,'123','alice','oldDevice');
    await b.reached;
    const old = f.account();
    assert.equal((await f.del(old.generation)).status,200);
    const next = await (await f.auth('register','456','alice','newDevice')).json();
    b.resume();
    assert.ok([401,503].includes((await waiting).status));
    assert.equal((await f.list(written)).status,401);
    assert.equal((await f.list(next.token)).status,200);
    assert.equal(f.account().device,'newDevice');
  });
}

test('D1 credential change invalidates an in-flight login with stale KV and its written token',async()=>{
  const f=await fixture(), b=barrier();
  await f.auth('register','123');
  const a=f.account(),key='credential:alice:'+a.generation;
  let issued;
  f.kv.hooks.afterPut=async k=>{ if(k.startsWith('sess4_')) { issued=k.slice(6); await b.pause(); } };
  const job=f.auth('login','123');
  await b.reached;
  assert.throws(()=>f.DB.sql.prepare("UPDATE account_generation SET pass_hash='changed'").run());
  f.DB.sql.prepare("UPDATE account_generation SET pass_hash=?,epoch='replacement'").run(hash('alice','456'));
  f.kv.stale.set(key,f.kv.data.get(key));
  f.kv.data.set(key,JSON.stringify({g:a.generation,ph:hash('alice','456'),sg:'replacement'}));
  b.resume();
  assert.ok([401,503].includes((await job).status));
  assert.ok([401,503].includes((await f.list(issued)).status));
  for (const raw of [null,'{}','{','[]',JSON.stringify({g:123,ph:'x'})]) {
    f.kv.stale.set(key,raw);
    assert.equal((await f.auth('login','456')).status,503);
  }
  f.kv.stale.clear();
  assert.equal((await f.auth('login','456')).status,200);
});

test('late device SQL is scoped to the originally verified generation',async()=>{
  const f=await fixture(), b=barrier();
  await f.auth('register','123');
  f.DB.hooks.beforeRun=async(q,args)=>{if(q.includes('SET device=') && args[0]==='old') await b.pause();};
  const job=f.auth('login','123','alice','old');
  await b.reached;
  await f.del(f.account().generation);
  await f.auth('register','456','alice','fresh');
  b.resume();
  assert.ok([401,503].includes((await job).status));
  assert.equal(f.account().device,'fresh');
});

test('legacy inventory cleanup resumes after partial commit across replacement and stale user reads',async()=>{
  const f=await fixture(), b=barrier(), ph=hash('alice','123');
  const values={user_alice:JSON.stringify({ph}),tokens_alice:JSON.stringify({p:100,c:10}),
    hist_alice:'[]',convs_alice:'[]',conv_alice_abcde:JSON.stringify([{role:'user',content:'fixture'}]),pend_alice_1:JSON.stringify({c6:7,t:1,g:'g0'})};
  f.DB.sql.exec('DELETE FROM account_inventory');
  conversationSnapshot(f.DB.sql);
  const account={name:'alice',generation:'legacy',epoch:'',passHash:ph};
  const history=[{name:'alice',generation:'legacy',id:'abcde',bodyKey:'conv_alice_abcde',t:1,
    deleted:false,quarantined:false,version:0,sha256:createHash('sha256').update(values.conv_alice_abcde).digest('hex')}];
  importInventory(f.DB.sql,{accounts:[account],values},reviewFor(f.DB.sql,account,values,history,{pendingCount:1,pendingMicros:7}));
  for(const [k,v] of Object.entries(values)) f.kv.data.set(k,v);
  const old=await (await f.auth('login','123')).json();
  assert.equal((await f.list(old.token)).status,200);
  f.kv.hooks.beforeDelete=async k=>{if(k==='convs_alice') await b.pause();};
  const cleanup=f.del('legacy');
  await b.reached;
  f.kv.stale.set('user_alice',values.user_alice);
  const next=await (await f.auth('register','456')).json();
  f.kv.hooks.afterDelete=k=>{if(k==='hist_alice') throw Error('lost delete confirmation');};
  b.resume();
  assert.equal((await cleanup).status,503);
  const report=await (await f.call('/api/admin/users')).json();
  assert.deepEqual(report.cleaning,[{user:'alice',generation:'legacy'}]);
  assert.equal(report.deleted.n,1);
  assert.equal((await f.list(old.token)).status,401);
  delete f.kv.hooks.afterDelete;
  for(let i=0;i<2;i++) assert.equal((await f.del('legacy')).status,200);
  assert.equal((await f.list(next.token)).status,200);
  assert.equal(f.DB.sql.prepare('SELECT count(*) n FROM account_cleanup_key').get().n,0);
  assert.deepEqual((await (await f.call('/api/admin/users')).json()).deleted,report.deleted);
});

test('batch retirement reports individual commits and safe retries after D1 failure',async()=>{
  const f=await fixture();
  for(const n of ['alice','betty']) await f.auth('register','123',n);
  const generations={alice:f.account().generation,betty:f.account('betty').generation};
  const batch=()=>f.call('/api/admin/delete-user',{users:Object.keys(generations),generations});
  f.DB.hooks.beforeRun=(q,args)=>{if(q.includes("SET state='cleaning'") && args.includes('betty')) throw Error('unavailable');};
  const r=await batch();
  assert.equal(r.status,207);
  assert.deepEqual((await r.json()).results.map(x=>x.ok),[true,false]);
  assert.ok(f.account('betty'));
  delete f.DB.hooks.beforeRun;
  await f.auth('register','456');
  assert.equal((await batch()).status,200);
  assert.equal((await batch()).status,200);
  const report=await (await f.call('/api/admin/users')).json();
  assert.equal(report.deleted.n,2);
  assert.equal(report.users.length,1);
});

test('distinct isolates contend over a held registration while login and old cleanup run',async()=>{
  const f=await fixture(), b=barrier();
  const source=await readFile(new URL('../_worker.js',import.meta.url));
  const other=(await import('data:text/javascript;base64,'+source.toString('base64'))).default;
  await f.auth('register','123');
  const old=f.account().generation;
  await f.del(old);
  f.kv.hooks.beforePut=async k=>{if(k.startsWith('credential:')) await b.pause();};
  const job=f.auth('register','456');
  await b.reached;
  assert.equal((await f.auth('register','789','alice','',other)).status,503);
  assert.equal((await f.auth('login','123','alice','',other)).status,400);
  assert.equal((await f.del(old)).status,200);
  b.resume();
  assert.equal((await job).status,200);
  assert.equal((await f.auth('login','456','alice','',other)).status,200);
});

const sendChat = (f,token,websearch) => f.call('/api/chat',
  {websearch,messages:[{role:'user',content:'hello'}]}, {authorization:'Bearer '+token});
const chatReply = () => new Response(
  'data: {"usage":{"prompt_tokens":30,"completion_tokens":9,"total_tokens":39}}\n\ndata: [DONE]\n\n');

for (const websearch of [false,true]) {
  test((websearch?'search':'chat')+' rejects an account retired between authentication and first reservation',async t=>{
    const f=await fixture(), b=barrier(), {sql,hooks}=f.DB;
    f.env.DEEPSEEK_API_KEY='local-fixture';
    const old=await (await f.auth('register','123')).json(), generation=f.account().generation;
    const upstream=t.mock.method(globalThis,'fetch',async url=>
      url.endsWith('/tools/search') ? Response.json({results:[]}) : chatReply());
    hooks.beforeRun=q=>{if(q.includes('INSERT INTO account_charge')) return b.pause();};
    t.after(b.resume);
    const job=sendChat(f,old.token,websearch);
    await b.reached;
    assert.equal((await f.call('/api/user/delete',{confirmation:'DELETE MY ACCOUNT',expectedUsername:'alice'},
      {authorization:'Bearer '+old.token})).status,200);
    const next=await (await f.auth('register','456')).json();
    assert.notEqual(f.account().generation,generation);
    delete hooks.beforeRun;
    b.resume();
    const denied=await job;
    await denied.text(); await Promise.all(f.pending);
    const charges=()=>sql.prepare('SELECT generation FROM account_charge').all().map(r=>r.generation);
    assert.deepEqual({status:denied.status,receipts:charges().length,calls:upstream.mock.callCount()},
      {status:401,receipts:0,calls:0});
    // A tombstone with the same generation under a different name must not block the new account.
    sql.prepare("INSERT INTO conv_retired_generation VALUES('betty',?,0)").run(f.account().generation);
    const allowed=await sendChat(f,next.token,websearch);
    assert.equal(allowed.status,200);
    await allowed.text(); await Promise.all(f.pending);
    assert.deepEqual(charges(),[f.account().generation]);
    assert.equal(upstream.mock.callCount(),websearch?2:1);
  });
}

for (const [g,state,tombstone] of [
  ['gen','missing'],['gen','cleaning'],['gen','retired'],
  ['gen','active','gen'],['legacy','active','g0'],['g0','active','legacy']
]) {
  test(`first reservation rejects ${g} with ${tombstone ? tombstone+' tombstone' : state+' state alone'}`,async t=>{
    const f=await fixture(), {sql,hooks}=f.DB;
    f.env.DEEPSEEK_API_KEY='local-fixture';
    seedAccount(sql,'alice',{g},{verified:true});
    seedAccount(sql,'betty',{g},{verified:true});
    f.kv.data.set('user_alice',JSON.stringify({g,ph:'fixture'}));
    f.kv.data.set('sess4_test',JSON.stringify({u:'alice',g,sg:''}));
    const upstream=t.mock.method(globalThis,'fetch',chatReply);
    let reached=false;
    hooks.beforeRun=q=>{
      if(!q.includes('INSERT INTO account_charge')) return;
      reached=true;
      if(tombstone) sql.prepare("INSERT INTO conv_retired_generation VALUES('alice',?,0)").run(tombstone);
      else if(state==='missing') sql.exec("DELETE FROM account_generation WHERE user_name='alice'");
      else sql.prepare("UPDATE account_generation SET state=? WHERE user_name='alice'").run(state);
    };
    const response=await sendChat(f,'test',false);
    await response.text(); await Promise.all(f.pending);
    assert.ok(reached);
    assert.equal(response.status,401);
    assert.equal(sql.prepare('SELECT count(*) n FROM account_charge').get().n,0);
    assert.equal(upstream.mock.callCount(),0);
  });
}

test('admitted search settles once on the retired generation across Beijing Monday despite lost acknowledgement',async t=>{
  const monday=Date.parse('2027-01-04T00:00:00+08:00');
  let now=monday-1, attempts=0;
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(), b=barrier(), {sql,hooks}=f.DB;
  f.env.DEEPSEEK_API_KEY='local-fixture';
  const old=await (await f.auth('register','123')).json(), generation=f.account().generation;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/tools/search')) return Response.json({results:[]});
    await b.pause();
    return chatReply();
  });
  t.after(b.resume);
  const job=sendChat(f,old.token,true);
  await b.reached;
  assert.equal(sql.prepare('SELECT status FROM account_charge').get().status,'pending');
  assert.equal((await f.del(generation)).status,200);
  const next=await (await f.auth('register','456')).json();
  now=monday;
  hooks.beforeRun=(q,args)=>{
    if(q.includes("UPDATE account_charge SET micros=?,searched=?") && ++attempts===1) {
      sql.prepare(q).run(...args);
      throw Error('commit succeeded, reply lost');
    }
  };
  b.resume();
  const response=await job;
  assert.equal(response.status,200);
  await response.text(); await Promise.all(f.pending);
  assert.equal(attempts,2);
  assert.deepEqual(sql.prepare('SELECT generation,started,status,micros,searched FROM account_charge').all().map(r=>({...r})),
    [{generation,started:monday-1,status:'actual',micros:5066,searched:1}]);
  const retired=sql.prepare('SELECT * FROM account_generation WHERE generation=?').get(generation);
  assert.deepEqual([retired.state,retired.amount,retired.searches,retired.estimated],['retired',5066,1,0]);
  assert.equal(f.account().amount,0);
  const balance=await (await f.call('/api/user/balance',null,{authorization:'Bearer '+next.token})).json();
  assert.equal(balance.balanceMicros,1000000);
});

test('stream and precharge settle on the retired account after replacement',async t=>{
  const f=await fixture(), b=barrier();
  f.env.DEEPSEEK_API_KEY='local-fixture';
  const old=await (await f.auth('register','123')).json();
  const generation=f.account().generation;
  t.mock.method(globalThis,'fetch',async()=>{await b.pause();return new Response(
    'data: {"usage":{"prompt_tokens":30,"completion_tokens":9,"total_tokens":39}}\n\ndata: [DONE]\n\n');});
  const job=f.call('/api/chat',{messages:[{role:'user',content:'hello'}]}, {authorization:'Bearer '+old.token});
  await b.reached;
  const bill=()=>f.DB.sql.prepare('SELECT * FROM account_charge').get();
  assert.equal(bill().status,'pending');
  f.DB.sql.exec('UPDATE account_charge SET started=0');
  await f.del(generation);
  const next=await (await f.auth('register','456')).json();
  assert.equal((await f.call('/api/admin/reconcile',{})).status,200);
  assert.equal(bill().status,'estimated');
  b.resume();
  const r=await job;
  assert.equal(r.status,200);
  await r.text(); await Promise.all(f.pending);
  assert.equal(bill().status,'actual');
  assert.equal(bill().generation,generation);
  assert.equal(bill().input_tokens,30);
  const updated=await (await f.call('/api/admin/users')).json();
  assert.equal(updated.users[0].cost,0);
  assert.equal(updated.users[0].model,'');
  assert.equal(updated.deleted.cost,bill().micros/1e6);
  const headers={authorization:'Bearer '+next.token};
  const prior=f.kv.calls.list;
  assert.equal((await f.call('/api/conv',{id:'abcde',messages:[{role:'user',content:'hello'}]},headers)).status,200);
  assert.equal((await f.call('/api/conv?id=abcde',null,headers)).status,200);
  assert.equal((await f.list(next.token)).status,200);
  assert.equal(f.kv.calls.list,prior);
  console.log('lifecycle workload',f.kv.calls,'KV bytes',f.kv.size());
});

test('unsealed inventory, D1 outages and ambiguous account writes fail closed',async()=>{
  const f=await fixture();
  f.DB.sql.exec('DELETE FROM account_inventory');
  conversationSnapshot(f.DB.sql);
  assert.equal((await f.auth('register','123')).status,503);
  f.DB.sql.exec('INSERT INTO account_inventory(id) VALUES (1)');
  f.kv.hooks.afterPut=k=>{if(k.startsWith('credential:')) throw Error('write committed, reply lost');};
  assert.equal((await f.auth('register','123')).status,503);
  assert.equal(f.account(),undefined);
  delete f.kv.hooks.afterPut;
  assert.equal((await f.auth('register','456')).status,503);
  assert.equal((await f.auth('register','123')).status,200);
  f.DB.hooks.beforeRun=q=>{if(q.includes('FROM account_inventory')) throw Error('unavailable');};
  assert.equal((await f.auth('login','123')).status,503);
});

test('inventory reconciles the roster before sealing and rolls back uncertain billing',()=>{
  const db=new DatabaseSync(':memory:');
  const a={name:'alice',generation:'g0',epoch:'',passHash:hash('alice','123')};
  const values={user_alice:JSON.stringify({ph:a.passHash,g:'g0'})};
  assert.throws(()=>importInventory(db,{accounts:[],values}),/Roster/);
  assert.throws(()=>importInventory(db,{accounts:[a],values}),/snapshot/);
  conversationSnapshot(db);
  const invalid={...values,pend_alice_1:'{}'};
  assert.throws(()=>importInventory(db,{accounts:[a],values:invalid},reviewFor(db,a,invalid,[])),/reconciliation/);
  importInventory(db,{accounts:[a],values},reviewFor(db,a,values,[]));
  assert.equal(db.prepare('SELECT count(*) n FROM account_inventory').get().n,1);
  db.close();
});

test('registration retired before session storage never returns a usable token',async()=>{
  const f=await fixture(), b=barrier();
  let issued;
  f.kv.hooks.beforePut=async k=>{ if(k.startsWith('sess4_')) { issued=k.slice(6); await b.pause(); } };
  const registration=f.auth('register','123');
  await b.reached;
  assert.equal((await f.del(f.account().generation)).status,200);
  b.resume();
  assert.ok([401,503].includes((await registration).status));
  assert.equal((await f.list(issued)).status,401);
});

test('in-flight legacy index read and body GC cannot touch a replacement using the same conversation id',async()=>{
  const f=await fixture(), migrate=barrier(), gc=barrier(), ph=hash('alice','123');
  f.DB.sql.exec('DELETE FROM account_inventory');
  conversationSnapshot(f.DB.sql);
  const id='abcde',values={user_alice:JSON.stringify({ph}),convs_alice:JSON.stringify([{id,title:'old',t:1}]),
    conv_alice_abcde:JSON.stringify([{role:'user',content:'legacy',t:1}])};
  const account={name:'alice',generation:'legacy',epoch:'',passHash:ph};
  const history=[{name:'alice',generation:'legacy',id:'abcde',bodyKey:'conv_alice_abcde',t:1,
    deleted:false,quarantined:false,version:0,sha256:createHash('sha256').update(values.conv_alice_abcde).digest('hex')}];
  importInventory(f.DB.sql,{accounts:[account],values},reviewFor(f.DB.sql,account,values,history));
  for(const [k,v] of Object.entries(values)) f.kv.data.set(k,v);
  const old=await (await f.auth('login','123')).json();
  let paused=false;
  f.DB.hooks.beforeRun=async query=>{if(!paused && query.includes('conv_id AS id')){ paused=true; await migrate.pause(); }};
  const oldList=f.list(old.token);
  await migrate.reached;
  await f.del('legacy');
  const next=await (await f.auth('register','456')).json();
  const headers={authorization:'Bearer '+next.token};
  const save=(content,baseVersion)=>f.call('/api/conv',{id,baseVersion,messages:[{role:'user',content}]},headers);
  // Old GC row is already beyond its grace period at the start of this save.
  const oldBody='convb_alice_legacy_abcde_old';
  f.kv.data.set(oldBody,'[]');
  f.DB.sql.prepare("INSERT INTO conv_body_gc VALUES (?,0,'account-retired')").run(oldBody);
  f.kv.hooks.beforeDelete=async k=>{if(k===oldBody) await gc.pause();};
  const saving=save('replacement',0);
  await gc.reached;
  f.kv.stale.set('convs_alice',values.convs_alice);
  f.kv.stale.set('conv_alice_abcde',values.conv_alice_abcde);
  migrate.resume();
  await oldList;
  gc.resume();
  assert.equal((await saving).status,200);
  const got=await (await f.call('/api/conv?id='+id,null,headers)).json();
  assert.equal(got.messages[0].content,'replacement');
  assert.ok(!f.kv.data.has(oldBody));
  assert.equal(f.DB.sql.prepare("SELECT count(*) n FROM conv_index WHERE generation='legacy' AND deleted=0").get().n,0);
});

test('cutover revokes every pre-upgrade token, including one carrying the current epoch',async()=>{
  const f=await fixture();
  const next=await (await f.auth('register','123')).json();
  f.kv.data.set('sess_preupgrade',f.kv.data.get('sess4_'+next.token));
  assert.equal((await f.list('preupgrade')).status,401);
  assert.equal((await f.list(next.token)).status,200);
});
