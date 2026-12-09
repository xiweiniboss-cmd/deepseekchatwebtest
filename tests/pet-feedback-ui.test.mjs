import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const code = fs.readFileSync(new URL('../pet-feedback.js', import.meta.url), 'utf8');

// Exercise the real feedback entry point with deterministic viewport, frames, timers and transport.
function mountFeedback({session = false, challenge = false, unread = 0} = {}) {
  const ids = new Map(), listeners = {}, documentListeners = {}, frames = new Map(), timers = new Map(), calls = [];
  let seq = 0, hideCount = 0, x = 100, reads = 0, captcha;
  const node = (id='') => {
    const classes = new Set(), events = new Map();
    return { id, style:{}, value:'', hidden:id === 'clPetPrompt', offsetWidth:150, offsetHeight:65, children:[],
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
  const window = {document, innerWidth:480, innerHeight:720,
    colaTurnstile:{getSiteKey:async()=>challenge?'fixture':'',load:async()=>window.turnstile},
    turnstile:{render(_,opts){captcha=opts;return 'widget';},getResponse:()=>'',reset(){}},
    getDeviceId:()=>'', location:{href:'http://fixture.local/'}, performance:{now:()=>0},
    localStorage:{getItem:()=>session?'{"sessionId":"s","token":"t"}':null,setItem(){},removeItem(){}},
    fetch:async (url,opts)=>{calls.push({url,opts});return {ok:true,json:async()=>({ok:true,exists:true,humanRequired:challenge,unreadUser:unread})};},
    __dshClosurePet:{hideBubble(){hideCount++;}}, __dshPetBubbleMuteUntil:999,
    addEventListener:(k,f)=>(listeners[k]||=[]).push(f),
    requestAnimationFrame:f=>{frames.set(++seq,f);return seq;}, cancelAnimationFrame:id=>frames.delete(id),
    setTimeout:(f,ms)=>{timers.set(++seq,{f,ms});return seq;}, clearTimeout:id=>timers.delete(id)
  };
  window.window=window;
  vm.runInNewContext(code,window);
  return {el, document, frames, timers, calls, window, get reads(){return reads}, get hides(){return hideCount}, get captcha(){return captcha},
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
