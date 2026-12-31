import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const code = fs.readFileSync(new URL('../pet-feedback.js', import.meta.url), 'utf8');

// Exercise the real feedback entry point with deterministic viewport, frames, timers and transport.
function mountFeedback({session = false, challenge = false, unread = 0, guest = false, user = ''} = {}) {
  const ids = new Map(), listeners = {}, documentListeners = {}, frames = new Map(), timers = new Map(), calls = [];
  let change, seq = 0, hideCount = 0, x = 100, reads = 0, captcha;
  const node = (id='') => {
    const classes = new Set(), events = new Map();
    return { id, open:id === 'loginWrap' && guest, style:{setProperty(k,v){this[k]=v;}},
      showModal(){this.open=true;},close(){this.open=false;},setAttribute(k,v){this[k]=v;},
      toggleAttribute(k,on){if(on)this[k]='';else delete this[k];}, value:'', hidden:['clPetPrompt','clChatTsWrap'].includes(id), offsetWidth:150, offsetHeight:65, children:[],
      classList:{add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c),toggle(c,on){if(on)classes.add(c);else classes.delete(c);}},
      appendChild(a){this.children.push(a);return a;}, querySelector(){return null;}, focus(){}, removeAttribute(){},
      contains(target){return target === this || this.children.includes(target);},
      addEventListener(k,f){events.set(k,f);}, fire(k,e){return events.get(k)?.(e);},
      getBoundingClientRect(){reads++;return {left:x,top:100,bottom:170,width:100,height:70};}
    };
  };
  const el = id => { if (!ids.has(id)) ids.set(id,node(id)); return ids.get(id); };
  const document = {readyState:'complete',hidden:false,body:node(),createElement:()=>node(),getElementById:el,
    addEventListener:(k,f)=>(documentListeners[k]||=[]).push(f)};
  const storage = new Map();
  const key = 'cl_chat_sess_deepseek_v1';
  if (session) storage.set(key,JSON.stringify({sessionId:'ch_member', token:'member'}));
  const window = {document,AbortController,AbortSignal,authUser:user,authToken:user?'fixture':'',MutationObserver:class {constructor(fn){change=fn;}observe(){}}, innerWidth:480, innerHeight:720,
    colaTurnstile:{getSiteKey:async()=>challenge?'fixture':'',load:async()=>window.turnstile},
    turnstile:{render(_,opts){captcha=opts;return 'widget';},getResponse:()=>'',reset(){}},
    getDeviceId:()=>'', location:{href:'http://fixture.local/'}, performance:{now:()=>0},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    fetch:async (url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>({ok:true,exists:true,humanRequired:challenge,unreadUser:unread})};},
    __dshClosurePet:{hideBubble(){hideCount++;}}, __dshPetBubbleMuteUntil:999,
    addEventListener:(k,f)=>(listeners[k]||=[]).push(f),
    requestAnimationFrame:f=>{frames.set(++seq,f);return seq;}, cancelAnimationFrame:id=>frames.delete(id),
    setTimeout:(f,ms)=>{timers.set(++seq,{f,ms});return seq;}, clearTimeout:id=>timers.delete(id)
  };
  window.window=window;
  vm.runInNewContext(code,window);
  return {el, document, storage, setGuest(on){el('loginWrap').open=on;change();},frames, timers, calls, window, get reads(){return reads}, get hides(){return hideCount}, get captcha(){return captcha},
    fire(type,e={}){(listeners[type]||[]).forEach(f=>f(e));},
    doc(type,e={}){(documentListeners[type]||[]).forEach(f=>f(e));},
    move(n){x=n;}, frame(){const copy=[...frames.values()];frames.clear();copy.forEach(f=>f());},
    time(ms){for(const [id,t] of [...timers])if(t.ms===ms){timers.delete(id);t.f();}}
  };
}
const settle = () => new Promise(r=>setImmediate(r));
test('邀请气泡：静止无帧，拖动和滚动合为一次重定位；打开反馈/点外部均解除抑制', async () => {
  const h=mountFeedback();
  assert.equal(h.calls.length,0);
  h.fire('cola-pet-feedback');
  assert.equal(h.hides,1);
  assert.ok(h.document.body.classList.contains('cl-pet-feedback-open'));
  h.frame();
  assert.equal(h.reads,1);
  assert.equal(h.frames.size,0);
  for(let i=0;i<9;i++) h.fire('cola-pet-position');
  h.move(200);h.fire('scroll');
  assert.equal(h.frames.size,1);
  h.frame();
  assert.equal(h.el('clPetWrap').style.left,'175px');
  assert.equal(h.frames.size,0);
  h.el('clOpenChatBtn').onclick();
  assert.ok(h.el('clPetPrompt').hidden);
  assert.ok(!h.document.body.classList.contains('cl-pet-feedback-open'));
  assert.equal(h.window.__dshPetBubbleMuteUntil,0);
  h.el('clChatCloseBtn').onclick();
  h.fire('cola-pet-feedback');h.doc('pointerdown',{target:h.el('dsh-closure-pet')});
  assert.ok(!h.el('clPetPrompt').hidden);
  h.doc('pointerdown',{target:h.document.body});
  assert.ok(h.el('clPetPrompt').hidden);assert.equal(h.frames.size,0);
  await settle();
  assert.ok(h.calls.every(c=>!c.opts?.method || c.opts.method==='GET'));
});
test('已有会话仍能收到未读邀请，后台无轮询，回前台立即补查', async () => {
  const h=mountFeedback({session:true,unread:1});
  await settle();
  assert.match(h.el('clPromptText').textContent,/站长回复/);
  h.el('clOpenChatBtn').onclick();
  assert.ok([...h.timers.values()].some(t=>t.ms===2500));
  h.document.hidden=true;h.doc('visibilitychange');
  assert.ok(![...h.timers.values()].some(t=>t.ms===2500||t.ms===25000));
  const n=h.calls.length;h.document.hidden=false;h.doc('visibilitychange');
  assert.ok(h.calls.length>n);
  await settle();
});
test('反馈验证码超时或关闭时释放本次等待，不因迟到的回调发送旧消息', async () => {
  const h=mountFeedback({challenge:true});
  h.fire('cola-pet-feedback');h.el('clOpenChatBtn').onclick();await settle();
  const input=h.el('clChatInput'), form=h.el('clChatForm');
  input.value='fixture';
  form.fire('submit',{preventDefault(){}});await settle();
  assert.equal([...h.timers.values()].filter(t=>t.ms===90000).length,1);
  h.time(90000);await settle();
  assert.match(h.el('clToast').textContent,/验证/);
  form.fire('submit',{preventDefault(){}});await settle();
  h.el('clChatCloseBtn').onclick();await settle();
  assert.equal([...h.timers.values()].filter(t=>t.ms===90000).length,0);
  h.captcha.callback('late-fixture-token');await settle();
  assert.ok(h.calls.every(c=>c.url!=='/api/chat/send'));
});

