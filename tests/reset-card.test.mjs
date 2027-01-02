import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFixture } from './reset-card-fixture.mjs';

const userPath = '/api/user/reset-card', adminPath = '/api/admin/reset-cards';
const origin = 'https://cola.example';
const demo = {username:'demo',generation:'test-generation',issued:0};
const alice = {username:'alice',generation:'alice-generation',issued:0};
const holiday = Date.parse('2026-12-25T12:00:00+08:00');
const monday = Date.parse('2026-12-28T00:00:00+08:00');
const expiry = Date.parse('2027-01-01T00:00:00+08:00');

async function fixture(t, now=holiday) {
  t.mock.method(Date,'now',()=>now);
  const f = cardFixture();
  const request = (path,body,headers={}) => f.handle(new Request(origin+path,{
    method:body === undefined ? 'GET' : 'POST',
    headers:{'content-type':'application/json',origin,...headers},
    body:body === undefined ? undefined : JSON.stringify(body)
  }));
  const login = await request('/api/admin/login',{key:f.env.FEEDBACK_ADMIN_KEY});
  assert.equal(login.status,200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const grant = (targets=[demo],count=1) => request(adminPath,{targets,count},{cookie});
  const setCards = (target,quantity) => request(adminPath,{action:'set',targets:[target],quantity},{cookie});
  const users = async () => (await (await request('/api/admin/users',undefined,{cookie})).json()).users;
  const snapshot = async (name='demo') => {
    const {username,generation,cardsIssued,resetCards} = (await users()).find(u=>u.username===name);
    return {username,generation,issued:cardsIssued,remaining:resetCards};
  };
  const balance = async (name='demo') => (await request('/api/user/balance',undefined,{authorization:'Bearer '+name})).json();
  const initial = await balance();
  assert.equal(initial.resetCards,0);
  const params = {resetsAt:initial.resetsAt,limitMicros:initial.limitMicros};
  const card = (action,holdId,token='demo',opts={}) => request(userPath,{action,holdId,...params,...opts},{authorization:'Bearer '+token});
  async function begin(token){
    const res = await card('begin',undefined,token);
    assert.equal(res.status,200);
    assert.match(res.headers.get('cache-control'),/no-store/);
    return (await res.json()).holdId;
  }
  return {...f,request,grant,setCards,snapshot,users,cookie,balance,card,begin,tick:ms=>{now+=ms;}};
}

test('zero by default, only same-origin admin cookie can grant positive whole cards',async t=>{
  const {request,cookie,grant,users,charge,card,sql} = await fixture(t);
  assert.ok((await users()).every(u=>u.resetCards===0 && u.cardsIssued===0));
  charge();
  assert.equal((await card('begin')).status,409);
  assert.equal((await request(userPath+'?token=demo',{action:'begin'})).status,401);
  assert.equal((await request(userPath,{action:'begin'},{authorization:'Bearer demo',origin:'https://external.example'})).status,403);
  const payload = {targets:[demo],count:1};
  assert.equal((await request(adminPath,payload,{authorization:'Bearer demo'})).status,403);
  assert.equal((await request(adminPath,payload,{cookie,origin:'https://external.example'})).status,403);
  assert.equal((await request(adminPath,undefined,{cookie})).status,405);
  for (const count of [0,-1,1.5,'1',null,2**53]) assert.equal((await grant([demo],count)).status,400);
  assert.equal((await grant([demo,demo])).status,400);
  assert.equal((await grant([])).status,400);
  assert.equal(sql.prepare('SELECT count(*) n FROM chat_reset_card').get().n,0);
});

test('manual grants are additive, atomic across recipients and replay safe',async t=>{
  const {grant,users,balance,card} = await fixture(t);
  const results = await Promise.all([grant(),grant()]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await grant([demo,alice],2)).status,409);
  assert.equal((await grant([{...alice,generation:'old'}])).status,409);
  assert.equal((await balance('alice')).resetCards,0);
  const recipients = [{...demo,issued:1},alice];
  assert.deepEqual(await (await grant(recipients,2)).json(),{ok:true,users:2,granted:4});
  assert.equal((await grant(recipients,2)).status,409);
  assert.equal((await card('begin')).status,409); // full
  assert.equal((await balance()).resetCards,3);
  assert.equal((await balance('alice')).resetCards,2);
  assert.deepEqual((await users()).map(u=>[u.username,u.cardsIssued,u.resetCards]).sort(),[['alice',2,2],['demo',3,3]]);
});

