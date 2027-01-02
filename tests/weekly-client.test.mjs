import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {setImmediate as tick} from 'node:timers/promises';
const source=['messages', 'account'].map(name =>
  readFileSync(new URL('../client/' + name + '.js', import.meta.url), 'utf8')).join('\n');
const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+a.length));
const monday=Date.parse('2027-01-04T00:00:00+08:00');
function data(time,remaining=0,estimated=false) {
  return {ok:true,serverTime:time,resetsAt:time<monday?monday:monday+604800000,
    spentMicros:1000000-remaining,balanceMicros:remaining,limitMicros:1000000,estimated};
}
function fixture(offset=0) {
  let mono=0,wall=monday+offset,id=0;
  const timers=new Map(), nodes={}, requests=[], events={};
  const $=name=>nodes[name]??={style:{setProperty(){},removeProperty(){}},dataset:{},removeAttribute(){},close(){this.open=false;}};
  const target={addEventListener(k,v){events[k]=v;}};
  const s={$,performance:{now:()=>mono},Date:class extends Date{static now(){return wall;}},
    document:{...target,hidden:false},window:target,authToken:'alice',sending:false,deletion:null,
    authHeaders(){return {};},AbortController,resetDeletion(){},
    setTimeout(f,ms){timers.set(++id,{f,at:mono+ms});return id;},clearTimeout(i){timers.delete(i);},
    fetch(url,{signal}){assert.equal(url,'/api/user/balance');return new Promise(resolve=>
      requests.push({signal,send:j=>resolve(Response.json(j))}));}};
  vm.createContext(s);
  vm.runInContext(section('function formatReceiptCost','function addMsgReceipt')+
    section('var balanceRequest =','// Keep the confirmation')+
    section('function closeUserModal','function doLogout'),s);
  $('userModal').open=true;
  return {s,requests,events,$,jump(ms,sleep=false){wall+=ms;if(!sleep) mono+=ms;},
    fire(){for(const [i,t] of timers) if(t.at<=mono){timers.delete(i);t.f();}}};
}
for(const delay of [0,1000,6000,10000]) for(const side of [-1,1]) {
  test('Monday '+side+'ms, response '+delay+'ms, skewed wall clock',async()=>{
    const {s,requests,jump,fire,$}=fixture(side*9876543210);
    const p=s.refreshUserBalance();
    jump(delay);
    requests[0].send(data(monday+side,side<0?0:1000000));
    await p;
    if(side<0){
      if(!delay){assert.ok(s.balancePauseTimer);jump(1);fire();}
      assert.equal(s.balancePauseTimer,null);
      assert.equal(requests.length,2);
      requests[1].send(data(monday+1,1000000));await tick();
    }
    assert.equal($('balanceMeter').value,1000000);
    assert.equal($('sendBtn').disabled,false);
    jump(10000);fire();assert.equal(requests.length,side<0?2:1);
  });
}
test('new balance before old denial, reverse order, and newer chat vs older GET',async()=>{
  const {s,requests,$,jump}=fixture();
  const old=s.startBalanceSample();
  const p=s.refreshUserBalance();jump(6000);
  requests[0].send(data(monday+1,999999));await p;
  s.updateChatPause(data(monday-1),old);
  assert.equal($('balanceMeter').value,999999);
  assert.equal(s.balancePauseTimer,null);
  s.resetBalance();
  s.updateChatPause(data(monday-1),s.startBalanceSample());
  assert.ok(s.balancePauseTimer);
  s.updateChatPause(data(monday+1,200000),s.startBalanceSample());
  assert.equal($('balancePercent').textContent,'20%');
  assert.equal(s.balancePauseTimer,null);
  const slow=s.refreshUserBalance();
  s.updateChatPause(data(monday+20),s.startBalanceSample());
  requests.at(-1).send(data(monday+10,1));await slow;
  assert.ok(s.balancePauseTimer);
  assert.equal($('balanceMeter').value,0);
});
test('uncertain asymmetric trip verifies once, including second ambiguous answer',async()=>{
  const {s,requests,jump,fire}=fixture();
  const sample=s.startBalanceSample();jump(10000);
  s.updateChatPause(data(monday-6000),sample);
  assert.equal(s.balancePauseTimer,null);
  jump(7000);requests[0].send(data(monday-2));await tick();fire();
  assert.equal(requests.length,1);assert.equal(s.balancePauseTimer,null);
});
test('suspend, delayed timer, close, session reset and ignored abort',async()=>{
  const {s,requests,jump,events,$}=fixture();
  s.updateChatPause(data(monday-2000),s.startBalanceSample());
  s.closeUserModal();
  s.document.hidden=true;events.visibilitychange();jump(90000,true);
  s.document.hidden=false;events.visibilitychange();
  assert.equal(s.balancePauseTimer,null);
  requests[0].send(data(monday+5000,123));await tick();
  assert.ok($('balanceDetails').hidden);
  $('userModal').open=true;
  const p=s.refreshUserBalance();s.closeUserModal();
  assert.ok(requests[1].signal.aborted);
  requests[1].send(data(monday+6000));await p;
  assert.equal(s.balancePauseTimer,null);
  $('userModal').open=true;
  const late=s.refreshUserBalance();s.resetBalance();s.authToken='bob';
  requests[2].send(data(monday+8000));await late;
  assert.equal(s.balanceStamp,null);assert.equal(s.balancePauseTimer,null);
});
test('estimate releases, at most one retry, even if still pending',async()=>{
  const {s,requests,jump,fire}=fixture();
  s.updateChatPause(data(monday,0,true),s.startBalanceSample());
  jump(2000);fire();assert.equal(s.balancePauseTimer,null);
  requests[0].send(data(monday+2000,0,true));await tick();
  jump(60000);fire();assert.equal(requests.length,1);assert.equal(s.balancePauseTimer,null);
});
test('late old denial does not cancel a newer in-flight balance verification',async()=>{
  const {s,requests,jump,$}=fixture();
  const chat=s.startBalanceSample();
  jump(6000);
  const fresh=s.refreshUserBalance();
  s.updateChatPause(data(monday-1),chat);
  assert.equal(requests.length,1);assert.equal(requests[0].signal.aborted,false);
  requests[0].send(data(monday+1,1000000));await fresh;
  assert.equal($('balanceMeter').value,1000000);assert.equal(s.balancePauseTimer,null);
});
test('throttled boundary timer and sleeping monotonic clock cannot reinstate the lock',async()=>{
  const {s,events,jump,requests,fire}=fixture(-864000000);
  const sample=s.startBalanceSample();
  s.updateChatPause(data(monday-5000),sample);
  jump(30000,true);events.focus();
  assert.equal(s.balancePauseTimer,null);
  requests[0].send(data(monday+25000,1));await tick();
  jump(6000);fire();s.updateChatPause(data(monday-1),sample);
  assert.equal(s.balancePauseTimer,null);assert.equal(requests.length,1);
});
test('Christmas ends before Monday, recheck an open panel and reject stale promo responses',async()=>{
  const end=Date.parse('2027-01-01T00:00:00+08:00');
  const {s,requests,jump,fire,$}=fixture(999999);
  const old=s.startBalanceSample();
  const promo={...data(end-1),christmasEndsAt:end,limitMicros:10000000,
    spentMicros:1500000,balanceMicros:8500000};
  const p=s.refreshUserBalance();
  requests[0].send(promo);await p;
  assert.equal($('balanceMeter').max,10000000);
  jump(1);fire();
  requests[1].send({...data(end),spentMicros:1500000});await tick();
  s.updateChatPause(promo,old);
  assert.equal($('balanceMeter').max,1000000);
  assert.equal($('balanceMeter').value,0);
  assert.ok(s.balancePauseTimer);
});

test('new five-hour boundary can precede Monday and re-enable sending without a weekly reset',async()=>{
  const {s,requests,jump,fire,$}=fixture();
  const now=monday-60000;
  s.updateChatPause(data(now,1000000),s.startBalanceSample());
  jump(1);
  s.updateChatPause({...data(now+1,700000),fiveHour:{balanceMicros:0,limitMicros:300000,nextAt:now+1001}},s.startBalanceSample());
  assert.ok(s.balancePauseTimer);
  assert.equal($('balancePercent').textContent,'70%');
  assert.equal($('shortPercent').textContent,'0%');
  jump(1000);fire();
  assert.equal(s.balancePauseTimer,null);
  requests[0].send({...data(now+1001,700000),fiveHour:{balanceMicros:150000,limitMicros:300000,nextAt:now+2000}});
  await tick();
  assert.equal($('shortPercent').textContent,'50%');
  assert.equal($('balancePercent').textContent,'70%');
});