test('首屏游客不读取会员会话，发信后单独保存，未读只提示在首屏入口', async () => {
  const h=mountFeedback({guest:true,session:true,unread:1});
  const memberKey='cl_chat_sess_deepseek_v1', guestKey='cl_chat_guest_deepseek_v1';
  const member=h.storage.get(memberKey);
  assert.equal(h.calls.length,0);
  h.el('entryChat').onclick();
  await settle();
  assert.equal(h.el('clGuestBadge').hidden,false);
  assert.equal(h.el('clChatTitle').textContent,'在线对话');
  assert.equal(h.calls[0].url,'/api/chat/status');
  const original=h.window.fetch;
  h.window.fetch=async(url,opts)=>{
    assert.equal(url,'/api/chat/send');
    assert.equal(opts.headers['X-Chat-Entry'],'welcome');
    assert.equal(opts.headers['X-Chat-Token'],undefined);
    assert.equal(JSON.parse(opts.body).sessionId,'');
    return Response.json({ok:true,sessionId:'ch_guest_test',token:'new',message:{id:4,body:'hello',sender:'user'}});
  };
  h.el('clChatInput').value='hello';
  h.el('clChatForm').fire('submit',{preventDefault(){}});
  await settle();
  assert.equal(JSON.parse(h.storage.get(guestKey)).token,'new');
  assert.equal(h.storage.get(memberKey),member);
  assert.equal(h.el('clChatMsgs').children.at(-1).children.at(-1).textContent,'游客');
  h.el('clChatCloseBtn').onclick();
  h.window.fetch=original;
  h.time(25000);await settle();
  assert.ok('data-unread' in h.el('entryChat'));
  assert.equal(h.el('clPetPrompt').hidden,true);
  h.el('entryChat').hidden=true;h.setGuest(true);
  assert.ok(![...h.timers.values()].some(t=>t.ms===25000));
  h.el('entryChat').hidden=false;h.setGuest(true);await settle();
  assert.ok([...h.timers.values()].some(t=>t.ms===25000));
  h.setGuest(false);await settle();
  assert.equal(h.el('clChatTitle').textContent,'在线反馈');
  assert.match(h.calls.at(-1).url,/sessionId=ch_member/);
  assert.equal(h.calls.at(-1).opts.headers['X-Chat-Token'],'member');
  h.setGuest(true);await settle();
  assert.match(h.calls.at(-1).url,/sessionId=ch_guest_test/);
  assert.equal(h.calls.at(-1).opts.headers['X-Chat-Token'],'new');
});

