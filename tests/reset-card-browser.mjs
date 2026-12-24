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
  localStorage.ds_notice_ver='V2.0-christmas-2026';
});
await context.route('**/*',async route=>{
  const req=route.request(), url=new URL(req.url()), p=url.pathname;
  // WebKit also intercepts the browser's local Blob media requests.
  if (url.protocol==='blob:' && url.origin===origin) return route.continue();
  if (url.origin!==origin) return route.abort();
  if (['/admin','/api/admin/login','/api/admin/users','/api/admin/reset-cards','/api/user/reset-card','/api/user/balance'].includes(p)){
    if (p==='/api/user/reset-card') actions.push(req.postDataJSON().action);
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
  }
  const button=page.locator('#useResetCard'), modal=page.locator('#userModal');
  const holdFraction=()=>button.evaluate(el=>Number(el.style.getPropertyValue('--hold')));
  await open();
  assert.equal((await page.innerText('#resetCardPanel')).trim(),'暂无重置卡');
  assert.ok(await button.isHidden());
  assert.ok(await page.isHidden('#previewCardAudio'));
  assert.ok(await button.isDisabled());
  await shot(modal,'no-cards');
  await page.click('#userModal .btn-close');

  await admin.bringToFront();
  await admin.click('.ucard[data-u="demo"] [data-a="card"]');
  assert.doesNotMatch(await admin.innerText('#grantNames'),/alice/);
  await admin.fill('#grantNumber','0');
  assert.ok(await admin.isDisabled('#grantConfirm'));
  await admin.fill('#grantNumber','2');
  await admin.evaluate(()=>document.activeElement.blur());
  await shot(admin.locator('#grantDialog'),'admin-issue');
  await admin.click('#grantConfirm');
  await admin.waitForFunction(()=>document.querySelector('#grantConfirm').hidden);
  assert.match(await admin.innerText('#grantResult'),/已向 1 人发放，共 2 张/);
  await admin.click('#grantCancel');
  await admin.waitForFunction(()=>document.querySelector('.ucard[data-u="demo"] .card-stock').innerText.includes('2 张'));
  assert.match(await admin.innerText('.ucard[data-u="alice"] .card-stock'),/剩余 0 张/);
  await shot(admin.locator('.ucard[data-u="demo"]'),'admin-user');
  console.log('admin grants and cancellation passed');
  await admin.close();

  await page.bringToFront();
  await open();
  const reset = await page.getAttribute('#balanceNext','datetime');
  assert.match(await page.innerText('#resetCardCount'),/剩余 2 张/);
  assert.ok(await button.isVisible());
  assert.ok(await page.isVisible('#resetCardHelp'));
  assert.ok(await button.isEnabled());
  for (const [width,height] of [[320,568],[375,812],[390,844]]){
    await page.setViewportSize({width,height});
    assert.ok(await modal.evaluate(el=>[el,el.firstElementChild,el.querySelector('#resetCardPanel'),el.querySelector('#useResetCard')]
      .every(e=>e.scrollWidth<=e.clientWidth+1)), 'content overflows on '+width);
    if (width===320) {
      assert.ok(await modal.evaluate(el=>el.firstElementChild.scrollHeight <= el.firstElementChild.clientHeight+1));
      await shot(modal,'small');
    }
  }
  await page.waitForTimeout(700);
  assert.ok(await page.isHidden('.credit-stars svg:first-child'));
  const sounds=()=>page.evaluate(()=>window.sounds);
  assert.deepEqual(await sounds(),[]);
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
  await shot(modal,'holding');
  await page.waitForFunction(()=>document.querySelector('#resetCardCount').textContent.includes('1 张'));
  await up();
  const duration=await page.evaluate(()=>window.firstCardUse);
  assert.ok(duration>=5000,'client sent the request at '+duration+' ms');
  assert.equal(await page.innerText('#balancePercent'),'100%');
  assert.equal(await page.getAttribute('#balanceNext','datetime'),reset);
  assert.ok(await button.isDisabled());
  assert.equal(fixture.sql.prepare('SELECT used FROM chat_reset_card').get().used,1);
  await page.waitForTimeout(750);
  assert.equal(await page.innerText('#balanceStatus'),'额度已恢复100%！');
  assert.equal(await page.locator('.credit-stars svg:visible').count(),3);
  await page.waitForFunction(()=>window.widths.at(-1)>.999);
  const {widths,confirmedAt}=await page.evaluate(()=>({widths:window.widths,confirmedAt:window.confirmedAt}));
  assert.ok(widths[0]<.3 && widths.at(-1)>.99 && widths.some(n=>n>.3 && n<.99),JSON.stringify(widths));
  assert.ok(widths.every((n,i)=>!i || widths[i-1]<=n+.001));
  const dings=(await sounds()).filter(([op,name])=>op==='start' && name==='ding');
  assert.equal(dings.length,1);
  assert.equal(dings[0][2],'media');
  assert.equal(await page.innerText('#cardAudioStatus'),'');
  assert.ok(dings[0][3]>=confirmedAt-10 && dings[0][3]<confirmedAt+500);
  console.log('verified rising sound, release, confirmation chime, three stars and rightward fill',widths.length);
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
  await page.click('#userModal .btn-close');
  // The sound preview works at full balance and cannot redeem a card.
  await open();
  const preview=page.locator('#previewCardAudio'), calls=actions.length;
  assert.ok(await preview.isEnabled());
  await preview.click();
  await page.waitForFunction(()=>window.sounds.at(-1)[0]==='start' && window.sounds.at(-1)[1]==='charge');
  await preview.click();
  await page.waitForFunction(()=>window.sounds.at(-1)[0]==='stop');
  assert.equal(await preview.getAttribute('aria-pressed'),'false');
  assert.equal(actions.length,calls);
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
  await page.waitForSelector('#resetCardPanel[data-empty]');
  await page.keyboard.up('Enter');
  assert.equal((await page.innerText('#resetCardPanel')).trim(),'暂无重置卡');
  assert.ok(await button.isHidden());
  assert.equal(await page.innerText('#balanceStatus'),'额度已恢复100%！');
  assert.equal(await page.locator('.credit-stars svg:visible').count(),3);
  assert.equal(await page.locator('#balancePanel').evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await page.waitForFunction(()=>window.sounds.filter(e=>e[0]==='start' && e[1]==='ding').length===2);
  assert.equal(await page.innerText('#balancePercent'),'100%');
  assert.ok(await page.isEnabled('#sendBtn'));
  assert.ok(await button.isDisabled());
  const fallback=(await sounds()).filter(e=>e[0]==='start').slice(-2);
  assert.deepEqual(fallback.map(e=>e.slice(1,3)),[['charge','running'],['ding','running']]);
  assert.ok(await preview.isHidden());
  assert.equal(await page.getAttribute('#balanceNext','datetime'),reset);
  assert.deepEqual(errors,[]);
  console.log('keyboard, restored chat and no browser errors passed');
} finally {
  await browser.close();
}
