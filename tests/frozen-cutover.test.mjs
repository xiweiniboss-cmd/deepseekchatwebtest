import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeD1} from './d1-shim.mjs';
import {importInventory} from '../scripts/import-account-inventory.mjs';
import {digest,tableDigest} from '../scripts/frozen-history.mjs';

const source = readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
const load = id=>import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {ensureConvDb,takeConvListBudget};').toString('base64')+'#'+id);
const main = await load('schema');
const ph = 'a'.repeat(64);
const messages = JSON.stringify([{role:'user',content:'模拟消息'}]);
async function fixture(size=1) {
  const db = makeD1();
  await main.ensureConvDb(db);
  db.sql.exec('DELETE FROM account_inventory');
  const accounts=[], values={}, review={billing:{},keys:{},owners:{},tables:{},history:[],deletedCount:20,deletedMicros:5300};
  function put(key,value,g='legacy') {
    values[key]=value;
    review.keys[key]=digest(value);
    review.owners[key]=g;
  }
  put('cost_deleted',JSON.stringify({n:20,c6:5300}));
  for (let i=0;i<20;i++)
    db.sql.prepare('INSERT INTO conv_retired_generation VALUES(?,?,?)').run('old'+String.fromCharCode(97+i),'retired',1);
  for (let i=0;i<size;i++) {
    const name='u'+String.fromCharCode(97+Math.floor(i/26),97+i%26);
    review.billing[name]={settled:100,baseMicros:200,pendingCount:2,pendingMicros:4};
    accounts.push({name,generation:'legacy',epoch:'',passHash:ph});
    put('user_'+name,JSON.stringify({ph}));
    const st={};
    for(let n=0;n<100;n++) st['pend_'+name+'_s'+n]={t:1,c:2};
    put('tokens_'+name,JSON.stringify({v2:{c6:200,st}}));
    for(const suffix of ['s0','a','b']) put('pend_'+name+'_'+suffix,JSON.stringify({g:'g0',c6:2,t:1}));
    const summary=[];
    for(let n=0;n<=50;n++) {
      const deleted=n===50, id=n===0?'legacyhist':'entry'+n;
      const bodyKey=n===0?'hist_'+name:'conv_'+name+'_'+id;
      put(bodyKey,messages);
      summary.push({id,t:n});
      if(deleted) put('convdel_'+name+'_'+id,'1');
      review.history.push({name,id,generation:'legacy',version:0,bodyKey,t:n,deleted,quarantined:false,sha256:digest(messages)});
    }
    put('convs_'+name,JSON.stringify(summary));
  }
  review.accountsSha256=digest(JSON.stringify(accounts));
  function freezeD1() {
    for(const table of ['conv_index','conv_migration','conv_body_gc','conv_retired_generation','conv_legacy_claim'])
      review.tables[table]=tableDigest(db.sql,table);
  }
  freezeD1();
  return {db,review,accounts,values,put,freezeD1,run:()=>importInventory(db.sql,{accounts,values},review)};
}

test('cutover requires approved inputs and rolls back every uncertain row',async()=>{
  for(const change of [
    f=>delete f.values.hist_uaa,
    f=>f.put('hist_uaa','[bad'),
    f=>f.review.history.splice(1,1),
    f=>{f.review.owners.hist_uaa='previous';},
    f=>{f.review.history.at(-1).deleted=false;},
    f=>f.put('tokens_uaa','{"v2":{"c6":-1}}'),
    f=>f.put('tokens_uaa','{"v2":{"c6":10,"st":{"pend_other_a":2}}}'),
    f=>{f.db.sql.exec("INSERT INTO conv_body_gc VALUES('hist_uaa',0,'purging')");f.freezeD1();},
    f=>{f.db.sql.exec("INSERT INTO conv_index(user_name,generation,conv_id,version,updated_at,body_key) VALUES('uaa','legacy','entry1',2,1,'convb_uaa_legacy_entry1_missing')");f.freezeD1();},
    f=>{f.db.sql.exec("CREATE TRIGGER stop BEFORE INSERT ON account_inventory BEGIN SELECT RAISE(ABORT,'interrupted'); END");},
  ]) {
    const f=await fixture();
    change(f);
    assert.throws(f.run);
    for(const t of ['account_generation','account_inventory','account_charge','account_cleanup_key'])
      assert.equal(f.db.sql.prepare('SELECT count(*) n FROM '+t).get().n,0);
    f.db.sql.close();
  }
});

