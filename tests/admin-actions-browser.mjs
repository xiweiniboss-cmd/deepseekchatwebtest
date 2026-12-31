// Local only. COLA_CHROMIUM=/usr/bin/chromium node tests/admin-actions-browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cardFixture } from './reset-card-fixture.mjs';
const {chromium} = createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const origin = 'https://cola.example';
const f = cardFixture();
const demo = {g:'test-generation',ph:'fixture',ip:'192.0.2.5',dev:'device-a'};
f.data.set('user_demo', JSON.stringify(demo));
f.data.set('pricing2',JSON.stringify({flash_hit:0.6, holidays:['2026-12-31']}));
f.data.set('sysprompt','原提示词');
for (let i=0; i<104; i++) f.data.set('blackdev_dev'+i,'{}');
f.data.set('blackip_192.0.2.1','{}');

const errors = [], alerts = [], calls = [];
const requests = name => calls.filter(c => c.path === '/api/admin/' + name);
const writes = name => requests(name).filter(c => c.method !== 'GET');
const failed = new Set();
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({is_available:true,balance_infos:[]});
const browser = await chromium.launch({executablePath:process.env.COLA_CHROMIUM || undefined,args:['--no-sandbox']});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const tab = id => page.click('[data-p='+id+']');
  const user = name => page.locator('.ucard[data-u="'+name+'"]');
  const ready = () => page.waitForFunction(() => !moderationBusy);
  const delayed = new Map();
  page.on('pageerror',error => errors.push(error.message));
  page.on('dialog',dialog => {
    if (dialog.type() === 'alert') alerts.push(dialog.message());
    return dialog.accept(dialog.type() === 'prompt' ? '1' : undefined);
  });
  await page.route('**/*',async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    assert.equal(url.origin,origin);
    if (path !== '/admin' && !path.startsWith('/api/')) return route.fulfill({path:process.cwd()+path});
    const method = req.method();
    calls.push({path,method,body:!path.endsWith('/login') && req.postData() ? req.postDataJSON() : null});
    if (failed.has(method+' '+path)) return route.fulfill({status:503,json:{ok:false,error:'模拟故障'}});
    if (path.endsWith('/user-convs')) {
      const name = url.searchParams.get('user');
      if (delayed.has(name)) await delayed.get(name);
      return route.fulfill({json:{ok:true, convs:[{id:'conv',title:name+' 的内容'}]}});
    }
    const response = await f.handle(new Request(req.url(), {method,headers:await req.allHeaders(),body:req.postData()}));
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto(origin+'/admin');
  await page.fill('#ki',f.env.FEEDBACK_ADMIN_KEY);
  await page.evaluate(() => {
    const button = document.getElementById('goBtn');
    button.click();
    button.click();
    document.getElementById('ki').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  });
  await page.waitForSelector('#prSave:enabled');
  assert.equal(writes('login').length,1);
  assert.equal(writes('reconcile').length,1);
  assert.equal(await page.inputValue('#ki'),'');
  assert.equal(await page.inputValue('#pr_fh'),'0.6');
  await page.click('#prDef');
  assert.equal(await page.inputValue('#pr_hd'),'2026-12-31');
  assert.equal(await page.inputValue('#pr_fh'),'0.02');
  await page.fill('#pr_sr','1bad');
  await page.click('#prSave');
  assert.equal(writes('pricing').length,0);
  await page.fill('#pr_sr','6');
  await page.click('#prSave');
  await page.waitForSelector('#prSave:enabled');
  assert.equal(JSON.parse(f.data.get('pricing2')).search,6);

  await tab('sp');
  await page.waitForSelector('#syspSave:enabled');
  failed.add('POST /api/admin/sysprompt');
  await page.fill('#sysp','新提示词');
  await page.click('#syspSave');
  await page.waitForSelector('#syspSave:enabled');
  assert.equal(await page.inputValue('#sysp'),'新提示词');
  assert.equal(f.data.get('sysprompt'),'原提示词');
  failed.clear();
  await page.click('#syspSave');
  await page.waitForSelector('#syspSave:enabled');
  assert.equal(f.data.get('sysprompt'),'新提示词');

  const note = "一行\n两行\n三行\n<b>原文</b>";
  const filename = "旅伴's <附件>.txt";
  f.data.set('fb_sample',JSON.stringify({id:'fb_sample',text:note,t:Date.now(),site:'[DeepSeek站]',
    files:[{type:'text/plain',key:'fb/a.txt',name:filename}]}));
  await tab('fb');
  await page.click('#fbBtn');
  await page.click('.fb-expand');
  assert.equal(await page.textContent('.fb-txt'),note);
  await page.getByText('查看附件',{exact:false}).click();
  assert.match(await page.innerText('.fb-files'),/旅伴's <附件>\.txt/);
  assert.equal(await page.locator('.fcard.sel').count(),0);
  assert.equal(await page.locator('.fcard [onclick]').count(),0);
  assert.equal(await page.textContent('#navBadgeFb'),'1');
  await page.selectOption('#fbSite','[刹车站]');
  assert.equal(await page.textContent('#navBadgeFb'),'');

  await tab('bn');
  await page.locator('.bcard').nth(104).waitFor();
  await page.click('#bSelB');
  await page.click('#bUnbB');
  await ready();
  const batches = writes('blacklist').map(c => c.body.items);
  assert.deepEqual(batches.map(b => b.length),[100,5]);
  assert.ok(batches.flat().every(row => row.type && row.value));
  assert.ok(![...f.data.keys()].some(k => k.startsWith('black')));
  assert.equal(await page.locator('.bcard').count(),0);
  assert.equal(await page.innerText('#selBCount'),'');

  await tab('us');
  // Resolve the first request after a different user is open, then after closing the view.
  for (const close of [false,true]) {
    const gate = Promise.withResolvers();
    delayed.set('demo',gate.promise);
    const request = page.waitForRequest('**/user-convs?user=demo');
    await page.evaluate(() => { window.pendingDemo = viewConvs('demo'); });
    await request;
    if (close) await page.click('#cvClose');
    else {
      await user('alice').locator('[data-a=v]').click();
      await page.getByText('alice 的内容').waitFor();
    }
    gate.resolve();
    await page.evaluate(() => window.pendingDemo);
    assert.equal(await page.isVisible('#cvBox'),!close);
    assert.doesNotMatch(await page.textContent('#cl'),/demo/);
    if (!close) assert.match(await page.textContent('#cl'),/alice/);
  }
  await page.click('#bSelU');
  await page.click('#bDelBlkU');
  assert.match(alerts.at(-1),/无 IP/);
  assert.equal(writes('blacklist').length,2);
  assert.equal(writes('delete-user').length,0);
  await page.click('#bCanU');

  failed.add('POST /api/admin/blacklist');
  await user('demo').locator('[data-a=b]').click();
  await ready();
  assert.match(alerts.at(-1),/模拟故障/);
  await user('demo').locator('.ucard-head').click();
  await page.click('#bDelBlkU');
  await ready();
  assert.match(alerts.at(-1),/未删除账号/);
  assert.equal(writes('delete-user').length,0);
  assert.ok(f.data.has('user_demo'));
  failed.clear();

  await page.click('#bBanU');
  await ready();
  assert.ok(f.data.has('ban_demo') && f.data.has('blackdev_device-a'));
  await tab('bn');
  await page.click('#banl button');
  await ready();
  assert.ok(!f.data.has('ban_demo') && f.data.has('blackdev_device-a'));
  await page.click('#bl .bcard[data-t=device] button');
  await ready();
  assert.ok(!f.data.has('blackdev_device-a'));
  failed.add('GET /api/admin/blacklist');
  await page.click('#blBtn');
  await page.locator('#blacklistStatus').filter({hasText:'未更新'}).waitFor();
  assert.equal(await page.locator('.bcard').count(),1);
  failed.clear();

  await tab('us');
  await page.click('#bDelBlkU');
  await ready();
  assert.equal(writes('delete-user').length,1);
  assert.deepEqual(writes('delete-user')[0].body.generations,{demo:demo.g});
  assert.ok(!f.data.has('user_demo') && f.data.has('user_alice') && f.data.has('blackdev_device-a'));
  assert.deepEqual(errors,[]);
  console.log('PASS single login, settings, delayed responses, 105 removals, moderation errors and guarded account deletion.');
} finally {
  await browser.close();
  globalThis.fetch = originalFetch;
  f.sql.close();
}
