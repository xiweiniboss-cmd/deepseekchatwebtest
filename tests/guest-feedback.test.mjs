import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker from '../_worker.js';

const origin = 'https://deepseekchatkele.pages.dev';
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE chat_sessions(id TEXT PRIMARY KEY, token_hash, site, page, ip, country, region, city,
      device_id, ua, status, unread_admin, unread_user, last_msg, last_sender, last_msg_at, created_at, updated_at);
    CREATE TABLE chat_messages(id INTEGER PRIMARY KEY, session_id, sender, body, att_key, att_type, att_name, att_size, created_at);
    CREATE TABLE chat_presence(k TEXT PRIMARY KEY, last_seen);
    CREATE TABLE rate_counter(k TEXT PRIMARY KEY, n INTEGER, last INTEGER, exp INTEGER);
    CREATE TABLE blocklist(type, value);
  `);
  const files = new Map();
  const env = {
    TURNSTILE_DISABLED: '1',
    PARSE_DB: {
      prepare(sql, args = []) {
        return {
          bind: (...values) => this.prepare(sql, values),
          first: () => db.prepare(sql).get(...args),
          all: () => ({ results: db.prepare(sql).all(...args) }),
          run: () => db.prepare(sql).run(...args)
        };
      }
    },
    FEEDBACK_BUCKET: {
      async put(key, stream, {httpMetadata}) { files.set(key, {body:await new Response(stream).arrayBuffer(),httpMetadata}); },
      async get(key) { return files.get(key); }
    }
  };
  function api(path, {body, token, cookie, guest = false, ip = '192.0.2.5'} = {}) {
    const headers = {origin,'cf-connecting-ip': ip};
    if (guest) headers['X-Chat-Entry']='welcome';
    if (token) headers['X-Chat-Token']=token;
    if (cookie) headers.cookie=cookie;
    if (body && !(body instanceof FormData)) {
      headers['content-type']='application/json';
      body=JSON.stringify(body);
    }
    return worker.fetch(new Request(origin+'/api/chat/'+path,{method:body?'POST':'GET',body,headers}),env,{});
  }
  return {api,db,env};
}

test('游客与原反馈共用收件箱，凭证、回复与附件独立', async t => {
  const {api,db}=fixture(t);
  const member=await api('send',{body:{body:'会员',guest:true}});
  const m=await member.json();
  assert.ok(m.ok);
  assert.doesNotMatch(m.sessionId,/^ch_guest_/);
  const memberCookie=member.headers.get('set-cookie').split(';')[0];
  assert.match(memberCookie,/^cl_chat_auth=/);

  const body=new FormData();
  body.append('image',new Blob([Uint8Array.of(137,80,78,71,13,10,26,10)],{type:'image/png'}),'screenshot.png');
  const visitor=await api('send',{guest:true,body,ip:'192.0.2.6',cookie:memberCookie});
  const v=await visitor.json();
  assert.ok(v.ok);
  assert.match(v.sessionId,/^ch_guest_/);
  assert.equal(db.prepare('SELECT site FROM chat_sessions WHERE id=?').get(v.sessionId).site,'deepseek');
  const set=visitor.headers.get('set-cookie');
  assert.match(set,/^cl_chat_guest_auth=.*HttpOnly; Secure; SameSite=Strict/);
  const both=memberCookie+'; '+set.split(';')[0];
  const file='file?sid='+v.sessionId+'&key='+encodeURIComponent(v.message.attKey);
  assert.equal((await api(file,{cookie:both})).status,200);
  assert.equal((await api(file,{cookie:memberCookie})).status,403);

  db.prepare("INSERT INTO chat_messages(session_id,sender,body) VALUES(?,'admin','给游客的回复')").run(v.sessionId);
  const messages=id=>'messages?sessionId='+id;
  const a=await (await api(messages(v.sessionId),{cookie:both})).json();
  const b=await (await api(messages(m.sessionId),{cookie:both})).json();
  assert.deepEqual(a.messages.map(row=>row.body),['','给游客的回复']);
  assert.deepEqual(b.messages.map(row=>row.body),['会员']);
  assert.equal((await api(messages(v.sessionId),{token:m.token})).status,403);
  const wrong=await api('send',{guest:true,body:{sessionId:m.sessionId,body:'混用'},cookie:both});
  assert.equal(wrong.status,403);
});

test('新游客独立建会话，要求验证且不绕过原有发送频率限制', async t => {
  const {api,db,env}=fixture(t);
  const send=ip=>api('send',{ip,guest:true,body:{body:'请问如何注册？'}});
  env.TURNSTILE_DISABLED='0';
  env.TURNSTILE_SECRET_KEY='fixture';
  assert.equal((await (await send()).json()).code,'HUMAN_REQUIRED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_sessions').get().n,0);
  env.TURNSTILE_DISABLED='1';
  const a=await (await send()).json();
  assert.match(a.sessionId,/^ch_guest_/);
  assert.equal((await send()).status,429);
  const b=await (await send('192.0.2.6')).json();
  assert.match(b.sessionId,/^ch_guest_/);
  assert.notEqual(a.sessionId,b.sessionId);
  assert.equal((await api('messages?sessionId='+a.sessionId,{token:b.token})).status,403);
});
