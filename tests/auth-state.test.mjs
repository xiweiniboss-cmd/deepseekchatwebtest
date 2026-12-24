import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import worker from '../_worker.js';
import {makeD1} from './d1-shim.mjs';

const origin='https://local.test';
function fixture(t) {
  const db=makeD1(), sessions=new Map();
  t.after(()=>db.sql.close());
  db.sql.exec('CREATE TABLE conv_retired_generation(user_name TEXT, generation TEXT, retired_at INTEGER, PRIMARY KEY(user_name,generation))');
  const ph=createHash('sha256').update('ds:demo:123').digest('hex');
  const user=JSON.stringify({ph,g:'test',sg:'epoch'});
  const kv={
    async get(key){ return key==='user_demo' ? user : sessions.get(key) ?? null; },
    async put(key,value){ sessions.set(key,value); }
  };
  const env={DB:db,FEEDBACK_KV:kv};
  const login=()=>worker.fetch(new Request(origin+'/api/auth',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({action:'login',username:'Demo',password:'123'})}),env);
  const balance=token=>worker.fetch(new Request(origin+'/api/user/balance',{headers:{authorization:'Bearer '+token}}),env);
  const retire=()=>db.sql.exec("INSERT INTO conv_retired_generation VALUES('demo','test',1)");
  return {login,balance,env,db,sessions,retire};
}

test('a cold login needs only two indexed account reads even if unrelated DDL is unavailable',async t=>{
  const {login,db,sessions}=fixture(t);
  db.hooks.beforeRun=q=>{
    if (!q.startsWith('SELECT') || !q.includes('conv_retired_generation')) throw Error('schema unavailable');
  };
  const r=await login();
  assert.equal(r.status,200);
  const {token}=await r.json();
  assert.ok(sessions.has('sess_'+token));
  assert.deepEqual(db.stats(),{reads:2,writes:0});
});

test('one lost read is retried without repeating session creation; a persistent failure stays closed',async t=>{
  const {login,db,sessions}=fixture(t);
  let calls=0;
  db.hooks.beforeRun=()=>{ if (++calls===1 || calls>=4) throw Error('D1_ERROR: Network connection lost.'); };
  assert.equal((await login()).status,200);
  assert.equal(calls,3);
  assert.equal((await login()).status,503);
  assert.equal(calls,5);
  assert.equal(sessions.size,1);
});

test('no session is issued on an ambiguous or failed D1 response',async t=>{
  const {login,db,sessions}=fixture(t);
  for(const result of [{success:false,results:[{retired:0}]},{results:[]},{results:[{}]},{results:[{retired:null}]},{}]){
    db.prepare=()=>({bind:()=>({all:async()=>result})});
    assert.equal((await login()).status,503);
  }
  assert.equal(sessions.size,0);
});

test('retirement between login checks rejects the token and protects the balance',async t=>{
  const {login,env,sessions,retire,balance}=fixture(t);
  const put=env.FEEDBACK_KV.put;
  env.FEEDBACK_KV.put=async(k,v)=>{await put(k,v);retire();};
  const r=await login();
  assert.equal(r.status,401);
  assert.equal((await r.json()).token,undefined);
  const token=[...sessions.keys()][0].slice(5);
  assert.equal((await balance(token)).status,401);
  assert.equal((await login()).status,400);
});

test('a new isolate opening a provisioned user center never recreates tables or adds duplicate columns',async t=>{
  const {login,env,db,balance}=fixture(t);
  const {token}=await (await login()).json();
  assert.equal((await balance(token)).status,200);
  db.sql.exec("INSERT INTO chat_reset_card(user_name,generation,issued) VALUES('demo','test',10)");
  env.DB={...db};
  db.resetStats();
  db.hooks.beforeRun=q=>{ if (!q.startsWith('SELECT')) throw Error('unexpected migration'); };
  const r=await balance(token);
  assert.equal(r.status,200);
  assert.equal((await r.json()).resetCards,10);
  assert.deepEqual(db.stats(),{reads:3,writes:0});
});

test('missing legacy columns and schema objects are installed once without touching existing records',async t=>{
  const {login,env,db,balance}=fixture(t);
  const {token}=await (await login()).json();
  assert.equal((await balance(token)).status,200);
  db.sql.exec(`INSERT INTO conv_index(user_name,generation,conv_id,title,updated_at) VALUES('demo','test','id','history',1);
    ALTER TABLE conv_migration DROP COLUMN next_list_at;
    ALTER TABLE conv_index DROP COLUMN last_save_hash;
    DROP INDEX conv_index_body;`);
  env.DB={...db};
  db.resetStats();
  assert.equal((await balance(token)).status,200);
  assert.equal(db.stats().writes,3);
  assert.deepEqual({...db.sql.prepare('SELECT title,last_save_hash FROM conv_index').get()},{title:'history',last_save_hash:null});
  assert.equal(db.sql.prepare("SELECT count(*) n FROM pragma_table_info('conv_migration') WHERE name='next_list_at'").get().n,1);
  assert.equal(db.sql.prepare("SELECT count(*) n FROM sqlite_master WHERE name='conv_index_body'").get().n,1);
});