test('existing g0 version and D1 tombstone survive a stale legacy body',async()=>{
  const f=await fixture(), sql=f.db.sql;
  const r=f.review.history[1];
  const previous='convb_uaa_g0_entry1_previous', latest='convb_uaa_g0_entry1_latest';
  const updated=JSON.stringify([{role:'assistant',content:'fixture version 3'}]);
  f.put(previous,messages);
  f.put(latest,updated);
  f.review.superseded={[previous]:latest};
  Object.assign(r,{bodyKey:latest,version:3,sha256:digest(updated)});
  sql.prepare(`INSERT INTO conv_index(user_name,generation,conv_id,updated_at,version,body_key)
    VALUES('uaa','g0','entry1',?,3,?)`).run(r.t,latest);
  sql.exec("INSERT INTO conv_index(user_name,generation,conv_id,updated_at,deleted,body_key) VALUES('uaa','legacy','entry2',2,1,'conv_uaa_entry2')");
  f.freezeD1();
  assert.throws(f.run,/index conflicts/);
  f.review.history[2].deleted=true;
  f.run();
  const row=sql.prepare("SELECT * FROM conv_index WHERE conv_id='entry1'").get();
  assert.equal(row.generation,'legacy');
  assert.equal(row.body_key,latest);
  assert.equal(row.version,3);
  assert.equal(sql.prepare("SELECT deleted FROM conv_index WHERE conv_id='entry2'").get().deleted,1);
  sql.close();
});

test('reviewed frozen data serves 42 isolates and keeps billing totals and tombstones',async()=>{
  const f=await fixture(100), sql=f.db.sql;
  const bytes=()=>sql.prepare('PRAGMA page_count').get().page_count*sql.prepare('PRAGMA page_size').get().page_size;
  const before=bytes();
  let statements=0;
  const metered={
    exec(query){statements++;return sql.exec(query);},
    prepare(query){
      const stmt=sql.prepare(query);
      return Object.fromEntries(['get','all','run'].map(method=>[method,(...args)=>{
        statements++;
        return stmt[method](...args);
      }]));
    }
  };
  const changes=()=>sql.prepare('SELECT total_changes() n').get().n;
  const initialChanges=changes();
  importInventory(metered,{accounts:f.accounts,values:f.values},f.review);
  console.log('Local import', {statements,changedRowsIncludingTriggers:changes()-initialChanges});
  const storage=bytes()-before;
  if (process.env.CUTOVER_METRICS_COPY)
    sql.prepare('VACUUM INTO ?').run(process.env.CUTOVER_METRICS_COPY);
  f.run();
  const count=t=>sql.prepare('SELECT count(*) n FROM '+t).get().n;
  assert.equal(count('conv_index WHERE deleted=0'),5000);
  assert.equal(count('conv_index WHERE deleted=1'),100);
  assert.equal(count('account_charge'),200);
  assert.equal(sql.prepare('SELECT sum(amount) n FROM account_generation').get().n,400);
  assert.equal(count("conv_migration WHERE status='verified'"),100);
  const imported = sql.prepare('SELECT user_name,generation,base_usage,amount FROM account_generation').all();
  for(const a of imported) {
    assert.equal(a.generation,'legacy');
    assert.equal(a.base_usage,f.values['tokens_'+a.user_name]);
    assert.equal(a.amount,4);
  }
  assert.deepEqual({...sql.prepare('SELECT * FROM account_inventory').get()},
    {id:1,deleted_micros:5300,deleted_count:20});
  const indexed = new Map(sql.prepare('SELECT * FROM conv_index').all().map(r=>[r.user_name+'/'+r.conv_id,r]));
  for(const expected of f.review.history) {
    const row=indexed.get(expected.name+'/'+expected.id);
    assert.equal(row.generation,expected.generation);
    assert.equal(row.version,expected.version);
    assert.equal(row.body_key,expected.bodyKey);
    assert.equal(row.deleted,Number(expected.deleted));
    assert.equal(digest(f.values[row.body_key]),expected.sha256);
  }
  const kv={get:0,list:0,put:0,delete:0};
  const env={DB:f.db,FEEDBACK_KV:{
    async get(k){kv.get++;return f.values[k]??null;},
    async list(){kv.list++;throw Error('unexpected scan');},
    async put(k,v){kv.put++;f.values[k]=v;},
    async delete(k){kv.delete++;delete f.values[k];}
  }};
  const call=(worker,path,name='uaa',method='GET',body)=>worker.fetch(new Request('https://local.test'+path,{
    method,headers:{authorization:'Bearer '+name,'content-type':'application/json'},body:body && JSON.stringify(body)
  }),env);
  for(const a of f.accounts) f.values['sess4_'+a.name]=JSON.stringify({u:a.name,g:'legacy',sg:''});
  f.db.resetStats();
  for(const a of f.accounts) assert.equal((await (await call(main.default,'/api/convs',a.name)).json()).convs.length,50);
  console.log('100 lists',kv,f.db.stats(),{localSqliteBytes:storage});
  const isolates=await Promise.all(Array.from({length:42},(_,i)=>load(i)));
  const staleKeys=['convs_uaa','convdel_uaa_entry50','hist_uaa'];
  const restore=staleKeys.map(k=>f.values[k]);
  for(const k of staleKeys) delete f.values[k];
  await Promise.all(isolates.map(async m=>{
    const list=await (await call(m.default,'/api/convs')).json();
    assert.equal(list.convs.length,50);
    assert.ok(list.convs.some(c=>c.id==='legacyhist'));
    assert.ok(!list.convs.some(c=>c.id==='entry50'));
  }));
  assert.equal((await call(main.default,'/api/conv?id=legacyhist')).status,503);
  staleKeys.forEach((k,i)=>f.values[k]=restore[i]);
  assert.equal((await call(main.default,'/api/conv?id=legacyhist')).status,200);
  assert.equal((await call(main.default,'/api/conv?id=entry50')).status,409);
  assert.equal((await call(main.default,'/api/conv','uaa','POST',{id:'extra1',messages:JSON.parse(messages)})).status,200);
  assert.equal((await call(main.default,'/api/conv?id=extra1','uaa','DELETE')).status,200);
  assert.equal((await (await call(main.default,'/api/convs')).json()).convs.length,50);
  assert.equal(kv.list,0);
  for(let i=0;i<600;i++) assert.equal(await main.takeConvListBudget(f.db,0),true);
  assert.equal(await main.takeConvListBudget(f.db,0),false);
  assert.equal(await main.takeConvListBudget(f.db,86400000),true);
  sql.close();
});