test('登录切换隔离游客草稿、异步回复和已关闭的验证码',async()=>{
  const h=mountFeedback({guest:true,challenge:true});
  h.el('entryChat').onclick();await settle();
  assert.equal(h.captcha,undefined,'empty conversation does not request a challenge');
  h.el('clChatInput').value='guest draft';
  h.el('clChatInput').fire('input');await settle();
  const stale=h.captcha;
  h.el('clChatForm').fire('submit',{preventDefault(){}});
  await settle();h.setGuest(false);await settle();
  assert.equal(h.el('clChatWrap').open,false);
  assert.equal(h.el('clChatInput').value,'');
  h.el('clOpenChatBtn').onclick();await settle();
  stale.callback('stale');await settle();
  assert.ok(h.calls.every(c=>c.url!=='/api/chat/send'));
  assert.equal(h.el('clGuestBadge').hidden,true);
  assert.equal(h.el('clChatTitle').textContent,'在线反馈');
});

test('游客发送完成时若已登录，只归档到游客会话，不替换会员的输入和消息', async()=>{
  const h=mountFeedback({guest:true});
  h.el('entryChat').onclick();await settle();
  const original=h.window.fetch;
  let finish;
  h.window.fetch=()=>new Promise(resolve=>{finish=resolve;});
  h.el('clChatInput').value='guest';
  h.el('clChatForm').fire('submit',{preventDefault(){}});
  await settle();h.window.fetch=original;
  h.setGuest(false);
  h.el('clOpenChatBtn').onclick();await settle();
  h.el('clChatInput').value='member draft';
  const rows=h.el('clChatMsgs').children.length;
  finish(Response.json({ok:true,sessionId:'ch_guest_late',token:'late',message:{id:9,sender:'user',body:'guest'}}));
  await settle();
  assert.equal(h.el('clChatMsgs').children.length,rows);
  assert.equal(h.el('clChatInput').value,'member draft');
  assert.equal(h.storage.has('cl_chat_sess_deepseek_v1'),false);
  assert.equal(JSON.parse(h.storage.get('cl_chat_guest_deepseek_v1')).sessionId,'ch_guest_late');
});

test('人机验证等待时改写消息，验证完成后不自动发送已编辑的草稿',async()=>{
  const h=mountFeedback({challenge:true});
  h.el('clOpenChatBtn').onclick();await settle();
  const input=h.el('clChatInput');
  input.value='原消息';input.fire('input');await settle();
  h.el('clChatForm').fire('submit',{preventDefault(){}});await settle();
  input.value='改过的消息';input.fire('input');
  h.captcha.callback('current-challenge');await settle();
  assert.ok(!h.calls.some(c=>c.url==='/api/chat/send'));
  assert.equal(input.value,'改过的消息');
  assert.equal(h.el('clChatSendBtn').disabled,false);
  assert.match(h.el('clToast').textContent,/重新发送/);
});

