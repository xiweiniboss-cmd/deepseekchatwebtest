// COLA_CHROMIUM=/path/to/chromium node tests/feedback-browser.mjs
// Or set COLA_WEBKIT to a local Playwright WebKit executable. All requests stay in this fixture.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const {chromium,webkit}=createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const browser=process.env.COLA_WEBKIT ? await webkit.launch({executablePath:process.env.COLA_WEBKIT}) :
  await chromium.launch({executablePath:process.env.COLA_CHROMIUM || undefined});
const page=await browser.newPage({hasTouch:true, viewport:{width:390,height:844},serviceWorkers:'block'});
page.setDefaultTimeout(7000);
const errors=[], sends=[];
page.on('pageerror',e=>errors.push(e.message));
const loc=selector=>page.locator(selector);
const origin='https://feedback.example';
let id=0, incoming=[], hold, fail=false, endCalls=0, historyCalls=0;
const archived=Array.from({length:103},(_,i)=>({id:i+1,sender:i%2?'admin':'user',body:'历史消息 '+(i+1),createdAt:Date.now()}));
Object.assign(archived.at(-1),{attKey:'archived image',attName:'archived.webp',attType:'image/webp'});
const status={ok:true,exists:true,adminOnline:true,humanRequired:false,humanVerified:true};
await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if (url.protocol==='blob:') return route.continue();
  if (url.origin!==origin) return route.abort();
  if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/closure-on-cola.css"><link rel="stylesheet" href="/pet-feedback.css">
    <dialog id="loginWrap"></dialog><button id="entryChat">在线对话</button>
    <button id="dsh-closure-pet-hit">联系站长</button>
    <script>window.getDeviceId=()=>'';window.colaTurnstile={getSiteKey:async()=>''};</script>
    <script defer src="/pet-feedback.js"></script>`});
  if (['/closure-on-cola.css','/pet-feedback.css','/pet-feedback.js'].includes(url.pathname)) {
    return route.fulfill({path:'.'+url.pathname});
  }
  if (url.pathname==='/api/chat/status') return route.fulfill({json:status});
  if (url.pathname==='/api/chat/end') {
    endCalls++;
    assert.equal(req.method(),'POST');
    assert.equal(url.searchParams.get('sessionId'),'ch_member');
    assert.equal(req.headers()['x-chat-token'],'fixture');
    if (fail) return route.fulfill({status:503,json:{ok:false}});
    return route.fulfill({json:{ok:true,status:'closed',endedAt:Date.now()}});
  }
  if (url.pathname==='/api/chat/history') {
    historyCalls++;
    assert.deepEqual(req.postDataJSON().sessions,[{sessionId:'ch_member',token:'fixture'}]);
    if (fail) return route.fulfill({status:503,json:{ok:false}});
    return route.fulfill({json:{ok:true,summaries:[{sessionId:'ch_member',title:'<b>记录标题</b>',lastMessage:'收到',fromAdmin:true,unread:true}]}});
  }
  if (url.pathname==='/api/chat/messages' && url.searchParams.has('history')) {
    assert.equal(req.headers()['x-chat-token'],'fixture');
    assert.equal(url.searchParams.get('sessionId'),'ch_member');
    const before=Number(url.searchParams.get('beforeId')) || Infinity;
    const rows=archived.filter(m=>m.id<before);
    return route.fulfill({json:{ok:true,exists:true,hasEarlier:rows.length>100,messages:rows.slice(-100)}});
  }
  if (url.pathname==='/api/chat/messages') return route.fulfill({json:{...status,messages:incoming.splice(0)}});
  if (url.pathname==='/api/chat/file' || url.pathname==='/api/chat/file/ch_member') return route.fulfill({contentType:'image/webp',body:readFileSync('welcome/cloud.webp')});
  if (url.pathname==='/api/chat/send') {
    sends.push(req);
    if (hold) await hold.promise;
    if (fail) return route.fulfill({status:503,json:{ok:false,error:'测试失败'}});
    const attachment=req.headers()['content-type'].includes('multipart');
    const message={id:++id,sender:'user',createdAt:Date.now(),body:attachment?'附图':req.postDataJSON().body};
    if (attachment) Object.assign(message,{attKey:'test image',attName:'test.webp',attType:'image/webp'});
    return route.fulfill({json:{...status,sessionId:'ch_member',token:'fixture',message}});
  }
  return route.abort();
});
const input=loc('#clChatInput'), send=loc('#clChatSendBtn');
const waitMotion=()=>loc('#clChatSheet').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
const openMember=async()=>{
  await page.evaluate(()=>window.dispatchEvent(new Event('cola-pet-feedback')));
  await loc('#clOpenChatBtn').click();
  await waitMotion();
};
async function visibleInside(el) {
  assert.ok(await el.evaluate(node=>{
    const r=node.getBoundingClientRect();
    return r.width>0 && r.height>0 && r.top>=0 && r.bottom<=innerHeight+1 &&
      r.left>=0 && r.right<=innerWidth+1 && node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }),el.toString());
}
try {
  await page.goto(origin);
  await openMember();
  await loc('#clChatOnlineTag.on').waitFor();
  assert.ok(await send.isDisabled());
  assert.ok(await loc('#clChatStart').isVisible());
  assert.ok(await loc('#clEndBtn').isDisabled());
  await loc('#clHistoryBtn').tap();
  await loc('#clHistoryEmpty').waitFor();
  assert.equal(historyCalls,0);
  await loc('#clHistoryBack').tap();
  await loc('#clTopicIdea').tap();
  await input.press('End');
  await page.keyboard.insertText('保留这段正文');
  await loc('#clTopicAccount').tap();
  assert.match(await input.inputValue(),/^我想咨询额度与重置卡：保留这段正文$/);
  await loc('#clTopicAccount').tap();
  assert.equal(await input.inputValue(),'保留这段正文');
  assert.equal(sends.length,0,'selecting a topic only edits the draft');
  await input.fill('开头\n第二行\n第三行\n第四行');
  assert.ok((await input.boundingBox()).height>80);
  await input.fill('字'.repeat(2000));
  assert.equal(await loc('#clLength').textContent(),'2000 / 2000');
  await input.fill('草稿');
  await page.keyboard.press('Escape');
  await loc('#clChatWrap').waitFor({state:'hidden'});
  await openMember();
  assert.equal(await input.inputValue(),'草稿');
  for (const [width,height] of [[320,568],[844,390],[360,240],[1280,800]]) {
    await page.setViewportSize({width,height});
    // WebKit can deliver visualViewport.resize one frame after the layout viewport changes.
    await page.waitForFunction(h=>clChatWrap.clientHeight===h,height);
    await waitMotion();
    await visibleInside(input);
    await visibleInside(send);
    await visibleInside(loc('#clChatCloseBtn'));
    await visibleInside(loc('#clHistoryBtn'));
    await visibleInside(loc('#clEndBtn'));
    assert.ok(await loc('#clChatSheet').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await input.press('Shift+Enter');
  assert.equal(sends.length,0);
  await input.fill('失败后保留');
  fail=true;
  await input.press('Enter');
  await loc('#clToast').waitFor();
  assert.match(await loc('#clToast').innerText(),/发送失败/);
  assert.equal(await input.inputValue(),'失败后保留');
  fail=false;
  hold=Promise.withResolvers();
  const req=page.waitForRequest('**/api/chat/send');
  await send.click();
  await req;
  assert.ok(await send.isDisabled());
  assert.ok(await loc('#clEndBtn').isDisabled());
  assert.ok(await loc('#clHistoryBtn').isDisabled());
  await input.fill('下一条草稿');
  hold.resolve();
  await loc('.cl-msg.is-user').waitFor();
  assert.equal(await input.inputValue(),'下一条草稿');
  assert.ok(await loc('#clChatStart').isHidden());
  await page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File(['abc'],'foo.txt',{type:'text/plain'}));
    clChatSheet.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true}));
    if (clDropHint.hidden) throw Error('drop overlay missing');
    clChatSheet.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
  });
  assert.ok(await loc('#clDropHint').isHidden());
  assert.ok(await loc('#clChatPick').isHidden());
  assert.match(await loc('#clToast').innerText(),/图片和视频/);
  await loc('#clImgInput').setInputFiles('welcome/cloud.webp');
  await loc('#clPickImg').waitFor();
  await loc('#clPickClear').click();
  assert.ok(await loc('#clChatPick').isHidden());
  await page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File(['test'],'屏幕录制.mp4',{type:'video/mp4'}));
    clChatSheet.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
  });
  assert.ok(await loc('.cl-pick-video').isVisible());
  assert.match(await loc('#clPickName').innerText(),/录制/);
  await loc('#clImgInput').setInputFiles('welcome/cloud.webp');
  await send.click();
  await loc('.cl-open-image').waitFor();
  assert.equal(sends.length,3);
  assert.match(sends.at(-1).headers()['content-type'],/multipart/);
  await loc('.cl-open-image').focus();
  await page.keyboard.press('Enter');
  await loc('#clImgZoom.show').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'clImgZoomClose');
  await page.keyboard.press('Escape');
  await loc('#clImgZoom').waitFor({state:'hidden'});
  assert.ok(await loc('.cl-open-image').evaluate(el=>document.activeElement===el));
  assert.ok(await loc('#clChatWrap').isVisible());
  await page.setViewportSize({width:320,height:568});
  const reply=body=>({id:++id,sender:'admin',body,createdAt:Date.now()});
  incoming.push(...Array.from({length:20},(_,i)=>reply('回复 '+i)),reply('a'.repeat(2000)));
  await page.waitForFunction(()=>document.querySelectorAll('.is-admin').length===21);
  await page.waitForFunction(()=>clChatMsgs.scrollHeight-clChatMsgs.scrollTop-clChatMsgs.clientHeight<5);
  assert.ok(await loc('#clChatMsgs').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await loc('#clChatMsgs').evaluate(el=>el.scrollTop=0);
  await loc('#clJump').waitFor();
  incoming.push(reply('新的回复'));
  await page.waitForFunction(()=>clJumpLabel.textContent==='有新消息');
  assert.equal(await loc('#clChatMsgs').evaluate(el=>el.scrollTop),0);
  await loc('#clJump').tap();
  await loc('#clJump').waitFor({state:'hidden'});
  // Closing the overlay, cancelling the end dialog and retrying never discard the draft.
  await input.fill('下一次再发');
  await loc('#clImgInput').setInputFiles('welcome/cloud.webp');
  await loc('#clEndBtn').tap();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'clEndCancel');
  await page.keyboard.press('Escape');
  await loc('#clEndDialog').waitFor({state:'hidden'});
  assert.equal(endCalls,0);
  await loc('#clEndBtn').tap();
  fail=true;
  await loc('#clEndConfirm').tap();
  await loc('#clEndError:not(:empty)').waitFor();
  assert.ok(await loc('#clEndDialog').isVisible());
  assert.ok(await page.evaluate(()=>!!localStorage.getItem('cl_chat_sess_deepseek_v1')));
  fail=false;
  await loc('#clEndConfirm').tap();
  await loc('#clChatStart').waitFor();
  assert.equal(endCalls,2);
  assert.ok(await loc('#clEndBtn').isDisabled());
  assert.equal(await input.inputValue(),'下一次再发');
  assert.ok(await loc('#clChatPick').isVisible());
  assert.equal(await loc('#clChatMsgs .cl-msg').count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('cl_chat_sess_deepseek_v1')),null);
  assert.deepEqual(await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('cl_chat_sess_deepseek_v1:history'))[0]).sort()),['endedAt','sessionId','token']);
  fail=true;
  await loc('#clHistoryBtn').tap();
  await loc('#clHistoryMore').waitFor();
  fail=false;
  await loc('#clHistoryMore').tap();
  await loc('.cl-record-unread').waitFor();
  assert.equal(await loc('.cl-record-title').innerText(),'<b>记录标题</b>');
  await loc('.cl-history-row').tap();
  await loc('#clHistoryMsgs .cl-msg').nth(99).waitFor();
  assert.ok(await input.isHidden());
  assert.equal(await loc('#clHistoryMsgs .cl-bub').first().innerText(),'历史消息 4');
  const media=loc('#clHistoryMsgs .cl-c-img');
  assert.match(await media.getAttribute('src'),/\/api\/chat\/file\/ch_member\?key=/);
  assert.doesNotMatch(await media.getAttribute('src'),/fixture/);
  await media.tap();
  await loc('#clImgZoom.show').waitFor();
  await page.keyboard.press('Escape');
  await loc('#clImgZoom').waitFor({state:'hidden'});
  await loc('#clHistoryEarlier').click();
  await loc('#clHistoryMsgs .cl-msg').nth(102).waitFor();
  assert.equal(await loc('#clHistoryMsgs .cl-bub').first().innerText(),'历史消息 1');
  assert.equal(await loc('#clHistoryMsgs .cl-day').count(),1);
  assert.equal(await loc('#clHistoryMsgs .cl-msg').count(),103);
  await page.keyboard.press('Escape');
  await loc('#clHistoryIndex').waitFor();
  assert.ok(await loc('.cl-record-unread').isHidden());
  assert.ok(await loc('.cl-history-row').evaluate(el=>document.activeElement===el));
  await page.keyboard.press('Escape');
  await input.waitFor();
  assert.equal(await input.inputValue(),'下一次再发');
  assert.ok(await loc('#clChatPick').isVisible());
  assert.equal(sends.length,3);
  await page.reload();
  await openMember();
  await loc('#clHistoryBtn').tap();
  await loc('.cl-history-row').tap();
  await loc('#clHistoryMsgs .cl-msg').first().waitFor();
  await loc('#clHistoryResume').tap();
  await input.waitFor();
  assert.equal(historyCalls,3);
  assert.ok(await loc('#clEndBtn').isDisabled());
  await page.emulateMedia({reducedMotion:'reduce'});
  await loc('#clChatCloseBtn').tap();
  await page.evaluate(()=>loginWrap.showModal());
  await loc('#entryChat').evaluate(el=>el.click());
  await loc('#clGuestBadge').waitFor();
  assert.ok(await loc('#clChatStart').isVisible());
  assert.equal(await loc('.cl-msg').count(),0);
  assert.equal(await input.inputValue(),'');
  assert.equal(await loc('#clChatSheet').evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await loc('#clHistoryBtn').tap();
  await loc('#clHistoryEmpty').waitFor();
  assert.equal(historyCalls,3,'guest must not fetch member records');
  assert.equal(await loc('#clHistoryPane').evaluate(el=>el.getAnimations({subtree:true}).length),0);
  assert.deepEqual(errors,[]);
  console.log('PASS topics, layouts, draft safety, send/retry, drops, preview, new replies, end/cancel/retry, history, reload, pagination, guest isolation, reduced motion');
} finally {
  hold?.resolve();
  await browser.close();
}
