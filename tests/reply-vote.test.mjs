import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFixture } from './reset-card-fixture.mjs';

const origin='https://cola.example', admin='/api/admin/reply-votes', id='abc123';
const messages=[
  {role:'user',content:[{type:'image_url',image_url:{url:'secret'}},{type:'text',text:'问题'}],t:1},
  {role:'assistant',content:'回答 <b>test</b>',model:'deepseek-v4-pro',t:2}
];
async function setup(){
  const f=cardFixture();
  const request=(path,body,headers={},method=body?'POST':'GET')=>f.handle(new Request(origin+path,{
    method,headers:{origin,'content-type':'application/json',...headers},body:body && JSON.stringify(body)
  }));
  const login=await request('/api/admin/login',{key:f.env.FEEDBACK_ADMIN_KEY});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const user={authorization:'Bearer demo'};
  const save=async (items,baseVersion=0)=> (await request('/api/conv',{id,messages:items,baseVersion},user)).json();
  const {version}=await save(messages);
  assert.equal(version,1);
  const vote=(vote,extra={},headers=user)=>request('/api/reply-vote',{id,version,index:1,t:2,vote,...extra},headers);
  const read=(params='')=>request(admin+params,undefined,{cookie});
  const list=async(params='')=>(await read(params)).json();
  const history=async()=> (await request('/api/conv?id='+id,undefined,user)).json();
  return {...f,request,read,list,history,vote,save,user};
}
test('ratings require ownership, a saved assistant reply, and a separate admin session',async()=>{
  const f=await setup();
  assert.equal((await f.request(admin,undefined,f.user)).status,403);
  assert.equal((await f.vote(1,{},{})).status,401);
  assert.equal((await f.vote(1,{},{authorization:'Bearer alice'})).status,409);
  assert.equal((await f.vote(1,{version:0})).status,409);
  assert.equal((await f.vote(1,{index:0,t:1})).status,409);
  assert.equal((await f.vote(2)).status,400);
  assert.deepEqual((await f.list()).items,[]);
  assert.equal((await f.vote(1,{username:'alice',answer:'forged'})).status,200);
  const r=await f.read('?user=DEMO&vote=1');
  assert.match(r.headers.get('cache-control'),/no-store/);
  const {items}=await r.json();
  assert.equal(items.length,1);
  assert.equal(items[0].username,'demo');
  assert.equal(items[0].answer,undefined);
  assert.equal(items[0].model,'deepseek-v4-pro');
  const {item}=await f.list('?id='+items[0].id);
  assert.equal(item.question,'[图片]\n问题');
  assert.equal(item.answer,messages[1].content);
  assert.equal((await f.list('?user=alice')).items.length,0);
  assert.equal((await f.list('?vote=-1')).items.length,0);
  assert.equal((await f.read('?vote=3')).status,400);
});
test('changing and withdrawing a vote updates history without duplicates or a stale detail',async()=>{
  const f=await setup();
  await f.vote(1);
  const first=(await f.list()).items[0];
  assert.deepEqual((await f.history()).votes,{1:1});
  await f.vote(-1);
  await f.vote(-1);
  assert.deepEqual((await f.history()).votes,{1:-1});
  assert.equal((await f.read('?id='+first.id)).status,404);
  const list=await f.list();
  assert.equal(list.items.length,1);
  assert.equal(list.items[0].vote,-1);
  await f.vote(0);
  assert.deepEqual((await f.history()).votes,{});
  assert.deepEqual((await f.list()).items,[]);
});
test('regenerated replies keep separate snapshots and deleting the conversation erases both',async()=>{
  const f=await setup();
  await f.vote(1);
  const {version}=await f.save([messages[0],{...messages[1],content:'新回答'}],1);
  assert.deepEqual((await f.history()).votes,{});
  await f.vote(-1,{version});
  const {items}=await f.list();
  assert.equal(items.length,2);
  assert.equal((await f.list('?id='+items[1].id)).item.answer,messages[1].content);
  assert.equal((await f.request('/api/conv?id='+id,undefined,f.user,'DELETE')).status,200);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM reply_vote').get().n,0);
  assert.equal((await f.vote(1,{version})).status,409);
});
test('latest-first cursor and filtering include all matching replies exactly once',async()=>{
  const f=await setup();
  const batch=Array.from({length:23},(_,i)=>[messages[0],{...messages[1],t:i+10}]).flat();
  const {version}=await f.save(batch,1);
  for(let i=0;i<23;i++) assert.equal((await f.vote(i===0?-1:1,{version,index:i*2+1,t:i+10})).status,200);
  const first=await f.list('?vote=1');
  const rest=await f.list('?vote=1&before='+first.next);
  assert.equal(first.items.length,20);
  assert.equal(rest.next,null);
  assert.deepEqual([...first.items,...rest.items].map(v=>v.reply_at),Array.from({length:22},(_,i)=>32-i));
});
test('deletion during a pending vote cannot recreate its snapshot',async()=>{
  const f=await setup();
  const kv=f.env.FEEDBACK_KV, get=kv.get.bind(kv);
  let removed=false;
  kv.get=async key=>{
    const saved=await get(key);
    if (!removed && String(key).startsWith('convb_')) {
      removed=true;
      await f.request('/api/conv?id='+id,undefined,f.user,'DELETE');
    }
    return saved;
  };
  assert.equal((await f.vote(1)).status,409);
  assert.ok(removed);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM reply_vote').get().n,0);
});
