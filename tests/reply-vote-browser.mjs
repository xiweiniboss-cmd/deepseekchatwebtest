// Run with COLA_CHROMIUM=/usr/bin/chromium node tests/reply-vote-browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cardFixture } from './reset-card-fixture.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const browser=await chromium.launch({executablePath:process.env.COLA_CHROMIUM || undefined});
const origin='https://cola.example', f=cardFixture(), errors=[];
globalThis.fetch = async () => Response.json({is_available:true,balance_infos:[]});
try {
  const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
  ctx.setDefaultTimeout(15000);
  ctx.on('weberror',e=>errors.push(e.error().message));
  await ctx.route('**/*',async route=>{
    const req=route.request(), u=new URL(req.url()), p=u.pathname;
    if (u.origin!==origin) return route.abort();
    if (p==='/api/turnstile-key') return route.fulfill({json:{ok:true,siteKey:''}});
    if (p==='/admin'||p.startsWith('/api/')) {
      const r=await f.handle(new Request(req.url(),{method:req.method(),headers:await req.allHeaders(),body:req.postData()}));
      return route.fulfill({status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()});
    }
    return route.fulfill({path:process.cwd()+(p==='/'?'/index.html':p)});
  });
  const page=await ctx.newPage();
  await page.addInitScript(()=>{
    localStorage.ds_token='demo'; localStorage.ds_user='demo'; localStorage.ds_flash_1214_seen='1';
    localStorage.ds_notice_ver='V2.0-christmas-2026';
  });
  await page.goto(origin+'/');
  await page.locator('.starter').first().waitFor();
  const id=await page.evaluate(()=>{
    messages.push({role:'user',content:'请解释一下月食的成因。',t:Date.now()-5000},
      {role:'assistant',content:'月球进入地球的影子时，就可能发生月食。<b>原文</b>',model:'deepseek-v4-flash',t:Date.now()});
    renderMessages(); saveHistory(activeConv);
    return activeConv.id;
  });
  const rate=async(label,option,after)=>{
    await page.locator('[aria-label="'+label+'"]').tap();
    await page.getByRole('button',{name:option,exact:true}).tap();
    await page.locator('[aria-label="'+after+'"]').waitFor();
  };
  await rate('评价回复','点赞','已点赞，修改评价');
  await page.reload();
  await page.evaluate(id=>openConv(id),id);
  await rate('已点赞，修改评价','点踩','已点踩，修改评价');
  const admin=await ctx.newPage();
  await admin.goto(origin+'/admin');
  await admin.fill('#ki',f.env.FEEDBACK_ADMIN_KEY);
  await admin.click('#goBtn');
  await admin.click('[data-p=votes]');
  await admin.click('#voteList summary');
  await admin.locator('.vote-body .msg.assistant').waitFor();
  assert.equal(await admin.locator('.vote-meta strong').textContent(),'demo');
  assert.equal(await admin.locator('.vote-down').textContent(),'点踩');
  assert.equal(await admin.locator('.vote-body .assistant .admin-msg-body').textContent(),'月球进入地球的影子时，就可能发生月食。<b>原文</b>');
  assert.equal(await admin.locator('.vote-body b').count(),0);
  for(const width of [390,320,1360]){
    await admin.setViewportSize({width,height:840});
    assert.ok(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('#p_votes').scrollWidth<=document.querySelector('#p_votes').clientWidth+1));
    if(process.env.COLA_SCREENSHOTS) await admin.screenshot({path:process.env.COLA_SCREENSHOTS+'/ratings-'+width+'.png'});
  }
  await admin.selectOption('#voteType','1');
  await admin.getByText('暂无符合条件的评价').waitFor();
  await admin.selectOption('#voteType','-1');
  await admin.locator('.vote-down').waitFor();
  await rate('已点踩，修改评价','点踩','评价回复');
  await admin.click('#voteRefresh');
  await admin.getByText('暂无符合条件的评价').waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS saved reply → vote → reload → change → admin details and filters → withdraw');
} finally {await browser.close();}