test('仅迁移启动时已登录的原会话，会员切换后各自查看，不混用结束记录',async()=>{
  const h=mountFeedback({session:true,user:'MemberA'});
  const key='cl_chat_sess_deepseek_v1:u:membera';
  assert.ok(h.storage.has(key));
  assert.ok(!h.storage.has('cl_chat_sess_deepseek_v1'));
  h.el('clOpenChatBtn').onclick();await settle();
  assert.equal(h.el('clEndBtn').disabled,false);
  const original=h.window.fetch;
  let finish;
  h.window.fetch=()=>new Promise(resolve=>{finish=resolve;});
  h.el('clEndBtn').onclick();
  const confirmation=h.el('clEndConfirm').onclick();
  h.window.fetch=original;
  h.setGuest(true);
  h.window.authUser='MemberB';
  h.setGuest(false);
  h.el('clOpenChatBtn').onclick();await settle();
  h.el('clChatInput').value='保留 B 的草稿';
  finish(Response.json({ok:true,status:'closed',endedAt:123}));
  await confirmation;
  assert.equal(h.el('clChatInput').value,'保留 B 的草稿');
  assert.equal(h.el('clEndBtn').disabled,true);
  assert.equal(h.storage.has(key),false);
  assert.equal(JSON.parse(h.storage.get(key+':history'))[0].endedAt,123);
  assert.equal(h.storage.has('cl_chat_sess_deepseek_v1:u:memberb:history'),false);
});

test('结束时存储权限被禁用，不向服务器发送结束请求，取消后继续原对话',async()=>{
  const h=mountFeedback({session:true});
  h.el('clOpenChatBtn').onclick();await settle();
  h.window.localStorage.setItem=()=>{throw new Error('quota');};
  h.el('clEndBtn').onclick();
  await h.el('clEndConfirm').onclick();
  assert.match(h.el('clEndError').textContent,/存储/);
  assert.ok(h.calls.every(({url})=>!url.includes('/end')));
  h.el('clEndCancel').onclick();
  assert.equal(h.el('clEndDialog').open,false);
  assert.equal(h.el('clEndBtn').disabled,false);
  assert.equal(h.storage.has('cl_chat_sess_deepseek_v1'),true);
});

test('确认丢失后重开从已结束状态恢复到历史，只保存一条凭据，保留草稿',async()=>{
  const h=mountFeedback({session:true});
  await settle();
  h.window.fetch=async url=>Response.json({ok:true,exists:true,
    ...(/sessionId/.test(url)?{sessionStatus:'closed',status:'closed',endedAt:987}:{}),messages:[]});
  h.el('clChatInput').value='草稿';
  h.el('clOpenChatBtn').onclick();await settle();
  const key='cl_chat_sess_deepseek_v1';
  assert.equal(h.storage.has(key),false);
  assert.deepEqual(JSON.parse(h.storage.get(key+':history')),[{sessionId:'ch_member',token:'member',endedAt:987}]);
  assert.equal(h.el('clChatInput').value,'草稿');
  assert.equal(h.el('clEndBtn').disabled,true);
  assert.equal(h.el('clChatStart').hidden,false);
});

test('其他标签页结束会话后，延迟返回的旧消息不出现在新会话',async()=>{
  const h=mountFeedback({session:true});
  await settle();
  let finish;
  const original=h.window.fetch;
  h.window.fetch=async (url,opts)=>url.includes('/messages')?new Promise(resolve=>{finish=resolve;}):original(url,opts);
  h.el('clOpenChatBtn').onclick();await settle();
  const key='cl_chat_sess_deepseek_v1';
  h.storage.delete(key);
  h.fire('storage',{key,newValue:null});
  finish(Response.json({ok:true,exists:true,messages:[{id:9,sender:'admin',body:'旧消息'}]}));
  await settle();
  assert.equal(h.el('clChatMsgs').children.length,0);
  assert.equal(h.el('clChatStart').hidden,false);
  assert.equal(h.el('clEndBtn').disabled,true);
  h.storage.set(key,JSON.stringify({sessionId:'ch_other',token:'second'}));
  h.fire('storage',{key,newValue:h.storage.get(key)});
  assert.equal(h.el('clEndBtn').disabled,false);
});