test('retired legacy key stays outside the replacement cleanup inventory',async()=>{
  const f=await fixture();
  f.db.sql.exec("INSERT INTO conv_retired_generation VALUES('uaa','previous',1)");
  f.freezeD1();
  f.put('conv_uaa_oldid',messages,'previous');
  assert.throws(f.run,/owner/);
  f.review.retainedRetired={conv_uaa_oldid:'previous'};
  f.run();
  assert.equal(f.db.sql.prepare("SELECT count(*) n FROM account_cleanup_key WHERE key='conv_uaa_oldid'").get().n,0);
  assert.equal(f.db.sql.prepare("SELECT count(*) n FROM conv_index WHERE conv_id='oldid'").get().n,0);
  assert.equal(f.values.conv_uaa_oldid,messages);
  f.db.sql.close();
});

test('user and administrator reject old done; offline recovery and same-name replacement',async()=>{
  const f=await fixture();
  const {siteAssets}=await import('./site-assets.mjs');
  const stale=new Map(),kv=new Map(Object.entries(f.values));
  const env={DB:f.db,ASSETS:siteAssets,FEEDBACK_ADMIN_KEY:'fixture',FEEDBACK_KV:{
    async get(k){return stale.get(k)??kv.get(k)??null;},
    async put(k,v){kv.set(k,v);},
    async delete(k){kv.delete(k);},
    async list(){throw Error('unexpected list');}
  }};
  const origin='https://local.test';
  let cookie='';
  const call=(path,body,token)=>main.default.fetch(new Request(origin+path,{
    method:body?'POST':'GET',headers:{origin,cookie,authorization:'Bearer '+(token||''),'content-type':'application/json'},
    body:body && JSON.stringify(body)
  }),env);
  const admin=await call('/api/admin/login',{key:'fixture'});
  cookie=admin.headers.get('set-cookie').split(';')[0];
  const sql=f.db.sql;
  sql.exec("INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES('uaa','legacy','done',1)");
  f.freezeD1();
  f.run();
  kv.set('sess4_old',JSON.stringify({u:'uaa',g:'legacy',sg:''}));
  // Simulate a previous deployment's pre-existing done row after auth is available.
  sql.exec("UPDATE conv_migration SET status='done'");
  for(const path of ['/api/convs','/api/conv?id=legacyhist','/api/admin/user-convs?user=uaa','/api/admin/conv?user=uaa&id=legacyhist']) {
    const response=await call(path,null,'old');
    assert.equal(response.status,503,path);
    assert.equal((await response.json()).migration,'pending');
  }
  sql.exec("UPDATE conv_migration SET status='verified'");
  assert.equal((await call('/api/conv?id=legacyhist',null,'old')).status,200);
  stale.set('hist_uaa',messages);
  stale.set('user_uaa',kv.get('user_uaa'));
  const retired=await call('/api/admin/delete-user',{user:'uaa',generations:{uaa:'legacy'}});
  assert.equal((await retired.json()).deleted,1);
  const replacement=await call('/api/auth',{action:'register',username:'uaa',password:'456'});
  const {token}=await replacement.json();
  assert.ok(token);
  assert.equal((await call('/api/convs',null,'old')).status,401);
  assert.deepEqual((await (await call('/api/convs',null,token)).json()).convs,[]);
  assert.equal((await call('/api/conv?id=legacyhist',null,token)).status,404);
  sql.close();
});