test('absolute quantities are admin-only, single-account and cannot be mistaken for grants',async t=>{
  const {request,cookie,snapshot,setCards,sql}=await fixture(t);
  const target=await snapshot();
  const payload={action:'set',targets:[target],quantity:4};
  assert.equal((await request(adminPath,payload,{authorization:'Bearer demo'})).status,403);
  assert.equal((await request(adminPath,payload,{cookie,origin:'https://external.example'})).status,403);
  for (const quantity of [null,undefined,0,-1,1.5,'2',false,2**53])
    assert.equal((await setCards(target,quantity)).status,400);
  for (const change of [{count:4},{action:'grant',count:1},{action:undefined,count:1},
      {targets:[demo]},{targets:[target,await snapshot('alice')]},{targets:[{...target,remaining:1}]}])
    assert.equal((await request(adminPath,{...payload,...change},{cookie})).status,400);
  assert.equal((await setCards({...target,generation:'old'},1)).status,409);
  assert.equal(sql.prepare('SELECT count(*) n FROM chat_reset_card').get().n,0);
});

test('setting the remaining total can increase, reduce and clear without refunding spent cards or changing credit',async t=>{
  const {grant,setCards,snapshot,balance,charge,begin,card,tick,sql}=await fixture(t);
  const empty=await snapshot();
  assert.deepEqual(await (await setCards(empty,10)).json(),{ok:true,resetCards:10});
  const ten=await snapshot();
  charge();
  const h=await begin();
  tick(5000);
  assert.equal((await card('use',h)).status,200);
  tick(1);
  charge(10000);
  const before=await balance();
  assert.equal(before.resetCards,9);
  assert.equal(before.spentMicros,10000);
  assert.equal((await setCards(ten,3)).status,409); // stale after a redemption
  const nine=await snapshot();
  const edits=await Promise.all([setCards(nine,3),setCards(nine,3)]);
  assert.deepEqual(edits.map(r=>r.status).sort(),[200,409]);
  assert.deepEqual(await balance(),{...before,resetCards:3});
  assert.deepEqual(await snapshot(),{...demo,issued:10,remaining:3});
  assert.equal((await setCards(await snapshot(),0)).status,200);
  assert.deepEqual(await balance(),{...before,resetCards:0});
  assert.equal((await setCards(empty,10)).status,409);
  assert.equal((await grant()).status,409);
  assert.deepEqual({...sql.prepare('SELECT used,revoked,used_through FROM chat_reset_card').get()},
    {used:1,revoked:9,used_through:holiday+5000});
  assert.equal((await setCards(await snapshot(),2)).status,200);
  assert.equal((await setCards(await snapshot(),5)).status,200);
  assert.deepEqual(await balance(),{...before,resetCards:5});
  assert.equal((await balance('alice')).resetCards,0);
  const recipients=[await snapshot(),await snapshot('alice')];
  assert.equal((await grant(recipients,2)).status,200);
  assert.equal((await grant(recipients,2)).status,409);
  assert.deepEqual(await balance(),{...before,resetCards:7});
  assert.equal((await balance('alice')).resetCards,2);
});

test('old requests cannot be replayed after clearing and restoring the same number of cards', async t=>{
  const {grant,setCards,snapshot,balance,charge,begin,card,tick}=await fixture(t);
  await grant([demo],3);
  const first=await snapshot();
  charge();
  const h=await begin();
  assert.equal((await setCards(first,0)).status,200);
  assert.equal((await grant([demo],3)).status,409);
  assert.equal((await setCards(await snapshot(),3)).status,200);
  assert.equal((await setCards(first,0)).status,409);
  tick(5000);
  assert.equal((await card('use',h)).status,409);
  assert.equal((await balance()).resetCards,3);
  const next=await begin();
  tick(5000);
  assert.equal((await card('use',next)).status,200);
  assert.equal((await balance()).resetCards,2);
});

