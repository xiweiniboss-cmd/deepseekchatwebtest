// Local only. COLA_CHROMIUM=/usr/bin/chromium node tests/admin-health-browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cardFixture } from './reset-card-fixture.mjs';
const {chromium} = createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({executablePath:process.env.COLA_CHROMIUM || undefined,args:['--no-sandbox']});
const origin = 'https://cola.example';
const dir = process.env.COLA_SCREENSHOTS;
const f = cardFixture();
let calls = 0;
const errors = [];
globalThis.fetch = async (url, init) => {
  if (url.endsWith('/user/balance')) return Response.json({is_available:true,balance_infos:[{currency:'CNY',total_balance:58.67,topped_up_balance:58.67}]});
  calls++;
  if (url.endsWith('/search')) return Response.json({results:[{title:'DeepSeek',url:'https://example.org'}]});
  if (JSON.parse(init.body).model.endsWith('pro')) return new Response(null,{status:429});
  return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n');
};
try {
  const page = await browser.newPage({viewport:{width:1360,height:944}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack));
  const shot = async name => {
    await page.evaluate(()=>document.fonts.ready);
    if (dir) await page.screenshot({path:dir+'/'+name+'.png',fullPage:true});
  };
  await page.route('**/*',async route=>{
    const req = route.request();
    const u = new URL(req.url()), p = u.pathname;
    assert.equal(u.origin, origin);
    if (p.startsWith('/api/') || p==='/admin') {
      const r = await f.handle(new Request(req.url(), {method:req.method(), headers:await req.allHeaders(), body:req.postData()}));
      return route.fulfill({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()});
    }
    return route.fulfill({path:process.cwd()+p});
  });
  await page.goto(origin+'/admin');
  await shot('login');
  await page.fill('#ki', f.env.FEEDBACK_ADMIN_KEY);
  await page.click('#goBtn');
  await page.waitForSelector('.health-row');
  assert.equal(calls,0);
  assert.equal(await page.locator('.health-row').count(),3);
  await page.click('#healthProbe');
  await page.click('#probeDialog [value=cancel]');
  assert.equal(calls,0);
  const now = Date.now(), minute = Math.floor(now/60000);
  for (const [i,service] of ['flash','pro','search'].entries()) {
    for (let j=0;j<12-i;j++) {
      if (j===7) continue;
      const k = minute-5*j;
      f.sql.prepare('INSERT INTO model_health VALUES(?,?,?,?,?,?,?,?,?)')
        .run(service,k%60,k,6,j===3&&i===1 ? 5 : 6,6*[481,1240,582][i],now-300000*j,'ok',now-300000*j);
    }
  }
  await page.click('#healthRefresh');
  await page.waitForSelector('.chart .partial');
  await page.click('#healthProbe');
  await page.click('#probeDialog [value=run]');
  await page.waitForSelector('.check .fail');
  assert.equal(calls,3);
  assert.ok(await page.isDisabled('#healthProbe'));
  await shot('console');
  for (const width of [390,320,768,1024]) {
    await page.setViewportSize({width,height:900});
    for (const id of ['ov','us','bn','fb','sp']) {
      await page.click('[data-p='+id+']');
      if (id==="sp") await page.waitForSelector("#syspSave:enabled");
      if (width===390) await shot('mobile-'+id);
      const overflow = await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=1,'horizontal overflow '+width+' '+id+' '+overflow);
    }
  }
  assert.equal(calls,3);
  await page.click('[data-p=fb]');
  const status = page.locator('#feedbackStatus');
  const cards = page.locator('#fl .fcard');
  const record = {site:'[DeepSeek站]',t:Date.now(),text:'反馈测试'};
  f.data.set('fb_a',JSON.stringify({...record,id:'fb_a',files:[{key:'fb/a.png',name:'a.png',type:'image/png'}]}));
  f.data.set('fb_b',JSON.stringify({...record,id:'fb_b',files:[]}));
  f.data.set('fb_bad','{');
  f.env.FEEDBACK_BUCKET = {async delete() {throw new Error('offline');}};
  await page.click('#fbBtn');
  await cards.nth(1).waitFor();
  assert.match(await status.textContent(),/列表不完整/);
  page.on('dialog',dialog=>dialog.accept());
  await page.click('#bSelF');
  await page.click('#bDelF');
  await page.waitForSelector('#fl .feedback-warning');
  assert.equal(await cards.count(),1);
  assert.equal(await page.locator('#fl .sel').getAttribute('data-id'),'fb_a');
  assert.match(await status.textContent(),/已删除 1 条.*待清理 1 条.*重试/);
  assert.ok(f.data.has('fb_a') && !f.data.has('fb_b'));
  await shot('feedback-retry');
  const deleted = [];
  f.env.FEEDBACK_BUCKET.delete = async key=>deleted.push(key);
  await page.click('#bDelF');
  await cards.first().waitFor({state:'detached'});
  assert.deepEqual(deleted,['fb/a.png']);
  assert.ok(!f.data.has('fb_a'));
  assert.ok(await page.isDisabled('#bDelF'));
  assert.match(await status.textContent(),/已删除 1 条.*列表不完整/);
  f.data.delete('fb_bad');
  const list = f.env.FEEDBACK_KV.list;
  f.env.FEEDBACK_KV.list = async ()=>{throw new Error('offline');};
  await page.click('#fbBtn');
  await status.filter({hasText:'读取失败'}).waitFor();
  assert.doesNotMatch(await status.textContent(),/暂无反馈/);
  f.env.FEEDBACK_KV.list = list;
  await page.click('#fbBtn');
  await status.filter({hasText:'暂无反馈'}).waitFor();
  console.log('Feedback partial deletion, selection, retry, list error and empty state passed');
  assert.deepEqual(errors,[]);
  console.log('Admin login, health, paid confirmation, cooldown and responsive tabs passed');
} finally { await browser.close(); }