test('a matching previous account cutover upgrades history exactly once; conflicting ledgers roll back',async()=>{
  const f=await fixture(), sql=f.db.sql;
  f.run();
  // Model the previous account-only registry with pending charges already booked.
  sql.exec("DELETE FROM account_cutover_review; DELETE FROM conv_index; DELETE FROM conv_legacy_claim; UPDATE conv_migration SET status='done'");
  f.freezeD1();
  const registryTables=['account_charge','account_generation','account_inventory','account_cleanup_key','account_staging'];
  const registryDigest=()=>registryTables.map(t=>tableDigest(sql,t));
  const before=registryDigest();
  for(const [corrupt,restore] of [
    ["UPDATE account_generation SET amount=amount+1","UPDATE account_generation SET amount=amount-1"],
    ["UPDATE account_charge SET model='unknown'","UPDATE account_charge SET model=''"],
    ["INSERT INTO account_cleanup_key VALUES('uaa','legacy','unexpected')","DELETE FROM account_cleanup_key WHERE key='unexpected'"]
  ]) {
    sql.exec(corrupt);
    const divergent=registryDigest();
    assert.throws(f.run,/Existing registry differs/);
    assert.deepEqual(registryDigest(),divergent);
    assert.equal(sql.prepare('SELECT count(*) n FROM conv_index').get().n,0);
    assert.equal(sql.prepare('SELECT status FROM conv_migration').get().status,'done');
    assert.equal(sql.prepare('SELECT count(*) n FROM account_cutover_review').get().n,0);
    sql.exec(restore);
  }
  f.run();
  f.run();
  assert.deepEqual(registryDigest(),before);
  assert.equal(sql.prepare('SELECT status FROM conv_migration').get().status,'verified');
  assert.equal(sql.prepare('SELECT count(*) n FROM conv_index WHERE deleted=0').get().n,50);
  sql.close();
});

