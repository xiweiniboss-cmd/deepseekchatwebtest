// Optional end-to-end test with Playwright and local fixtures only.
// COLA_PLAYWRIGHT=/path/to/playwright-core COLA_CHROMIUM=/path/to/chromium node tests/reset-card-browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cardFixture } from './reset-card-fixture.mjs';
const {chromium,webkit,devices} = createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const wk = process.env.COLA_WEBKIT;
const browser = wk ? await webkit.launch({executablePath:wk}) :
  await chromium.launch({executablePath:process.env.COLA_CHROMIUM || undefined,args:['--no-sandbox']});
const root = process.cwd(), origin = 'https://cola.example';
const context = await browser.newContext({...devices['iPhone 13'],viewport:{width:390,height:844},
  deviceScaleFactor:2,serviceWorkers:'block'});
const fixture = cardFixture();
const errors = [], actions = [];
let pendingUse;
const screenDir = process.env.COLA_SCREENSHOTS;
async function shot(locator,name){
  if (screenDir) await locator.screenshot({path:path.join(screenDir,name+'.png')});
}
context.on('page',p=>p.on('pageerror',err=>{errors.push(err.message); console.error(err.message);}));
context.setDefaultTimeout(8000);
await context.addInitScript(()=>{
  if (location.origin !== 'https://cola.example') return;
  // Observe playback after native decoding and user activation, without
  // replacing the AudioContext or any buffers with mocks.
  window.sounds = [];
  const play = HTMLMediaElement.prototype.play, seen = new WeakSet();
  HTMLMediaElement.prototype.play = function(...args){
    if (this instanceof HTMLAudioElement && (this.src.startsWith('blob:') || this.src.includes('/sounds/reset-'))) {
      if (window.blockCardMedia) return Promise.reject(new DOMException('Test media restriction','NotAllowedError'));
      if (!seen.has(this)) {
        seen.add(this);
        for (const event of ['playing','pause']) this.addEventListener(event,()=>{
          if (this.muted || !this.volume || !Number.isFinite(this.duration)) return;
          window.sounds.push([event==='playing'?'start':'stop',this.duration>4?'charge':'ding','media',performance.now()]);
        });
      }
    }
    return play.apply(this,args);
  };
  const proto = AudioBufferSourceNode.prototype;
  for (const op of ['start','stop']) {
    const original = proto[op];
    proto[op] = function(...args) {
      const result = original.apply(this,args);
      const seconds = this.buffer?.duration || 0;
      if (Math.abs(seconds-5)<.12 || Math.abs(seconds-1.2)<.12)
        window.sounds.push([op,seconds>4?'charge':'ding',this.context.state,performance.now()]);
      return result;
    };
  }
  localStorage.ds_token='demo';
  localStorage.ds_user='demo';
  localStorage.ds_flash_1214_seen='1'; localStorage.ds_notice_ver='new-year-2027';
});
await context.route('**/*',async route=>{
  const req=route.request(), url=new URL(req.url()), p=url.pathname;
  // WebKit also intercepts the browser's local Blob media requests.
  if (url.protocol==='blob:' && url.origin===origin) return route.continue();
  if (url.origin!==origin) return route.abort();
  if (['/admin','/api/admin/login','/api/admin/users','/api/admin/reset-cards','/api/user/reset-card','/api/user/balance'].includes(p)){
    if (p==='/api/user/reset-card') {
      const {action}=req.postDataJSON();
      actions.push(action);
      if (action==='use' && pendingUse) await pendingUse.promise;
    }
    const headers=await req.allHeaders();
    if (wk && !headers.cookie) headers.cookie=(await context.cookies(origin)).map(c=>c.name+'='+c.value).join('; ');
    const r = await fixture.handle(new Request(req.url(), {method:req.method(),headers,body:req.postData()}));
    // WebKit does not propagate Set-Cookie from an intercepted response.
    if (wk && p==='/api/admin/login' && r.ok) {
      const [name,value]=r.headers.get('set-cookie').split(';')[0].split('=');
      await context.addCookies([{name,value,url:origin+'/',httpOnly:true,secure:true,sameSite:'Strict'}]);
    }
    return route.fulfill({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()});
  }
  const json = j => route.fulfill({json:j});
  if (p==='/api/admin/balance') return json({ok:true,balances:[]});
  if (p==='/api/convs') return json({ok:true,convs:[]});
  if (p==='/api/chat-load') return json({ok:true,activeTasks:0,registered:2,online:1,working:0,statsMs:1,updatedAt:Date.now()});
  if (p==='/api/pricing-period') return json({period:'peak',serverTime:0,nextChangeAt:8*3600000});
  if (p.startsWith('/api/')) return json({ok:true,siteKey:'',adminOnline:false});
  const file=path.join(root,p==='/'?'index.html':p);
  return fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.abort();
});
try {
  const admin = await context.newPage();
  await admin.goto(origin+'/admin');
  await admin.fill('#ki',fixture.env.FEEDBACK_ADMIN_KEY);
  await admin.click('#goBtn');
  await admin.click('[data-p="us"]');
  await admin.waitForSelector('.ucard[data-u="demo"]');
  const stock = admin.locator('.ucard[data-u="demo"] .card-stock');
  assert.match(await stock.innerText(),/剩余 0 张/);
  assert.ok(await admin.isDisabled('#bGrantU'));
  await admin.click('#bSelU');
  await admin.click('#bGrantU');
  assert.match(await admin.innerText('#grantNames'),/demo/);
  assert.match(await admin.innerText('#grantNames'),/alice/);
  await admin.fill('#grantNumber','2');
  assert.match(await admin.innerText('#grantResult'),/共 4 张/);
  await shot(admin.locator('#grantDialog'),'admin-batch');
  await admin.click('#grantCancel');
  await admin.click('#bCanU');
  assert.equal(fixture.sql.prepare('SELECT count(*) n FROM chat_reset_card').get().n,0);

  const quota = await (await fixture.handle(new Request(origin+'/api/user/balance',{headers:{authorization:'Bearer demo'}}))).json();
  fixture.charge(Math.round(quota.limitMicros*.72));
  const page = await context.newPage();
  await page.goto(origin+'/');
  await page.evaluate(()=>document.fonts.ready);
  async function open(){
    await page.click('#userBadge');
    await page.waitForSelector('#resetCardPanel');
    // The hold button is the only control even with cards at full balance.
    assert.deepEqual(await page.locator('#resetCardPanel button').evaluateAll(nodes=>nodes.map(n=>n.id)),['useResetCard']);
  }
  const button=page.locator('#useResetCard'), modal=page.locator('#userModal');
  const panel=page.locator('#resetCardPanel');
  const state=()=>panel.getAttribute('data-state');
  const holdFraction=()=>button.evaluate(el=>Number(el.style.getPropertyValue('--hold')));
  await open();
  assert.equal((await page.innerText('#resetCardPanel')).trim(),'暂无重置卡');
  assert.ok(await button.isHidden());
  assert.ok(await button.isDisabled());
  assert.equal(await state(),'empty');
  await shot(modal,'no-cards');
  await page.click('#userModal .btn-close');

  await admin.bringToFront();
  const edit = admin.locator('.ucard[data-u="demo"] [data-a="card"]');
  const dialog = admin.locator('#grantDialog');
  assert.equal(await edit.innerText(),'重置卡数量');
  async function openQuantity(current) {
    await edit.click();
    assert.equal(await admin.innerText('#grantTitle'),'重置卡数量');
    assert.equal(await admin.innerText('#grantNames'),'demo · 当前剩余 '+current+' 张');
    assert.equal(await admin.inputValue('#grantNumber'),String(current));
    assert.ok(await admin.isDisabled('#grantConfirm'));
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  async function saveQuantity(value,preview,name) {
    await admin.fill('#grantNumber',String(value));
    assert.match(await admin.innerText('#grantResult'),preview);
    assert.equal(await admin.innerText('#grantConfirm'),value===0?'确认清空':'保存修改');
    assert.ok(await admin.isEnabled('#grantConfirm'));
    await admin.evaluate(()=>document.activeElement.blur());
    await shot(dialog,name);
    await admin.click('#grantConfirm');
    await admin.waitForFunction(()=>document.querySelector('#grantConfirm').hidden);
    assert.equal(await admin.isVisible('#grantConfirm'),false,'CSS must respect the completed grant state');
    assert.match(await admin.innerText('#grantResult'),new RegExp('已将 demo 的重置卡数量设为 '+value+' 张'));
    await admin.click('#grantCancel');
    await admin.waitForFunction(n=>document.querySelector('.ucard[data-u="demo"] .card-stock').innerText==='重置卡剩余 '+n+' 张',value);
  }
  await openQuantity(0);
  for (const invalid of ['','-1','1.5','9007199254740992']) {
    await admin.fill('#grantNumber',invalid);
    assert.ok(await admin.isDisabled('#grantConfirm'));
  }
  await saveQuantity(10,/增加 10 张/,'admin-issue');
  await admin.setViewportSize({width:320,height:568});
  await openQuantity(10);
  await admin.fill('#grantNumber','0');
  assert.equal(await admin.innerText('#grantConfirm'),'确认清空');
  await admin.click('#grantCancel');
  await openQuantity(10);
  await saveQuantity(3,/收回 7 张/,'admin-reduce');
  await admin.setViewportSize({width:390,height:844});
  await openQuantity(3);
  await saveQuantity(0,/清空全部 3 张/,'admin-clear');
  await openQuantity(0);
  await saveQuantity(2,/增加 2 张/,'admin-restock');
  assert.match(await admin.innerText('.ucard[data-u="alice"] .card-stock'),/剩余 0 张/);
  await shot(admin.locator('.ucard[data-u="demo"]'),'admin-user');
  // The multi-select action is still additive, even for just one selection.
  await stock.click();
  await admin.click('#bGrantU');
  assert.equal(await admin.innerText('#grantTitle'),'发放额度重置卡');
  assert.equal(await admin.inputValue('#grantNumber'),'1');
  assert.equal(await admin.innerText('#grantConfirm'),'确认发放');
  await admin.fill('#grantNumber','0');
  assert.ok(await admin.isDisabled('#grantConfirm'));
  await admin.click('#grantCancel');
  console.log('admin set, cancel, reduce, clear, restock and batch dialog passed');
  await admin.close();

  await page.bringToFront();
  await open();
  assert.equal(await page.innerText('#shortPercent'),'0%');
  assert.ok(await page.isVisible('#shortFull'));
  assert.ok(await page.isVisible('#weekSchedule'));
  const weeklyReset = await page.getAttribute('#weekReset time','datetime');
  assert.equal(weeklyReset,new Date(quota.resetsAt).toISOString());
  assert.match(await page.innerText('#resetCardCount'),/剩余 2 张/);
  assert.ok(await button.isVisible());
  assert.ok(await page.isVisible('#resetCardHelp'));
  assert.ok(await button.isEnabled());
  for (const [width,height] of [[320,568],[568,320],[812,375],[375,812],[390,844]]){
    await page.setViewportSize({width,height});
    assert.ok(await modal.evaluate(el=>[el,el.firstElementChild,el.querySelector('#resetCardPanel'),el.querySelector('#useResetCard')]
      .every(e=>e.scrollWidth<=e.clientWidth+1)), 'content overflows on '+width);
    assert.ok(await modal.evaluate(el=>el.firstElementChild.scrollHeight<=el.firstElementChild.clientHeight+1),
      'the complete account dialog should fit on '+width+'x'+height);
    if (width>height) {
      assert.ok(await panel.evaluate(el=>el.getBoundingClientRect().left>=document.querySelector('#balancePanel').getBoundingClientRect().right));
    }
    if (width===320) await shot(modal,'small');
    if (width===812) await shot(modal,'landscape');
  }
  await page.waitForTimeout(700);
  assert.ok(await page.isHidden('.credit-stars svg:first-child'));
  const sounds=()=>page.evaluate(()=>window.sounds);
  assert.deepEqual(await sounds(),[]);
  assert.equal(await state(),'ready');
  assert.ok(await page.isVisible('.reset-tickets'));
  assert.ok(await page.isHidden('.reset-dial'));
  await shot(modal,'ready');
  const box=await button.boundingBox(), x=box.x+box.width/2, y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.waitForTimeout(470);
  assert.ok((await holdFraction())>0);
  await page.waitForFunction(()=>window.sounds.length>0);
  assert.deepEqual((await sounds()).map(e=>e.slice(0,3)),[['start','charge','media']]);
  await page.mouse.up();
  assert.equal(await holdFraction(),0);
  assert.equal(await state(),'ready');
  assert.ok(await page.isHidden('.reset-dial'));
  assert.match(await button.innerText(),/长按 5 秒/);
  await page.waitForFunction(()=>window.sounds.at(-1)[0]==='stop');
  assert.deepEqual((await sounds()).at(-1).slice(0,2),['stop','charge']);
  await page.mouse.down();
  await page.mouse.move(x,box.y-12);
  await page.mouse.up();
  assert.equal(await holdFraction(),0);
  await button.focus();
  await page.keyboard.down('Space');
  await page.waitForTimeout(200);
  await page.keyboard.up('Space');
  assert.equal(await holdFraction(),0);
  assert.ok(!actions.includes('use'));
  assert.equal(fixture.sql.prepare('SELECT used FROM chat_reset_card').get().used,0);

  // A failed start must return to a usable ticket, never a stale timer or checkmark.
  await page.route('**/api/user/reset-card',route=>{
    assert.equal(route.request().postDataJSON().action,'begin');
    return route.fulfill({status:503,json:{ok:false,error:'请稍后重试'}});
  },{times:1});
  const rechecked=page.waitForResponse(r=>r.url()===origin+'/api/user/balance');
  await page.keyboard.down('Space');
  await page.waitForSelector('#resetCardStatus[data-error]');
  await page.keyboard.up('Space');
  await rechecked;
  assert.equal(await state(),'ready');
  assert.ok(await button.isEnabled());
  assert.ok(await page.isHidden('.reset-dial'));
  assert.equal(await page.innerText('#resetCardCount'),'剩余 2 张');
  assert.equal(await page.innerText('#resetCardStatus'),'请稍后重试');
  await page.click('#userModal .btn-close');
  await open();
  assert.equal(await page.innerText('#resetCardStatus'),'');
  assert.ok(!(await sounds()).some(e=>e[1]==='ding'));
  assert.ok(await page.isHidden('.credit-stars svg:first-child'));
  await page.evaluate(()=>{
    const bar=document.querySelector('#balanceFill'), panel=document.querySelector('#balancePanel');
    const ratio=()=>bar.getBoundingClientRect().width/bar.parentElement.getBoundingClientRect().width;
    window.widths=[ratio()];
    new MutationObserver(()=>{
      if (!panel.hasAttribute('data-refilled')) return;
      window.confirmedAt=performance.now();
      function sample(){
        widths.push(ratio());
        if (widths.at(-1)<.999 && performance.now()-confirmedAt<2800) requestAnimationFrame(sample);
      }
      sample();
    }).observe(panel,{attributes:true,attributeFilter:['data-refilled']});
  });
  // Chromium's native touch dispatch checks Safari-sized layouts and pointer capture.
  const cdp = !wk && await context.newCDPSession(page);
  const down=()=>cdp?cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]}):page.mouse.down();
  const up=()=>cdp?cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}):page.mouse.up();
  await page.mouse.move(x,y);
  await button.evaluate(el=>{
    el.addEventListener('pointerdown',()=>window.testDown=performance.now(),{capture:true,once:true});
    const fetchOriginal=window.fetch;
    window.fetch=function(endpoint,opts){
      if (endpoint==='/api/user/reset-card' && JSON.parse(opts.body).action==='use' && !window.firstCardUse)
        window.firstCardUse=performance.now()-window.testDown;
      return fetchOriginal.call(window,endpoint,opts);
    };
  });
  pendingUse=Promise.withResolvers();
  await down();
  await page.waitForTimeout(2400);
  const fraction=await holdFraction();
  assert.ok(fraction>0.4 && fraction<0.7, 'halfway progress '+fraction);
  const fill=await button.evaluate(el=>{
    const st=getComputedStyle(el,'::before');
    return [parseFloat(st.transformOrigin),new DOMMatrix(st.transform).a];
  });
  assert.equal(fill[0],0);
  assert.ok(fill[1]>0.4 && fill[1]<0.7);
  assert.ok(!actions.includes('use'));
  assert.equal(await state(),'holding');
  assert.match(await page.innerText('#resetCardTip'),/松开.*取消/);
  assert.ok(await panel.evaluate(el=>{
    const button=el.querySelector('button'), arc=el.querySelector('#resetArc');
    const progress=Number(button.style.getPropertyValue('--hold'));
    return Math.abs(100 - parseFloat(arc.style.strokeDashoffset) - progress*100)<0.01 &&
      Number(el.querySelector('#resetSeconds').textContent)===Math.ceil(5*(1-progress)) &&
      el.querySelector('.reset-dial').getBoundingClientRect().bottom<button.getBoundingClientRect().top;
  }), 'the countdown and button should agree and stay readable above the finger');
  await shot(modal,'holding');
  await page.waitForSelector('#resetCardPanel[data-state="pending"]');
  await up();
  assert.equal(await button.getAttribute('aria-busy'),'true');
  assert.ok(await button.isDisabled());
  assert.ok(await page.isHidden('.reset-check'));
  assert.equal(await page.innerText('#resetCardCount'),'剩余 2 张');
  assert.ok(!(await sounds()).some(e=>e[1]==='ding'));
  await shot(modal,'pending');
  pendingUse.resolve();
  pendingUse=null;
  await page.waitForSelector('#resetCardPanel[data-state="restored"]');
  assert.equal(await page.innerText('#resetCardCount'),'剩余 1 张');
  assert.ok(await page.isVisible('.reset-check'));
  const duration=await page.evaluate(()=>window.firstCardUse);
  assert.ok(duration>=5000,'client sent the request at '+duration+' ms');
  assert.equal(await page.innerText('#balancePercent'),'100%');
  assert.equal(await page.innerText('#shortPercent'),'100%');
  assert.equal(await page.locator('.quota-schedule:visible').count(),0);
  assert.equal(await page.locator('.quota-schedule time[datetime]').count(),0);
  assert.ok(await button.isDisabled());
  assert.equal(fixture.sql.prepare('SELECT used FROM chat_reset_card').get().used,1);
  await page.waitForTimeout(750);
  assert.equal(await page.innerText('#balanceStatus'),'');
  assert.equal(await page.locator('.credit-stars svg:visible').count(),6);
  await page.waitForFunction(()=>window.widths.at(-1)>.999);
  const {widths,confirmedAt}=await page.evaluate(()=>({widths:window.widths,confirmedAt:window.confirmedAt}));
  assert.ok(widths[0]<.3 && widths.at(-1)>.99 && widths.some(n=>n>.3 && n<.99),JSON.stringify(widths));
  assert.ok(widths.every((n,i)=>!i || widths[i-1]<=n+.001));
  const dings=(await sounds()).filter(([op,name])=>op==='start' && name==='ding');
  assert.equal(dings.length,1);
  assert.equal(dings[0][2],'media');
  assert.equal(await page.innerText('#cardAudioStatus'),'');
  assert.ok(dings[0][3]>=confirmedAt-10 && dings[0][3]<confirmedAt+500);
  console.log('verified rising sound, release, confirmation chime, stars on both meters and rightward fill',widths.length);
  await shot(modal,'restored');
  await page.setViewportSize({width:320,height:568});
  assert.ok(await modal.evaluate(el=>el.firstElementChild.scrollHeight<=el.firstElementChild.clientHeight+1));
  await shot(modal,'restored-small');
  await page.setViewportSize({width:1366,height:720});
  assert.ok(await modal.evaluate(el=>el.firstElementChild.scrollHeight<=el.firstElementChild.clientHeight+1));
  console.log('hold progress, touch or mouse, cancellation and quota passed',fraction);
  await page.click('#userModal .btn-close');
  await page.setViewportSize({width:1280,height:850});
  await page.emulateMedia({reducedMotion:'reduce'});
  await open();
  assert.equal(await page.innerText('#balancePercent'),'100%');
  assert.ok(await page.isHidden('.credit-stars svg:first-child'));
  assert.equal(await page.innerText('#balanceStatus'),'');
  assert.equal(await state(),'full');
  assert.equal(await button.getAttribute('aria-busy'),null);
  assert.ok(await button.isHidden());
  assert.ok(await page.isHidden('#resetCardHelp'));
  assert.equal(await page.innerText('#resetCardCount'),'剩余 1 张');
  assert.equal(await page.locator('.quota-schedule:visible').count(),0);
  assert.doesNotMatch(await modal.innerText(),/额度已满|额度已恢复|后重置|后全部恢复/);
  assert.ok(await button.isDisabled());
  await shot(modal,'full');
  assert.equal(fixture.sql.prepare('SELECT used FROM chat_reset_card').get().used,1);
  assert.equal((await sounds()).filter(e=>e[0]==='start' && e[1]==='ding').length,1);
  await page.click('#userModal .btn-close');
  // Exercise the Web Audio fallback for the second redemption.
  await page.evaluate(()=>{ window.blockCardMedia=true; });
  fixture.charge(11000000);
  await open();
  assert.equal(await page.innerText('#balancePercent'),'0%');
  assert.ok(await page.isDisabled('#sendBtn'));
  await button.focus();
  await page.keyboard.down('Enter');
  await page.waitForSelector('#resetCardPanel[data-state="holding"]');
  assert.equal(await panel.evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await page.waitForSelector('#resetCardPanel[data-state="restored"]');
  await page.keyboard.up('Enter');
  assert.equal(await page.innerText('#resetCardTitle'),'已使用 1 张重置卡');
  assert.equal(await page.innerText('#resetCardCount'),'剩余 0 张');
  assert.ok(await page.isVisible('.reset-check'));
  assert.equal(await panel.evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await shot(modal,'last-card');
  assert.ok(await button.isHidden());
  assert.equal(await page.innerText('#balanceStatus'),'');
  assert.equal(await page.locator('.credit-stars svg:visible').count(),6);
  assert.equal(await page.locator('#balancePanel').evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await page.waitForFunction(()=>window.sounds.filter(e=>e[0]==='start' && e[1]==='ding').length===2);
  assert.equal(await page.innerText('#balancePercent'),'100%');
  assert.ok(await page.isEnabled('#sendBtn'));
  assert.ok(await button.isDisabled());
  const fallback=(await sounds()).filter(e=>e[0]==='start').slice(-2);
  assert.deepEqual(fallback.map(e=>e.slice(1,3)),[['charge','running'],['ding','running']]);
  assert.equal(await page.innerText('#shortPercent'),'100%');
  await page.click('#userModal .btn-close');
  await open();
  assert.equal(await state(),'empty');
  assert.equal((await panel.innerText()).trim(),'暂无重置卡');
  assert.ok(await button.isHidden());
  assert.deepEqual(errors,[]);
  console.log('keyboard, restored chat and no browser errors passed');
} finally {
  await browser.close();
}