test('upgrading an existing reset-card wallet retains receipts, usage and its current balance',async t=>{
  const {env,sql,grant,snapshot,setCards,balance}=await fixture(t);
  await grant([demo],8);
  sql.exec('UPDATE chat_reset_card SET used=3,used_through=123; ALTER TABLE chat_reset_card DROP COLUMN revoked');
  env.DB={...env.DB}; // first request on a new worker with the previous schema
  const current=await snapshot();
  assert.deepEqual(current,{...demo,issued:8,remaining:5});
  assert.equal((await balance()).resetCards,5);
  assert.equal((await setCards(current,2)).status,200);
  env.DB={...env.DB};
  assert.equal((await balance()).resetCards,2);
  assert.deepEqual({...sql.prepare('SELECT used,revoked,used_through FROM chat_reset_card').get()},
    {used:3,revoked:3,used_through:123});
});

test('5000 ms server hold, per-session nonce, one winner, full balance and unchanged reset', async t=>{
  const {grant,users,charge,card,begin,tick,balance,sql} = await fixture(t);
  assert.equal((await grant([demo],2)).status,200);
  charge(12000000);
  const before = await balance();
  assert.equal(before.balanceMicros,0);
  const first = await begin(), id = await begin();
  tick(4999);
  assert.equal((await card('use',first)).status,409);
  assert.equal((await card('use',id,'demoother')).status,409);
  assert.equal((await card('use',id,'alice')).status,409);
  const early = await card('use',id);
  assert.equal(early.status,425);
  assert.equal((await early.json()).retryAfterMs,1);
  assert.equal((await balance()).resetCards,2);
  tick(1);
  const responses = await Promise.all([card('use',id),card('use',id)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const result = await responses.find(r=>r.ok).json();
  assert.deepEqual(result,{...before,fiveHour:{limitMicros:300000,balanceMicros:300000,nextAt:null,fullAt:null,estimated:false},balanceMicros:10000000,spentMicros:0,resetCards:1,serverTime:holiday+5000});
  assert.equal(result.resetsAt,monday);
  assert.equal((await card('begin')).status,409);
  assert.equal((await card('use',id)).status,409);
  assert.equal(sql.prepare('SELECT sum(micros) m FROM chat_weekly_receipt').get().m,12000000);
  const u = (await users()).find(u=>u.username==='demo');
  assert.equal(u.cardsIssued,2);
  assert.equal(u.resetCards,1);
  tick(1);
  charge(98765);
  assert.equal((await balance()).spentMicros,98765);
  assert.equal((await card('use',id)).status,409);
  assert.equal((await grant()).status,409);
  assert.equal((await balance()).resetCards,1);
});

test('reset ignores late settlements, restores chat admission and counts subsequent requests',async t=>{
  const {grant,charge,card,begin,tick,balance,sql,request,pending} = await fixture(t);
  t.mock.method(globalThis,'fetch',async ()=>new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"usage":{"prompt_tokens":1000,"completion_tokens":5,"total_tokens":1005}}\n\ndata: [DONE]\n\n'));
  await grant();
  const prior = charge(10002000,'pending');
  charge(12000,'actual','alice','alice-generation');
  const chat = () => request('/api/chat',{messages:[{role:'user',content:'hello'}]},{authorization:'Bearer demo'});
  assert.equal((await chat()).status,429);
  const h = await begin();
  tick(5000);
  assert.equal((await card('use',h)).status,200);
  tick(1);
  sql.prepare("UPDATE chat_weekly_receipt SET status='actual',micros=12500000 WHERE receipt=?").run(prior);
  assert.equal((await balance()).spentMicros,0);
  assert.equal((await balance('alice')).spentMicros,12000);
  const response = await chat();
  assert.equal(response.status,200);
  await response.text();
  await Promise.all(pending);
  const after = await balance();
  assert.ok(after.spentMicros>0 && after.spentMicros<1000000);
  assert.equal(after.estimated,false);
  assert.equal(after.resetCards,0);
  assert.equal((await card('begin')).status,409);
});

test('an expired hold, a refunded estimate or a retired account cannot consume a card',async t=>{
  const {grant,charge,card,begin,tick,balance,sql} = await fixture(t);
  await grant();
  charge(2000,'pending');
  const h = await begin();
  tick(30001);
  assert.equal((await card('use',h)).status,409);
  const h2 = await begin();
  sql.exec('UPDATE chat_weekly_receipt SET micros=0');
  tick(5000);
  assert.equal((await card('use',h2)).status,409);
  assert.equal((await balance()).resetCards,1);
  charge();
  const h3 = await begin();
  tick(5000);
  sql.prepare('INSERT INTO conv_retired_generation (user_name,generation,retired_at) VALUES(?,?,?)').run('demo',demo.generation,Date.now());
  assert.notEqual((await card('use',h3)).status,200);
  assert.equal((await grant([{...demo,issued:1}])).status,409);
  assert.equal(sql.prepare('SELECT used FROM chat_reset_card').get().used,0);
});

for (const boundary of [monday, expiry]) {
  test('a hold cannot cross a weekly or Christmas boundary '+new Date(boundary).toISOString(),async t=>{
    const {grant,charge,card,begin,tick,balance} = await fixture(t,boundary-4500);
    await grant();
    charge();
    const h = await begin();
    tick(5000);
    charge(300000);
    const {limitMicros,resetsAt} = await balance();
    assert.equal(limitMicros,boundary===expiry ? 1000000 : 10000000);
    assert.equal((await card('use',h)).status,409);
    assert.equal((await card('use',h,'demo',{limitMicros,resetsAt})).status,409);
    assert.equal((await balance()).resetCards,1);
    const ready = await (await card('begin',undefined,'demo',{limitMicros,resetsAt})).json();
    tick(5000);
    const renewed = await (await card('use',ready.holdId,'demo',{limitMicros,resetsAt})).json();
    assert.equal(renewed.balanceMicros,limitMicros);
    assert.equal(renewed.resetsAt,resetsAt);
    tick(resetsAt-Date.now());
    const fresh = await balance();
    assert.equal(fresh.spentMicros,0);
    assert.equal(fresh.resetCards,0);
    assert.equal(fresh.resetsAt,resetsAt+7*86400000);
  });
}

test('retiring an account discards its cards, even if the username is reused',async t=>{
  const {request,grant,balance,account,sql} = await fixture(t);
  assert.equal((await grant([demo],3)).status,200);
  const r = await request('/api/user/delete',{expectedUsername:'demo',confirmation:'DELETE MY ACCOUNT'},{authorization:'Bearer demo'});
  assert.equal(r.status,200);
  assert.equal(sql.prepare('SELECT count(*) n FROM chat_reset_card').get().n,0);
  account('demo','replacement');
  assert.equal((await balance()).resetCards,0);
  assert.equal((await grant()).status,409);
  assert.equal((await grant([{...demo,generation:'replacement'}])).status,200);
  assert.equal((await balance()).resetCards,1);
});

test('an explicit 100-account grant succeeds once and has no effect on later registrations',async t=>{
  const {grant,users,account,sql} = await fixture(t);
  for (let i=0;i<98;i++) account('u'+String.fromCharCode(97+Math.floor(i/26),97+i%26),'gen-'+i);
  const batch = (await users()).map(({username,generation,cardsIssued})=>({username,generation,issued:cardsIssued}));
  assert.equal(batch.length,100);
  assert.equal((await grant(batch)).status,200);
  assert.equal((await grant(batch)).status,409);
  assert.equal(sql.prepare('SELECT SUM(issued-used) n FROM chat_reset_card').get().n,100);
  account('new','gen-new');
  assert.equal((await users()).find(u=>u.username==='new').resetCards,0);
});

test('cards can be saved across weekly resets and used more than once in a new week',async t=>{
  const {grant,tick,balance,card,charge} = await fixture(t);
  await grant([demo],2);
  tick(monday-holiday);
  const {resetsAt,limitMicros,resetCards} = await balance();
  assert.equal(resetCards,2);
  for (const left of [1,0]) {
    tick(1);
    charge(1200);
    const {holdId} = await (await card('begin',undefined,'demo',{resetsAt,limitMicros})).json();
    tick(5000);
    const data = await (await card('use',holdId,'demo',{resetsAt,limitMicros})).json();
    assert.equal(data.resetCards,left);
    assert.equal(data.resetsAt,resetsAt);
    assert.equal(data.balanceMicros,limitMicros);
  }
});

test('a reset card can clear Sunday usage still in the rolling window on Monday',async t=>{
  const now=Date.parse('2027-01-04T00:00:00+08:00');
  const {grant,charge,tick,balance,begin,card}=await fixture(t,now);
  await grant();
  tick(-1000);charge(300000);tick(1000);
  const before=await balance();
  assert.equal(before.balanceMicros,1000000);
  assert.equal(before.fiveHour.balanceMicros,0);
  const id=await begin();
  tick(5000);
  const after=await (await card('use',id)).json();
  assert.equal(after.resetCards,0);
  assert.equal(after.fiveHour.balanceMicros,300000);
  assert.equal(after.balanceMicros,1000000);
});