for (const [label, marker, error] of [
  ['retired pending receipt', {p:['pend_uaa_a']}, /Pending charge needs reconciliation/],
  ['retired settled receipt without a pending key', {s:['pend_uaa_s1']}, /Active and deleted ledger collision/],
  ['malformed retired receipt list', {s:'pend_uaa_s1'}, /Invalid retired receipts/],
]) {
  test('cutover rolls back on '+label, async t=>{
    const f=await fixture(), sql=f.db.sql;
    t.after(()=>sql.close());
    f.put('udel_uaa_previous',JSON.stringify(marker),'previous');
    assert.throws(f.run,error);
    for (const table of ['account_inventory','account_charge','conv_index'])
      assert.equal(sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
    assert.equal(sql.prepare("SELECT name FROM sqlite_schema WHERE name='account_cutover_review'").get(),undefined);
  });
}

test('pending legacy receipts distinguish missing, empty and null generation',async t=>{
  const f=await fixture(), sql=f.db.sql;
  t.after(()=>sql.close());
  const key='pend_uaa_a';
  for (const g of ['',null]) {
    f.put(key,JSON.stringify({c6:2,t:1,g}));
    assert.throws(f.run,/Pending charge needs reconciliation/);
  }
  f.put(key,JSON.stringify({c6:2,t:1}));
  f.put('udel_uaa_previous',JSON.stringify({p:['pend_uaa_retired'],s:[]}), 'previous');
  f.run();
  f.run();
  assert.deepEqual({...sql.prepare('SELECT generation,micros FROM account_charge WHERE receipt=?').get(key)},
    {generation:'legacy',micros:2});
});

test('matching hashes from an older seal do not bypass retired receipt checks',async t=>{
  const f=await fixture(), sql=f.db.sql;
  t.after(()=>sql.close());
  f.run();
  // The old importer ignored this marker. Its output tables were identical.
  f.put('udel_uaa_previous',JSON.stringify({p:['pend_uaa_a']}),'previous');
  const oldInputHash=digest(JSON.stringify([f.accounts,f.values,f.review]));
  sql.prepare('UPDATE account_cutover_review SET input_hash=?').run(oldInputHash);
  const changes=()=>sql.prepare('SELECT total_changes() AS n').get().n;
  const before=changes();
  assert.throws(f.run,/Pending charge needs reconciliation/);
  assert.equal(changes(),before);
});

test('cutover blocks legacy base tokens that the price calculator cannot price', async t => {
  const f = await fixture();
  t.after(() => f.db.sql.close());
  const usage = JSON.parse(f.values.tokens_uaa);
  usage.v2.base = { flahs: { p: 1000000, c: 10 } };
  f.put('tokens_uaa', JSON.stringify(usage));
  assert.throws(f.run, /Unknown billing tier/);
  assert.equal(f.db.sql.prepare('SELECT count(*) n FROM account_inventory').get().n, 0);
  usage.v2.base = { flash: usage.v2.base.flahs };
  f.put('tokens_uaa', JSON.stringify(usage));
  f.run();
  assert.deepEqual(JSON.parse(f.db.sql.prepare('SELECT base_usage FROM account_generation').get().base_usage), usage);
});

test('the same retired receipt cannot belong to two retired generations', async t => {
  const f = await fixture();
  t.after(() => f.db.sql.close());
  f.put('udel_uaa_previous', JSON.stringify({p:['pend_uaa_old']}), 'previous');
  f.put('udel_uaa_earlier', JSON.stringify({s:['pend_uaa_old']}), 'earlier');
  assert.throws(f.run, /Retired receipt owner conflict/);
  assert.equal(f.db.sql.prepare('SELECT count(*) n FROM account_inventory').get().n, 0);
});

test('retired receipt names must match their marker and g0 aliases legacy', async t => {
  const f = await fixture();
  t.after(() => f.db.sql.close());
  f.put('udel_old_g0', JSON.stringify({p:['pend_uaa_old']}), 'g0');
  assert.throws(f.run, /Retired receipt owner conflict/);
  f.put('udel_old_g0', JSON.stringify({p:['pend_old_x']}), 'g0');
  f.put('udel_old_legacy', JSON.stringify({s:['pend_old_x']}), 'legacy');
  f.run();
  f.run();
  assert.equal(f.db.sql.prepare("SELECT count(*) n FROM account_charge WHERE receipt='pend_old_x'").get().n,0);
});

test('frozen credentials distinguish absent legacy fields from explicit null before sealing', async t => {
  const f = await fixture(), sql = f.db.sql;
  t.after(() => sql.close());
  for (const field of ['g','sg']) {
    f.put('user_uaa',JSON.stringify({ph,[field]:null}));
    assert.throws(f.run,/Credential mismatch/);
    assert.equal(sql.prepare('SELECT count(*) n FROM account_inventory').get().n,0);
    assert.equal(sql.prepare('SELECT count(*) n FROM account_generation').get().n,0);
  }
  f.put('user_uaa',JSON.stringify({ph}));
  f.run();
  assert.deepEqual({...sql.prepare('SELECT generation,epoch FROM account_generation').get()},
    {generation:'legacy',epoch:''});
});

async function weeklyCopy(status='pending',micros=2,id='pend_uaa_a'){
  const f=await fixture(),sql=f.db.sql;
  sql.prepare("INSERT INTO chat_weekly_receipt VALUES('uaa','legacy',1,?,?,?)").run(id,micros,status);
  f.freezeWeek=()=>{f.review.tables.chat_weekly_receipt=tableDigest(sql,'chat_weekly_receipt');};
  f.freezeWeek();
  return f;
}
test('matching estimate imported once, sealed weekly row remains protected',async()=>{
  const f=await weeklyCopy(),sql=f.db.sql;
  f.run();f.run();
  assert.deepEqual({...sql.prepare("SELECT micros,status,started FROM account_charge WHERE receipt='pend_uaa_a'").get()},
    {micros:2,status:'estimated',started:1});
  sql.exec('UPDATE chat_weekly_receipt SET started=2');
  assert.throws(f.run,/start|snapshot/);
});
for(const micros of [0,1,2,9000]) test('approved unbooked actual beats reservation '+micros,async()=>{
  const f=await weeklyCopy('actual',micros),sql=f.db.sql;
  assert.throws(f.run,/pend_uaa_a/);
  f.review.unbookedActual={pend_uaa_a:micros};
  Object.assign(f.review.billing.uaa,{pendingCount:1,pendingMicros:2,actualCount:1,actualMicros:micros});
  f.run();f.run();
  assert.deepEqual({...sql.prepare('SELECT amount,estimated FROM account_generation').get()},{amount:2+micros,estimated:1});
  assert.equal(sql.prepare("SELECT status FROM account_charge WHERE receipt='pend_uaa_a'").get().status,'actual');
});
test('booked pp is not charged twice, legacy pp.c only proves reservation',async()=>{
  const f=await weeklyCopy('actual',9,'pend_uaa_s0');
  const usage=JSON.parse(f.values.tokens_uaa);
  delete usage.v2.st.pend_uaa_s0;
  usage.v2.pp={pend_uaa_s0:{c:2,t:8}};
  usage.v2.c6=207;
  f.review.billing.uaa.baseMicros=207;
  f.put('tokens_uaa',JSON.stringify(usage));
  assert.throws(f.run,/independently/);
  Object.assign(usage.v2.pp.pend_uaa_s0,{actual:9,started:1});
  f.put('tokens_uaa',JSON.stringify(usage));
  f.run();
  assert.equal(f.db.sql.prepare("SELECT count(*) n FROM account_charge WHERE receipt='pend_uaa_s0'").get().n,0);
});
for(const change of ["micros=1","started=3","generation='old'","user_name='new'","status='invalid'","status='estimated'","duplicate"])
  test('weekly conflicts roll back '+change,async()=>{
    const f=await weeklyCopy(),sql=f.db.sql;
    sql.exec(change==='duplicate'?"INSERT INTO chat_weekly_receipt VALUES('uaa','legacy',2,'pend_uaa_a',2,'pending')":
      'UPDATE chat_weekly_receipt SET '+change);
    f.freezeWeek();
    assert.throws(f.run,/Weekly reconciliation required.*pend_uaa_a/);
    assert.equal(sql.prepare('SELECT count(*) n FROM account_inventory').get().n,0);
    assert.equal(sql.prepare('SELECT count(*) n FROM account_generation').get().n,0);
  });

test('incomplete production replay or a mismatching promoted job blocks cutover',async()=>{
  const f=await weeklyCopy('estimated',2,'pend_uaa_s0');
  const sql=f.db.sql;
  sql.exec(`CREATE TABLE weekly_job(receipt,username,generation,started,due,payload,promoted,applied);
    INSERT INTO weekly_job VALUES('pend_uaa_s0','uaa','legacy',1,0,'{}',2,0)`);
  assert.throws(f.run,/unfinished production settlement/);
  sql.exec('UPDATE weekly_job SET due=NULL,payload=NULL,promoted=3');
  assert.throws(f.run,/promoted estimate/);
  sql.exec('UPDATE weekly_job SET promoted=2');
  f.run();
});
test('KV fallback blocks even if review includes the key',async()=>{
  const f=await weeklyCopy();
  f.put('weekly_actual_pend_uaa_a','{}');
  assert.throws(f.run,/KV actual awaiting D1 replay/);
});

async function retiredCopy() {
  const f=await fixture(), sql=f.db.sql;
  sql.exec(`CREATE TABLE deleted_total(id,base_c6,base_n,c6,n);
    CREATE TABLE deleted_entry(receipt,username,generation,source,started,estimate,actual,included,n,revision);
    INSERT INTO deleted_total VALUES(1,5300,20,5355,21);
    INSERT INTO deleted_entry VALUES('adel_olda_retired','olda','retired','retire',2,0,55,0,1,NULL);
    INSERT INTO deleted_entry VALUES('pend_olda_w-x','olda','retired','pending',1,1000,0,0,0,NULL);
    INSERT INTO chat_weekly_receipt VALUES('olda','retired',1,'pend_olda_w-x',0,'actual')`);
  f.put('udel_olda_retired',JSON.stringify({v:2,p:['pend_olda_w-x'],s:[]}));
  f.review.deletedCount=21;
  f.review.deletedMicros=5355;
  f.freezeBilling=()=>{
    for (const table of ['deleted_total','deleted_entry','chat_weekly_receipt'])
      f.review.tables[table]=tableDigest(sql,table);
  };
  f.freezeBilling();
  return f;
}
test('frozen deleted D1 entries replace the KV opening exactly once, even on a sealed copy',async t=>{
  const f=await retiredCopy(),sql=f.db.sql;t.after(()=>sql.close());
  f.run();f.run();
  assert.deepEqual({...sql.prepare('SELECT * FROM account_inventory').get()},{id:1,deleted_count:21,deleted_micros:5355});
  assert.equal(sql.prepare("SELECT count(*) n FROM account_charge WHERE receipt='pend_olda_w-x'").get().n,0);
  sql.exec('UPDATE deleted_total SET c6=6355');
  assert.throws(f.run,/deleted_total/);
});
for (const change of [
  "UPDATE deleted_total SET c6=6355",
  "UPDATE deleted_entry SET actual=1000 WHERE source='pending'; UPDATE deleted_total SET c6=6355",
  "DELETE FROM deleted_entry WHERE source='pending'",
  "UPDATE deleted_entry SET generation='other' WHERE source='pending'",
  "UPDATE deleted_entry SET started=0 WHERE source='pending'",
  "UPDATE deleted_total SET base_c6=4300",
  "UPDATE deleted_entry SET included=-1 WHERE source='pending'"
]) test('frozen copied totals cannot override evidence: '+change,async t=>{
  const f=await retiredCopy(),sql=f.db.sql;t.after(()=>sql.close());
  sql.exec(change);
  f.freezeBilling();
  f.review.deletedMicros=sql.prepare('SELECT c6 FROM deleted_total').get().c6;
  assert.throws(f.run,/Deleted ledger|Weekly reconciliation/);
  assert.equal(sql.prepare('SELECT count(*) n FROM account_inventory').get().n,0);
});
test('v2 markers require the D1 journal and independent digests',async t=>{
  const f=await retiredCopy(),sql=f.db.sql;t.after(()=>sql.close());
  delete f.review.tables.deleted_entry;
  assert.throws(f.run,/deleted_entry/);
  sql.exec('DROP TABLE deleted_total; DROP TABLE deleted_entry');
  delete f.review.tables.deleted_total;
  f.review.deletedCount=20;f.review.deletedMicros=5300;
  assert.throws(f.run,/Deleted ledger/);
});
test('a clipped legacy refund is blocked even when the reviewed KV total matches',async t=>{
  const f=await fixture(),sql=f.db.sql;t.after(()=>sql.close());
  const id='pend_olda_w-old';
  f.put('udel_olda_retired',JSON.stringify({p:[id],s:[]}));
  sql.prepare("INSERT INTO chat_weekly_receipt VALUES('olda','retired',1,?,0,'actual')").run(id);
  f.review.tables.chat_weekly_receipt=tableDigest(sql,'chat_weekly_receipt');
  const ledger={c6:1055,n:20,pp:{[id]:{c:0,t:2}}};
  f.put('cost_deleted',JSON.stringify(ledger));
  f.review.deletedMicros=1055;
  assert.throws(f.run,/independent deleted actuals/);
  f.review.deletedLegacy={beforeMicros:1055,actuals:{[id]:{generation:'retired',started:1,estimate:1000,actual:0,included:1000}}};
  assert.throws(f.run,/Historical deleted adjustments mismatch/);
  assert.equal(sql.prepare('SELECT count(*) n FROM account_inventory').get().n,0);
  ledger.c6=f.review.deletedMicros=55;
  f.put('cost_deleted',JSON.stringify(ledger));
  f.run();f.run();
  assert.equal(sql.prepare('SELECT deleted_micros FROM account_inventory').get().deleted_micros,55);
});
