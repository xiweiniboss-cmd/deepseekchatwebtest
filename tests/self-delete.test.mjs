import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../_worker.js';
import { makeD1 } from './d1-shim.mjs';
import { siteAssets } from './site-assets.mjs';

const origin = 'https://local.test';
const path = '/api/user/delete';
const confirmation = {confirmation:'DELETE MY ACCOUNT',expectedUsername:'Alice'};
const sessionPrefix = 'sess_';

async function fixture(){
  const values = new Map();
  const scans = [];
  const db = makeD1();
  const kv = {
    get:async k=>Array.isArray(k) ? new Map(k.map(n=>[n,values.get(n) ?? null])) : values.get(k) ?? null,
    put:async (k,v)=>values.set(k,v),
    delete:async k=>values.delete(k),
    async list({prefix}){
      scans.push(prefix);
      return {list_complete:true,keys:[...values.keys()].filter(n=>n.startsWith(prefix)).map(name=>({name}))};
    }
  };
  const env = {DB:db,FEEDBACK_KV:kv,ASSETS:siteAssets};
  const call = (route,token,body,headers={})=>worker.fetch(new Request(origin+route,{
    method:body?'POST':'GET', headers:{origin,authorization:token?'Bearer '+token:'','content-type':'application/json',...headers},
    body:body?JSON.stringify(body):undefined
  }),env);
  async function auth(username,action='register'){
    const response=await call('/api/auth',null,{username,action,password:'12345'});
    assert.equal(response.status,200);
    return (await response.json()).token;
  }
  const alice=await auth('Alice'), second=await auth('Alice','login'), bob=await auth('Bob');
  const generation=JSON.parse(values.get(sessionPrefix+alice)).g;
  return {values,scans,db,env,call,auth,alice,second,bob,generation};
}

test('只能通过同源、已登录的本人请求和完整确认短语注销账户',async()=>{
  const {alice,bob,call,db}=await fixture();
  for (const [route,token,body,headers,status] of [
    [path,alice,null,{},405],
    [path,null,confirmation,{},401],
    [path+'?token='+alice,null,confirmation,{},401],
    [path,'bogus',confirmation,{},401],
    [path,alice,confirmation,{origin:'https://other.test'},403],
    [path,alice,confirmation,{'sec-fetch-site':'cross-site'},403],
    [path,alice,confirmation,{'content-type':'text/plain'},415],
    [path,alice,{...confirmation,expectedUsername:'Bob'}, {},409],
    [path,alice,{...confirmation,users:['bob']},{},400],
    [path,alice,{...confirmation,generation:'other'}, {},400],
    ...['','delete my account','DELETE MY ACCOUN','DELETE MY ACCOUNT ',' DELETE MY ACCOUNT'].map(text=>
      [path,alice,{...confirmation,confirmation:text},{},400])
  ]) {
    const response=await call(route,token,body,headers);
    assert.equal(response.status,status);
    assert.match(response.headers.get('Cache-Control'),/no-store/);
  }
  assert.equal((await call('/api/admin/delete-user',alice,{user:'bob'})).status,403);
  for (const user of [alice,bob]) assert.equal((await call('/api/user/balance',user)).status,200);
  assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM conv_retired_generation').get().n,0);
});

test('注销使所有会话失效，隔离历史记录，不影响其他用户及之后注册的同名账号',async()=>{
  const {alice,second,bob,generation,call,auth,db,values,scans}=await fixture();
  const credentials=values.get(sessionPrefix+alice);
  const saved=await call('/api/conv',alice,{messages:[{role:'user',content:'Private chat'}]});
  assert.equal(saved.status,200);
  const {id}=await saved.json();
  assert.equal((await call('/api/conv?id='+id,alice)).status,200);
  scans.length=0;
  const result=await call(path,alice,confirmation);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{ok:true});
  assert.equal(scans.includes(sessionPrefix),false);
  assert.equal(values.has(sessionPrefix+alice),false);
  const row=db.sql.prepare("SELECT deleted,body_key FROM conv_index WHERE user_name='alice' AND generation=? AND conv_id=?").get(generation,id);
  assert.equal(row.deleted,1);
  assert.ok(db.sql.prepare('SELECT 1 FROM conv_body_gc WHERE body_key=?').get(row.body_key));
  assert.equal((await call('/api/auth',null,{action:'login',username:'Alice',password:'12345'})).ok,false);
  values.set(sessionPrefix+alice,credentials); // A stale replica can still see a revoked token.
  for (const token of [alice,second]) {
    assert.equal((await call('/api/user/balance',token)).status,401);
    assert.equal((await call('/api/conv?id='+id,token)).status,401);
    assert.equal((await call('/api/chat',token,{messages:[]})).status,401);
    assert.equal((await call(path,token,confirmation)).status,401);
  }
  assert.equal((await call('/api/user/balance',bob)).status,200);
  const fresh=await auth('Alice');
  assert.equal((await call(path,alice,confirmation)).status,401);
  assert.equal((await call('/api/user/balance',fresh)).status,200);
  assert.deepEqual((await (await call('/api/convs',fresh)).json()).convs,[]);
});

test('无法核对账号状态时保留原账号',async()=>{
  const {alice,call,env,db}=await fixture();
  env.DB=undefined;
  assert.equal((await call(path,alice,confirmation)).status,503);
  env.DB=db;
  assert.equal((await call('/api/user/balance',alice)).status,200);
});

test('不接受未绑定账号代际的旧会话，保留其他代际的预记账',async()=>{
  const {alice,generation,call,values,db}=await fixture();
  values.set('sess_unbound','alice');
  assert.equal((await call(path,'unbound',confirmation)).status,401);
  values.set('tokens_alice',JSON.stringify({g:generation,v2:{c6:10000}}));
  values.set('pend_alice_x',JSON.stringify({g:generation,c6:7000}));
  values.set('pend_alice_old',JSON.stringify({g:'other',c6:1500}));
  assert.equal((await call(path,alice,confirmation)).status,200);
  assert.equal(db.sql.prepare('SELECT c6 FROM deleted_total').get().c6,17000);
  assert.equal(values.has('cost_deleted'),false);
  assert.equal(values.has('pend_alice_old'),true);
  for(const key of ['user_alice','tokens_alice','pend_alice_x']) assert.equal(values.has(key),false);
});

test('会话核验后同名账号已被替换时不得删除新账号或账单',async()=>{
  const {alice,call,env,values}=await fixture();
  let reads=0;
  const get=env.FEEDBACK_KV.get;
  const replacement=JSON.stringify({g:'new',sg:'new-epoch',ph:'replacement'});
  env.FEEDBACK_KV.get=async key=>{
    if(key==='user_alice' && ++reads===2) values.set(key,replacement);
    return get(key);
  };
  assert.equal((await call(path,alice,confirmation)).status,401);
  assert.equal(values.get('user_alice'),replacement);
  assert.equal(values.has('udel_alice_new'),false);
});
