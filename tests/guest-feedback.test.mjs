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

test('结束对话校验来源、入口和独立凭据，重试不清除记录和站长未读数', async t => {
  const {api,db,env}=fixture(t);
  const send=await api('send',{body:{body:'保留正文'},guest:true});
  const {sessionId,token}=await send.json();
  const cookie=send.headers.get('set-cookie').split(';')[0];
  const path='end?sessionId='+sessionId;
  const opts={body:{},guest:true,token};
  const read=()=>db.prepare('SELECT * FROM chat_sessions WHERE id=?').get(sessionId);
  assert.equal((await api(path)).status,405);
  assert.equal((await api(path,{...opts,guest:false})).status,403);
  assert.equal((await api(path,{...opts,token:'a'.repeat(48)})).status,403);
  assert.equal((await api(path,{...opts,token:null,cookie})).status,403);
  const foreign=await worker.fetch(new Request(origin+'/api/chat/'+path,{
    method:'POST',headers:{origin:'https://other.invalid','X-Chat-Entry':'welcome','X-Chat-Token':token}
  }),env,{});
  assert.equal(foreign.status,403);
  assert.equal(read().status,'open');
  const response=await api(path,opts);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const ended=await response.json();
  assert.equal(ended.status,'closed');
  assert.ok(ended.endedAt>0);
  assert.deepEqual(await (await api(path,opts)).json(),ended);
  assert.equal(read().status,'closed');
  assert.equal(read().unread_admin,1);
  const rejected=await api('send',{...opts,body:{body:'不要重开',sessionId}});
  assert.equal(rejected.status,409);
  assert.equal((await rejected.json()).code,'SESSION_CLOSED');
  const status=await (await api('status?sessionId='+sessionId,{token})).json();
  assert.equal(status.sessionStatus,'closed');
  assert.equal(status.endedAt,ended.endedAt);
  const messages=await (await api('messages?history=1&sessionId='+sessionId,{token})).json();
  assert.deepEqual(messages.messages.map(m=>m.body),['保留正文']);
  const next=await (await api('send',{guest:true,body:{body:'新问题'},ip:'192.0.2.9'})).json();
  assert.ok(next.ok);
  assert.notEqual(next.sessionId,sessionId);
  assert.equal(read().status,'closed');
});

test('历史摘要逐条校验凭据和站点，限制数量，不回传凭证，不自动标记已读', async t => {
  const {api,db}=fixture(t);
  const send=async(ip,body)=> (await api('send',{ip,body:{body}})).json();
  const a=await send('192.0.2.1','标题\n第一条'), b=await send('192.0.2.2','另一条记录');
  const one={sessionId:a.sessionId,token:a.token},two={sessionId:b.sessionId,token:b.token};
  const history=sessions=>api('history',{body:{sessions}});
  db.prepare("UPDATE chat_sessions SET unread_user=1,last_sender='admin',last_msg='回复' WHERE id=?").run(a.sessionId);
  const response=await history([one,{...two,token:a.token}]);
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const data=await response.json();
  assert.deepEqual(data.summaries,[{sessionId:a.sessionId,title:'标题 第一条',lastMessage:'回复',fromAdmin:true,unread:true}]);
  assert.equal(db.prepare('SELECT unread_user FROM chat_sessions WHERE id=?').get(a.sessionId).unread_user,1);
  assert.equal((await history(Array(21).fill(one))).status,400);
  assert.equal((await history([])).status,400);
  assert.equal((await api('history',{guest:true,body:{sessions:[one]}})).status,400);
  db.prepare("UPDATE chat_sessions SET site='another_site' WHERE id=?").run(b.sessionId);
  assert.deepEqual((await (await history([two])).json()).summaries,[]);
  assert.equal((await api('end?sessionId='+b.sessionId,{body:{},token:b.token})).status,403);
  assert.equal((await (await api('messages?history=1&sessionId='+b.sessionId,{token:b.token})).json()).exists,false);
});

test('历史详情从最新向前翻页，不漏不重，历史媒体 Cookie 不替换当前对话的 Cookie', async t => {
  const {api,db}=fixture(t);
  const post=ip=>{
    const body=new FormData();
    body.append('image',new Blob([Uint8Array.of(137,80,78,71,13,10,26,10)],{type:'image/png'}),'example.png');
    return api('send',{body,ip});
  };
  const a=await (await post('192.0.2.1')).json();
  const insert=db.prepare("INSERT INTO chat_messages(session_id,sender,body,created_at) VALUES(?,'admin',?,?)");
  for(let i=0;i<201;i++) insert.run(a.sessionId,'回复 '+i,Date.now());
  await api('end?sessionId='+a.sessionId,{body:{},token:a.token});
  const current=await post('192.0.2.2');
  const b=await current.json();
  const cookie=current.headers.get('set-cookie').split(';')[0];
  const history='messages?history=1&sessionId='+a.sessionId;
  const headers={token:a.token,cookie};
  assert.equal((await api(history,{token:b.token})).status,403);
  const response=await api(history,headers);
  assert.equal(response.headers.get('set-cookie'),null,'text-only history does not set a media cookie');
  const latest=await response.json();
  assert.equal(latest.hasEarlier,true);
  assert.equal(latest.messages.length,100);
  const more=async page=>(await api(history+'&beforeId='+page.messages[0].id,headers)).json();
  const previous=await more(latest);
  const first=await api(history+'&beforeId='+previous.messages[0].id,headers);
  const earliest=await first.json();
  const ck=first.headers.get('set-cookie');
  assert.match(ck,/^cl_chat_auth_history=.*HttpOnly; Secure; SameSite=Strict/);
  assert.ok(ck.includes('Path=/api/chat/file/'+a.sessionId+';'));
  assert.equal(previous.hasEarlier,true);
  assert.equal(earliest.hasEarlier,false);
  assert.deepEqual([...earliest.messages,...previous.messages,...latest.messages].map(m=>m.id),Array.from({length:202},(_,i)=>i+1));
  const all={cookie:cookie+'; '+ck.split(';')[0]};
  const file=item=>'file?sid='+item.sessionId+'&key='+encodeURIComponent(item.message.attKey);
  const archivedFile=item=>'file/'+item.sessionId+'?key='+encodeURIComponent(item.message.attKey);
  assert.equal((await api(archivedFile(a),all)).status,200);
  assert.equal((await api(file(a),all)).status,403);
  assert.equal((await api(file(b),all)).status,200);
  assert.equal((await api(archivedFile(b),all)).status,403);
});

test('附件上传时其他页面结束对话，拒绝写入并清理未引用附件', async t => {
  const {api,db,env}=fixture(t);
  const {sessionId,token}=await (await api('send',{body:{body:'上一条'}})).json();
  let uploaded='',removed='';
  env.FEEDBACK_BUCKET.put=async key=>{
    uploaded=key;
    await api('end?sessionId='+sessionId,{body:{},token});
  };
  env.FEEDBACK_BUCKET.delete=async key=>{removed=key;};
  const body=new FormData();
  body.set('sessionId',sessionId);
  body.set('image',new Blob([Uint8Array.of(137,80,78,71,13,10,26,10)],{type:'image/png'}),'image.png');
  const response=await api('send',{ip:'192.0.2.9',body,token});
  assert.equal(response.status,409);
  assert.ok(uploaded && uploaded===removed);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get().n,1);
  assert.equal(db.prepare('SELECT status FROM chat_sessions').get().status,'closed');
});
