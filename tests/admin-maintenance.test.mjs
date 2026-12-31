import test from 'node:test';
import assert from 'node:assert/strict';
import { cardFixture } from './reset-card-fixture.mjs';

const origin = 'https://cola.example';
async function admin(t) {
  const f = cardFixture();
  t.after(() => f.sql.close());
  let cookie = '';
  async function call(path, method = 'GET', body, headers = {}) {
    const response = await f.handle(new Request(origin + '/api/admin/' + path, {
      method, headers:{origin, cookie, 'content-type':'application/json', ...headers},
      body:JSON.stringify(body),
    }));
    return {status:response.status, headers:response.headers, ...await response.json()};
  }
  const login = await call('login', 'POST', {key:f.env.FEEDBACK_ADMIN_KEY});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  return {call, data:f.data, kv:f.env.FEEDBACK_KV};
}
const ip = {type:'ip', value:'192.0.2.3'};
const device = {type:'device', value:'local-device'};

test('黑名单单项和批量共用字段，兼容旧页面的解除请求', async t => {
  const {call, data} = await admin(t);
  const items = [ip, device];
  for (const rows of [items, items.map(({type:t,value:v}) => ({t,v}))]) {
    const result = await call('blacklist', 'POST', {items:[...items, ip]});
    assert.equal(result.applied, 2);
    assert.equal((await call('blacklist', 'DELETE', {items:rows})).applied, 2);
    assert.ok(!data.has('blackip_' + ip.value) && !data.has('blackdev_' + device.value));
  }
  assert.equal((await call('blacklist', 'POST', device)).applied, 1);
  assert.equal((await call('blacklist?type=device&value=local-device', 'DELETE')).applied, 1);
  assert.deepEqual((await call('blacklist')).list, []);
});

test('整批校验，拒绝空请求、超限、错误类型和未登录操作', async t => {
  const {call, data} = await admin(t);
  const ban = {username:'demo',days:1};
  for (const [path, method, body] of [
    ['blacklist','POST',{items:[ip, {type:'other',value:'x'}]}],
    ['blacklist','POST',{items:Array(101).fill(ip)}],
    ['blacklist','DELETE',{items:[]}],
    ['ban','POST',{bans:[ban, {username:'alice',days:true}]}],
    ['ban','POST',{bans:Array(101).fill(ban)}],
    ['ban','DELETE',{usernames:[]}],
  ]) {
    const result = await call(path, method, body);
    assert.equal(result.status, 400);
    assert.equal(result.applied, 0);
  }
  assert.equal((await call('blacklist', 'POST', ip, {cookie:''})).status, 403);
  assert.equal((await call('ban', 'POST', ban, {origin:'https://elsewhere.example'})).status, 403);
  assert.ok(!data.has('blackip_' + ip.value) && !data.has('ban_demo'));
});

test('部分写入后中断，返回已成功的数量，读取故障不伪装成空列表', async t => {
  const {call, data, kv} = await admin(t);
  const put = kv.put;
  kv.put = async (key, value) => {
    if (key.startsWith('blackdev_')) throw new Error('offline');
    return put(key, value);
  };
  const result = await call('blacklist', 'POST', {items:[ip,device,{type:'ip',value:'192.0.2.5'}]});
  assert.equal(result.status, 503);
  assert.equal(result.ok, false);
  assert.equal(result.applied, 1);
  assert.ok(!data.has('blackip_192.0.2.5'));
  const get = kv.get;
  kv.get = key => {
    if (Array.isArray(key) || key.startsWith('blackip_')) throw new Error('read failed');
    return get(key);
  };
  assert.equal((await call('blacklist')).status, 503);
  kv.list = async () => { throw new Error('list failed'); };
  assert.equal((await call('bans')).status, 503);
});

test('跨页读取封禁，按 100 键分组，略过过期项并标明不完整的数据', async t => {
  const {call, kv, data} = await admin(t);
  const now = Date.now();
  for (let i=0; i<105; i++) data.set('ban_user'+i, JSON.stringify({t:now-i, days:1, until:now+86400000}));
  data.set('ban_expired', JSON.stringify({until:now-1000,days:1}));
  data.set('ban_bad', '{');
  data.set('blackdev_old', 'blocked');
  const list = kv.list, get = kv.get, batches = [];
  kv.list = async ({prefix, cursor}) => {
    const {keys} = await list({prefix});
    if (prefix !== 'ban_') return {keys,list_complete:true};
    if (!cursor) return {keys:keys.slice(0,102),list_complete:false,cursor:'page-2'};
    assert.equal(cursor, 'page-2');
    return {keys:keys.slice(102),list_complete:true};
  };
  kv.get = key => { if (Array.isArray(key)) batches.push(key.length); return get(key); };
  const result = await call('bans');
  assert.equal(result.list.length, 105);
  assert.equal(result.list[0].username, 'user0');
  assert.equal(result.list.at(-1).username, 'user104');
  assert.equal(result.incomplete, true);
  assert.deepEqual(batches, [100,2,5]);
  assert.equal((await call('blacklist')).list[0].value, 'old');
  kv.list = async () => ({keys:[], list_complete:false, cursor:'unchanged'});
  assert.equal((await call('bans')).status, 503);
});

test('封禁与解封均返回去重数量，封禁过期时间跟随记录', async t => {
  const {call, kv, data} = await admin(t);
  const put = kv.put, exp = new Map();
  kv.put = (key,value,options) => { exp.set(key,options?.expiration); return put(key,value); };
  const demo = {username:'demo',days:5,reason:' test '};
  assert.equal((await call('ban','POST',{bans:[demo,demo,{username:'alice',days:1}]})).applied, 2);
  const entry = JSON.parse(data.get('ban_demo'));
  assert.equal(entry.reason,'test');
  assert.equal(entry.until-entry.t,5*86400000);
  assert.equal(exp.get('ban_demo'),Math.ceil(entry.until/1000));
  assert.equal((await call('ban','DELETE',{usernames:['demo','alice']})).applied, 2);
  assert.deepEqual((await call('bans')).list,[]);
});

test('价格、提示词读取失败和无效表单不能清除或覆盖已有设置', async t => {
  const {call, kv, data} = await admin(t);
  const {defaults, pricing} = await call('pricing');
  assert.deepEqual({...defaults,holidays:[]}, pricing);
  const original = {...pricing, flash_out:8, holidays:['2026-12-31']};
  assert.equal((await call('pricing','POST',original)).ok, true);
  for (const fields of [{peak_mult:0.5},{search:'-1'},{flash_hit:'1bad'},{pro_miss:''},{pro_out:null}]) {
    assert.equal((await call('pricing','POST',{...pricing,...fields})).status,400);
  }
  assert.equal((await call('pricing','POST',{})).status,400);
  assert.deepEqual(JSON.parse(data.get('pricing2')),original);
  data.set('sysprompt','keep');
  assert.equal((await call('sysprompt','POST',{})).status,400);
  assert.equal(data.get('sysprompt'),'keep');
  const get = kv.get;
  kv.get = key => {
    if (['sysprompt','pricing2'].includes(key)) throw new Error('offline');
    return get(key);
  };
  for (const path of ['sysprompt','pricing']) {
    const result = await call(path);
    assert.equal(result.status,503);
    assert.equal(result.ok,false);
    assert.equal(result.headers.get('cache-control'),'no-store');
  }
  assert.equal((await call('sysprompt','POST',{prompt:''})).ok,true);
  assert.ok(!data.has('sysprompt'));
});
