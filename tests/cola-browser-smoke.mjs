import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const root=process.cwd();const require=createRequire(root+'/index.html');
const {chromium}=require(process.env.COLA_PLAYWRIGHT || 'playwright');
// Optional full-page smoke test. Run in the project root with Playwright and
// a Chromium binary installed outside this dependency-free Pages project.
const supplied=process.env.COLA_CHROMIUM_PACKAGE ? (await import(process.env.COLA_CHROMIUM_PACKAGE)).default : null;
const executablePath=process.env.COLA_CHROMIUM || (supplied && await supplied.executablePath()) || undefined;
const seen=[],saves=[],requests=[],streams=[],conversations=new Map(),deferred=new Map();
let needsChallenge=false;
const json=(r,j)=>{r.writeHead(200,{'Content-Type':'application/json'});r.end(JSON.stringify(j))};
const server=http.createServer(async(q,r)=>{
 const u=new URL(q.url,'http://localhost');seen.push([q.method,u.pathname]);
 if(u.pathname==='/api/turnstile-key') return json(r,{ok:true,siteKey: needsChallenge?'fixture-key':''});
 if(u.pathname==='/api/auth') return json(r,{ok:true,token:'fixture-token',username:'tester'});
 if(u.pathname==='/api/convs') return json(r,{ok:true,convs:[]});
 if(u.pathname==='/api/chat-load') return json(r,{ok:true,activeTasks:0,registered:1,online:1,working:0,statsMs:1,updatedAt:Date.now()});
 if(u.pathname==='/api/pricing-period') {
   const rates=u.searchParams.get('rates')==='1'
     ? {flash_hit:0.03,flash_miss:1,flash_out:4,pro_hit:0.15,pro_miss:4.5,pro_out:13.5,peak_mult:1.5,search:0.003}
     : undefined;
   return json(r,{period:'peak',serverTime:0,nextChangeAt:8*3600000,rates});
 }
 if(u.pathname==='/api/chat/status') return json(r,{ok:true,adminOnline:false});
 if(u.pathname==='/api/conv'&&q.method==='GET'){
   const id=u.searchParams.get('id');
   if(deferred.has(id)){ await deferred.get(id); }
   return json(r,{ok:true,messages:conversations.get(id)||[]});
 }
 if(u.pathname==='/api/conv'&&q.method==='POST') {
   const f=[]; for await (const c of q) f.push(c);
   const body=JSON.parse(Buffer.concat(f));saves.push(body);conversations.set(body.id,body.messages);
   return json(r,{ok:true,id:body.id,title:body.messages[0].content,version:(body.baseVersion || 0)+1});
 }
 if(u.pathname==='/api/reply-vote'&&q.method==='POST'){
   const f=[]; for await (const c of q) f.push(c);
   const body=JSON.parse(Buffer.concat(f));
   assert.equal(conversations.get(body.id)[body.index].t,body.t);
   return json(r,{ok:true,vote:body.vote});
 }
 if(u.pathname==='/api/chat'&&q.method==='POST'){
   const f=[]; for await (const c of q) f.push(c);
   const body=JSON.parse(Buffer.concat(f));requests.push(body);
   r.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});r.flushHeaders();
   const event=payload=>r.write('data: '+JSON.stringify(payload)+'\n\n');
   const decode=text=>event({choices:[{delta:{content:text}}]});
   streams.push({add:decode,event,disconnect(){r.end();},end(receipt){
     r.write('data: [DONE]\n\n');
     if (receipt) {
       r.write('event: cola-receipt\n');
       event({cola_receipt:receipt});
     }
     r.end();
   }});
   return;
 }
 const file=path.join(root,u.pathname==='/'?'index.html':u.pathname);
 if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {r.writeHead(404);return r.end();}
 const m={'.ico':'image/x-icon','.svg':'image/svg+xml','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.jpg':'image/jpeg','.woff2':'font/woff2','.webm':'video/webm','.webp':'image/webp','.mp4':'video/mp4','.ogg':'audio/ogg','.json':'application/json'};
 r.writeHead(200,{'Content-Type':m[path.extname(file)]||'application/octet-stream','Cache-Control':'public,max-age=120'});
 fs.createReadStream(file).pipe(r);
});
await new Promise(res=>server.listen(0,'127.0.0.1',res));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath,headless:true,args:supplied ? supplied.args : []});
async function page(options={}){
 const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:!!options.touch,deviceScaleFactor:2,serviceWorkers:'block'});
 await ctx.route('**/*',async(route)=>{
   if(route.request().url().startsWith(origin+'/')) return route.continue();
   if(route.request().url().startsWith('https://challenges.cloudflare.com/turnstile/')&&needsChallenge) return route.fulfill({contentType:'text/javascript',body:`
     window.tsWidgets=[];
     window.turnstile={
       render(node,options){
         const box=document.createElement('div');
         box.style.height=options.size==='compact'?'145px':'70px';
         node.append(box);
         if (window.failFirstRender) {
           window.failFirstRender=false;
           throw new Error('incomplete verification widget');
         }
         return tsWidgets.push({box,options});
       },
       remove(id){tsWidgets[id-1].box.remove()},
       getResponse(){return 'test-solved'},reset(){}
     };`});
   await route.abort();
 });
 await ctx.addInitScript(({login,sprite,saveData,firstVisit})=>{
   if(login){localStorage.setItem('ds_token','fixture-token');localStorage.setItem('ds_user','tester');}
   if(!firstVisit) localStorage.ds_flash_1214_seen='1';
   if(!firstVisit) localStorage.setItem('ds_notice_ver','new-year-2027');
   if(sprite) window.__dshForceSafariAlpha=true;
   Object.defineProperty(navigator,'connection',{value:{saveData,effectiveType:'4g'}});
 },{firstVisit:options.firstVisit,login:!options.loginForm,sprite:!!options.sprite,saveData:!!options.saveData});
 const pg=await ctx.newPage();
 const errors=[];pg.on('pageerror',e=>errors.push(e.message));
 await pg.goto(origin+'/');return {ctx,pg,errors}
}
const until=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,35));}throw new Error('fixture timeout');};
const fence=String.fromCharCode(96).repeat(3);
try {
 const interactions=from=>seen.slice(from).filter(([,url])=>/\/interact_[12]\.(webm|webp|mp4)$/.test(url)).map(([,url])=>path.basename(url));
 const first=await page({firstVisit:true});
 const prompt=first.pg.locator('#flashPrompt');
 const model=first.pg.locator('#modelName');
 const selectModel=async id=>{
   const trigger=first.pg.locator('#effortBtn');
   if(await trigger.getAttribute('aria-expanded')==='false') await trigger.click();
   await first.pg.locator('#modelBtn').click();
   await first.pg.locator('#modelOptions [data-model="'+id+'"]').click();
 };
 assert.equal(await prompt.isVisible(),false);
 await first.pg.waitForFunction(()=>window.__dshClosurePet?.animation==='Idle');
 await first.pg.waitForTimeout(2400);
 assert.deepEqual(interactions(0),[],'notice blocks interaction preloading');
 await first.pg.locator('#noticeHide').check();
 await first.pg.locator('#noticeOk').click();
 await prompt.locator('svg').waitFor();
 const whale=prompt.locator('.ds-wl-logo');
 const hop=()=>whale.evaluate(el=>[getComputedStyle(el).animationName,getComputedStyle(el).animationIterationCount]);
 assert.deepEqual(await hop(),['flashWhaleHop','3']);
 await whale.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
 assert.equal(await whale.evaluate(el=>getComputedStyle(el).transform),'none');
 assert.deepEqual(interactions(0),[],'model prompt blocks interaction preloading');
 await prompt.getByText('暂时不需要').click();
 await first.pg.waitForFunction(()=>performance.getEntriesByType('resource')
   .filter(e=>/\/interact_[12]\.webm$/.test(e.name)).length===2);
 assert.deepEqual(interactions(0),['interact_1.webm','interact_2.webm']);
 await first.pg.evaluate(()=>window.__dshClosurePet.openPanel());
 const petPanel=first.pg.locator('#dsh-closure-pet-settings');
 const slider=label=>petPanel.getByText(label,{exact:true}).locator('..').locator('input[type=range]');
 await slider('音效').press('Home');
 await slider('大小').press('Home');
 assert.deepEqual(await first.pg.evaluate(()=>[__dshClosurePet.settings.volume,__dshClosurePet.settings.size]),[0,0.6]);
 assert.equal(await model.textContent(),'V4.1 Flash');
 await first.pg.reload();
 await first.pg.waitForFunction(()=>window.__dshClosurePet?.phase==='running');
 assert.deepEqual(await first.pg.evaluate(()=>[__dshClosurePet.settings.volume,__dshClosurePet.settings.size]),[0,0.6]);
 console.log('PASS notice and model prompt delay both interaction clips, panel size and mute persist on reload.');
 assert.equal(await prompt.isVisible(),false);
 await selectModel('deepseek-v4-pro');
 assert.deepEqual(await hop(),['flashWhaleHop','3']);
 await first.pg.emulateMedia({reducedMotion:'reduce'});
 assert.equal((await hop())[0],'none');
 await prompt.getByText('暂时不需要').click();
 assert.equal(await model.textContent(),'V4 Pro');
 await selectModel('deepseek-v4-flash');
 assert.equal(await prompt.isVisible(),false);
 await selectModel('deepseek-v4-pro');
 await prompt.getByRole('button',{name:'切换'}).click();
 await first.pg.waitForFunction(()=>localStorage.ds_model==='deepseek-v4-flash');
 assert.equal(await model.textContent(),'V4.1 Flash');
 await selectModel('deepseek-v4-pro');
 await first.pg.keyboard.press('Escape');
 await prompt.waitFor({state:'hidden'});
 assert.equal(await model.textContent(),'V4 Pro');
 assert.ok(!seen.some(([,url])=>/\/(pixel-clicks\.js|closure-walk\.svg)$/.test(url)),
   'signed-in startup must not download login click assets');
 assert.deepEqual(first.errors,[]);
 await first.ctx.close();
 const {pg,ctx,errors}=await page();
 // The original welcome footprint must contain the entire wave, including on phones.
 await pg.locator('#newBtn').click();
 const logo=pg.locator('#chat .ds-wl-logo');
 await logo.waitFor();
 const binary=await logo.evaluate(el=>{
   const rows=[...el.querySelectorAll('g')], digits=[...el.querySelectorAll('path')];
   const styles=rows.map(row=>getComputedStyle(row));
   const delays=styles.map(style=>parseFloat(style.animationDelay));
   return {
     colors:[...new Set(digits.map(d=>getComputedStyle(d).fill))].sort(),
     clipped:[el,el.querySelector('svg')].every(e=>getComputedStyle(e).overflow==='hidden'),
     once:styles.every(s=>s.animationName==='ds-bit-hop' && s.animationIterationCount==='1'),
     ordered:rows.length>1 && delays.every((delay,i)=>!i || delay>delays[i-1])
   };
 });
 assert.deepEqual(binary,{colors:['rgb(255, 255, 255)','rgb(77, 107, 254)'],clipped:true,once:true,ordered:true});
 for (const width of [320,393,480,481,1280,390]){
   await pg.setViewportSize({width,height:width===390?844:696});
   const size=await logo.boundingBox();
   assert.equal(size.width,width<=480?54:64);
   assert(Math.abs(size.height-size.width*20.1/27)<0.1);
   assert(Math.abs(size.x+size.width/2-width/2)<1);
   assert(await logo.evaluate(el=>{
     const box=el.getBoundingClientRect();
     return [...el.querySelectorAll('g')].every(g=>{
       const r=g.getBoundingClientRect();
       return r.top>=box.top-.1 && r.bottom<=box.bottom+.1 && r.left>=box.left-.1 && r.right<=box.right+.1;
     });
   }));
 }
 await pg.emulateMedia({reducedMotion:'reduce'});
 assert(await logo.evaluate(svg=>!svg.getAnimations({subtree:true}).length));
 await pg.emulateMedia({reducedMotion:'no-preference'});
 // The user center reads the authenticated server balance only while open.
 assert(!seen.some(([,url])=>url==='/api/user/balance'));
 assert(!seen.some(([,url])=>url.startsWith('/vendor/number-flow.')), 'the chat must not load rolling digits up front');
 let reads = 0;
 let monday = Date.parse('2027-01-04T00:00:00+08:00');
 await pg.route('**/api/user/balance', async route=>{
   assert.equal(route.request().headers().authorization,'Bearer fixture-token');
   const first = ++reads===1;
   if (reads === 3) return route.fulfill({status:503,json:{ok:false}});
   await route.fulfill({json:{ok:true,limitMicros:1000000,spentMicros:first?13200:0,
     fiveHour:{limitMicros:300000,balanceMicros:286800,nextAt:monday+16500000,fullAt:monday+17100000},
     balanceMicros:first?986800:1000000,estimated:false,serverTime:first?monday-1500:monday,
     resetsAt:first?monday:monday+7*86400000}});
 });
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='98.7%');
 assert.equal(await pg.locator('#shortPercent').textContent(),'95.6%');
 assert.match(await pg.locator('#weekReset span').textContent(),/秒后重置/);
 assert.equal(await pg.locator('#weekReset time').getAttribute('datetime'),new Date(monday).toISOString());
 assert.equal(await pg.locator('#weekReset time').textContent(),'1月4日 00:00');
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='100%');
 assert.equal(await pg.locator('#shortPercent').textContent(),'95.6%');
 assert(await pg.locator('#weekSchedule').isHidden());
 assert.equal(await pg.locator('#weekReset span').textContent(),'');
 assert.equal(await pg.locator('#weekReset time').getAttribute('datetime'),null);
 assert(await pg.locator('#shortSchedule').isVisible());
 assert.equal(await pg.locator('#shortNext span').textContent(),'4 小时 35 分后恢复一笔');
 assert.equal(await pg.locator('#shortNext time').textContent(),'1月4日 04:35');
 assert.equal(await pg.locator('#shortFull span').textContent(),'4 小时 45 分后全部恢复');
 assert.equal(await pg.locator('#shortFull time').textContent(),'1月4日 04:45');
 for (const [width,height] of [[320,568],[568,320],[390,720],[1280,720]]) {
   await pg.setViewportSize({width,height});
   assert(await pg.locator('#userModal .card').evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().left>=0));
   assert(await pg.locator('#balancePanel').evaluate(el=>[...el.querySelectorAll('.quota-schedule:not([hidden])')].every(schedule=>
     schedule.getBoundingClientRect().top>=schedule.previousElementSibling.getBoundingClientRect().bottom)));
   if (width===320) assert.match(await pg.locator('#shortSchedule').evaluate(el=>getComputedStyle(el,'::after').content),/北京时间/);
 }
 await pg.setViewportSize({width:390,height:844});
 await pg.keyboard.press('Escape');
 await pg.locator('#userModal').waitFor({state:'hidden'});
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('balanceStatus').textContent.includes('暂时无法读取'));
 assert.equal(await pg.locator('#balancePercent').textContent(),'');
 assert.equal(await pg.locator('.quota-time time[datetime]').count(),0);
 assert(await pg.locator('#balanceDetails').isHidden());
 assert.equal(reads,3);
 // Retry in place. A second activation while waiting must not start another request.
 await pg.locator('#balanceRefresh').evaluate(b=>{b.click();b.click()});
 await pg.locator('#balanceRefresh[data-done]').waitFor();
 assert.equal(reads,4);
 assert.equal(await pg.locator('#balancePercent').textContent(),'100%');
 assert.equal(await pg.locator('#balanceRefresh').getAttribute('aria-busy'),'false');
 await pg.locator('#userModal .btn-close').click();
 console.log('PASS user center: authenticated balance, Monday reset, failure, responsive layout.');
 // Animate real balance changes in place, keeping the native progress value exact.
 let remaining = 684925, shortRemaining = 150000;
 const gaugeRoute = route=>route.fulfill({json:{ok:true,limitMicros:1000000,
   fiveHour:{limitMicros:300000,balanceMicros:shortRemaining,nextAt:monday+18000000,fullAt:monday+18000000},
   spentMicros:1000000-remaining,balanceMicros:remaining,estimated:false,
   serverTime:monday,resetsAt:monday+7*86400000}});
 await pg.route('**/api/user/balance',gaugeRoute);
 await pg.emulateMedia({reducedMotion:'no-preference'});
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='68.5%');
 const panel=pg.locator('#balancePanel');
 const meter=pg.getByRole('progressbar',{name:'每周剩余比例'});
 assert.deepEqual(await meter.evaluate(m=>[m.value,m.max]),[684925,1000000]);
 assert.equal(await panel.locator('progress').count(),2);
 assert.equal(await panel.locator('.credit-closure,number-flow').count(),0);
 assert.doesNotMatch(await panel.innerText(),/¥|元|CNY/);
 assert.equal(await pg.locator('#shortPercent').textContent(),'50%');
 assert(await pg.locator('#shortNext').isHidden());
 assert.equal(await pg.locator('#shortFull span').textContent(),'5 小时后全部恢复');
 assert.equal(await pg.locator('#shortFull time').textContent(),'1月4日 05:00');
 assert.equal(await pg.locator('#weekReset span').textContent(),'168 小时后重置');
 assert.equal(await pg.locator('#weekReset time').textContent(),'1月11日 00:00');
 assert(await panel.evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.animationName==='credit-sweep')));
 await pg.waitForFunction(()=>{
   const fill=document.getElementById('balanceFill');
   return Math.abs(fill.offsetWidth/fill.parentNode.offsetWidth-0.684925)<0.005;
 });
 remaining=184276;
 await pg.evaluate(()=>refreshUserBalance());
 assert.equal(await panel.getAttribute('data-level'),'low');
 assert.equal(await pg.locator('#balancePercent').textContent(),'18.4%');
 assert(await panel.evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.transitionProperty==='width')));
 remaining=1000000;
 await pg.evaluate(()=>refreshUserBalance());
 assert.equal(await meter.evaluate(m=>m.value),1000000);
 remaining=184276;
 await pg.evaluate(()=>refreshUserBalance());
 await pg.emulateMedia({reducedMotion:'reduce'});
 await pg.waitForFunction(()=>!document.getElementById('balancePanel').getAnimations({subtree:true}).length);
 assert.equal(await pg.locator('#balancePercent').textContent(),'18.4%');
 for (const width of [320,390,1280]) {
   await pg.setViewportSize({width,height:width===320?568:810});
   assert(await panel.evaluate(el=>{
     const frame=el.querySelector('.credit-frame'), fill=el.querySelector('#balanceFill');
     return el.querySelector('#shortRow').getBoundingClientRect().bottom <= el.querySelector('#balanceRow').getBoundingClientRect().top &&
       el.scrollWidth<=el.clientWidth && frame.offsetHeight>=30 && frame.offsetWidth>150 &&
       Math.abs(fill.offsetWidth/fill.parentNode.offsetWidth-0.184276)<0.005;
   }));
 }
 // A full meter has no caption or reserved space, even with a stale expiry.
 shortRemaining=300000;
 for (const [value,percent] of [[1,'<0.1%'],[999999,'>99.9%'],[1000000,'100%']]) {
   remaining=value;
   await pg.evaluate(()=>refreshUserBalance());
   assert(await pg.locator('#shortSchedule').isHidden());
   assert.equal(await pg.locator('#shortSchedule time[datetime]').count(),0);
   assert.equal(await pg.locator('#weekSchedule').isVisible(),value<1000000);
   assert.equal(await pg.locator('#weekSchedule time[datetime]').count(),value<1000000 ? 1 : 0);
   assert.equal(await pg.locator('#balancePercent').textContent(),percent);
   assert.equal(await meter.evaluate(m=>m.value),value);
   assert(await pg.locator('#balanceFill').evaluate((fill,v)=>v===1000000
     ? fill.offsetWidth===fill.parentNode.offsetWidth
     : fill.offsetWidth>0 && fill.offsetWidth<fill.parentNode.offsetWidth,value));
   assert.equal(await panel.evaluate(el=>el.getAnimations({subtree:true}).length),0);
 }
 assert.doesNotMatch(await panel.innerText(),/已满|恢复|重置|北京时间/);
 assert.equal(await panel.locator('.quota-schedule:visible').count(),0);
 shortRemaining=150000;
 await pg.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
 for(const width of [320,390,1280]){
   await pg.setViewportSize({width,height:720});
   for(const [value,amount,percent] of [[0,'¥0.00','0%'],[1,'¥0.000001','<0.1%'],[200000,'¥0.20','20%'],[999999,'¥0.999999','>99.9%'],[1000000,'¥1.00','100%']]){
     remaining=value;
     await pg.evaluate(()=>refreshUserBalance());
     assert.equal(await pg.locator('#balancePercent').textContent(),percent);
     assert.deepEqual(await meter.evaluate(m=>[m.value,m.max,getComputedStyle(m).opacity]),[value,1000000,'1']);
     assert(await panel.evaluate(el=>el.clientWidth>=el.scrollWidth && el.getAnimations({subtree:true}).length===0));
   }
 }
 await pg.emulateMedia({forcedColors:'none',reducedMotion:'reduce'});
 console.log('PASS forced colors, reduced motion, 320/390/1280, exact 0/1/200000/999999/1000000 micros.');
 await pg.emulateMedia({reducedMotion:'no-preference'});
 await pg.keyboard.press('Escape');
 assert.equal(await panel.evaluate(el=>el.getAnimations({subtree:true}).length),0);
 assert.equal(await pg.locator('#balancePercent').textContent(),'');
 assert.equal(await pg.locator('#accountInitial').textContent(),'');
 await pg.unroute('**/api/user/balance',gaugeRoute);
 await pg.setViewportSize({width:390,height:844});
 console.log('PASS balance gauge: live changes, full/low/near-zero, reduced motion, responsive layouts, cleanup.');
 const send=async text=>{await pg.locator('#input').fill(text);await pg.locator('#sendBtn').click();};
 await pg.waitForFunction(()=>window.chatTsReady);
 // Advance the fixture clock between independent weeks. Never rewind a live session.
 monday += 7*86400000;
 // A first refusal restores the prompt. While paused even Enter must stay local.
 let attempts=0;
 await pg.route('**/api/chat', async route=>{
   attempts++;
   await route.fulfill({status:429,json:{ok:false,code:'weekly_balance_exhausted',
     serverTime:monday-1500,resetsAt:monday,balanceMicros:0,estimated:false}});
 });
 await send('保留这份草稿');
 await pg.waitForFunction(()=>!window.sending && document.getElementById('sendBtn').disabled);
 assert.match(await pg.locator('#balanceNotice').textContent(),/周一.*恢复/);
 assert.equal(await pg.locator('#input').inputValue(),'保留这份草稿');
 assert.equal(await pg.evaluate(()=>activeConv.messages.length),0);
 await pg.locator('#input').press('Enter');
 await pg.waitForFunction(()=>!document.getElementById('sendBtn').disabled);
 assert.equal(attempts,1);
 assert.equal(saves.length,0);
 assert.equal(await pg.locator('#balanceNotice').textContent(),'');
 await pg.unroute('**/api/chat');
 monday += 7*86400000;
 // Opening the user center on a depleted account also pauses sending.
 await pg.route('**/api/user/balance', route=>route.fulfill({json:{ok:true,limitMicros:1000000,
   spentMicros:1000200,balanceMicros:0,estimated:false,serverTime:monday-1500,resetsAt:monday}}),{times:1});
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='0%');
 assert.match(await pg.locator('#balanceStatus').textContent(),/周一.*恢复/);
 assert.equal(await pg.locator('#balancePercent').textContent(),'0%');
 assert.equal(await panel.getAttribute('data-level'),'empty');
 assert.equal(await panel.evaluate(el=>el.getAnimations({subtree:true}).length),0);
 assert.equal(await pg.locator('#balanceFill').evaluate(el=>el.offsetWidth),0);
 assert(await pg.locator('#sendBtn').isDisabled());
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='100%');
 assert(await pg.locator('#sendBtn').isEnabled());
 await pg.locator('#userModal .btn-close').click();
 console.log('PASS weekly limit: draft preserved, no history write, Monday restores sending.');
 await pg.locator('#input').fill('候选文字');
 const im=await pg.locator('#input').evaluate(e=>e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})));
 assert(im);assert.equal(requests.length,0);
 await send('Conversation A');
 await until(()=>streams.length===1);
 assert.equal(await logo.count(),0);
 streams[0].add('开头\n'+fence+'js\nconst a=1;\n'+fence+'\n尾巴');
 await pg.waitForSelector('.code-file');
 await pg.evaluate(()=>{window.firstCard=document.querySelector('.code-file');firstCard.querySelector('.cf-btn[data-cf-act="toggle"]').click();});
 streams[0].add(' 继续\n'+fence+'js\npartial');
 await pg.waitForFunction(()=>document.querySelector('.code-file.generating'));
 assert(await pg.evaluate(()=>firstCard===document.querySelector('.code-file')&&firstCard.classList.contains('open')));
 streams[0].add(' end\n'+fence+'\n完');
 streams[0].end();
 await pg.waitForFunction(()=>!window.sending);
 assert.equal(await pg.locator('.code-file').count(),2);
 assert(await pg.evaluate(()=>firstCard===document.querySelector('.code-file')&&firstCard.classList.contains('open')));
 const renderParity=await pg.evaluate(marker=>{
  const cases=['only plain','first \u0060in\u0060 sample\nmore',marker+'js\nconst a=1;\n'+marker,
   '## 标题\n\n两处**加粗**，保留 \u0060**原文**\u0060 和 **<标签>**。',
   '# 标题\n## 小标题\n内容\n\n### 再来\n\n**未闭合的加粗',
   '正文中 # 保持原文。\n'+marker+'js\nconst star="**";\n'+marker+'\n## 说明\n\n完。',
   'first\n'+marker+'py\nx=2\n'+marker+'\n'+marker+'py\nz=9\n'+marker,
   'first\n'+marker+'js\nopened',marker+'html\n<h1>hello</h1>\n'+marker,
   'ñ😀 & <safe>\n'+marker+'yaml\nkey: latest\n'+marker+'\njoin'];
  const failures=[];
  for(const s of cases){const div=document.createElement('div'), ref=document.createElement('div');ref.innerHTML=md(s,{asFiles:true});const r=makeStreamingRenderer(div);
    for(let i=1;i<=s.length;i++)r.render(s.slice(0,i),false);r.render(s,true);
    if(div.innerHTML!==ref.innerHTML) failures.push({s,want:ref.innerHTML,got:div.innerHTML});}
  return failures;
 },fence);
 assert.deepEqual(renderParity,[]);
 await pg.evaluate(()=>newConversation());
 await logo.waitFor();
 await until(()=>saves.find(s=>s.messages[0].content==='Conversation A'&&s.messages.length===2));
 await send('Conversation B');await until(()=>streams.length===2);
 streams[1].add('保存这段部分回复');
 await pg.waitForFunction(()=>document.getElementById('chat').textContent.includes('保存这段部分回复'));
 await pg.evaluate(()=>newConversation());
 await pg.waitForFunction(()=>!window.sending);
 await until(()=>saves.find(s=>s.messages[0].content==='Conversation B'&&s.messages.length===2));
 const rec=saves.find(s=>s.messages[0].content==='Conversation B'&&s.messages.length===2);
 assert.equal(rec.messages[1].content,'保存这段部分回复');
 assert.equal(rec.messages[1].model,requests[1].model);
 assert(!await pg.locator('#chat').textContent().then(x=>x.includes('保存这段部分回复')));
 let release;deferred.set('slowaa',new Promise(r=>release=r));
 conversations.set('slowaa',[{role:'user',content:'旧返回'}]);
 conversations.set('quickb',[{role:'user',content:'新返回'}]);
 await pg.evaluate(()=>{openConv('slowaa');openConv('quickb');});
 await pg.waitForFunction(()=>document.getElementById('chat').textContent.includes('新返回'));
 assert.equal(await logo.count(),0);
 release();await pg.waitForTimeout(120);
 assert(!(await pg.locator('#chat').textContent()).includes('旧返回'));
 // A pending estimate can be released earlier than the reset.
 await pg.route('**/api/user/balance', route=>route.fulfill({json:{ok:true,limitMicros:1000000,
   spentMicros:1000000,balanceMicros:0,estimated:true,serverTime:monday,resetsAt:monday+7*86400000}}),{times:1});
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('balanceStatus').textContent.includes('预扣'));
 assert(await pg.locator('#sendBtn').isDisabled());
 await pg.waitForFunction(()=>document.getElementById('balancePercent').textContent==='100%');
 assert(await pg.locator('#sendBtn').isEnabled());
 await pg.keyboard.press('Escape');
 // A new login must never inherit the prior account's pause or restored draft.
 await pg.route('**/api/user/balance', route=>route.fulfill({json:{ok:true,limitMicros:1000000,
   spentMicros:1000000,balanceMicros:0,estimated:false,serverTime:monday,resetsAt:monday+7*86400000}}),{times:1});
 await pg.locator('#input').fill('上个账号的草稿');
 await pg.locator('#userBadge').click();
 await pg.waitForFunction(()=>document.getElementById('sendBtn').disabled);
 await pg.locator('#userModal .btn-out').click();
 assert.equal(await pg.locator('#input').inputValue(),'');
 assert.equal(await pg.locator('#balanceNotice').textContent(),'');
 assert(await pg.locator('#sendBtn').isEnabled());
 await pg.route('**/api/auth', route=>route.fulfill({json:{ok:true,token:'second-token',username:'second'}}));
 await pg.locator('#loginUser').fill('second');
 await pg.locator('#loginPass').fill('12345');
 await pg.evaluate(()=>doAuth('login'));
 assert.equal(await pg.locator('#userBadge').textContent(),'second');
 assert(await pg.locator('#sendBtn').isEnabled());
 console.log('PASS pending estimate released and logout clears the previous account pause and draft.');
 assert.deepEqual(errors,[]);
 assert(await pg.evaluate(()=>['header','#inputBar','#thinkBox','#siteLoadPanel'].every(sel=>getComputedStyle(document.querySelector(sel)).backdropFilter==='none')));
 console.log('PASS real Chromium mobile-sized page: IME, SSE incremental/identity/parity, interrupted history save, navigation order, no main blur.');
 await ctx.close();
 // Self-service deletion is a separate, deliberate action from logout.
 const removal=await page();
 const del=removal.pg;
 const phrase='DELETE MY ACCOUNT';
 const input=del.locator('#deleteInput'), confirmButton=del.locator('#confirmDeletion');
 const calls=[];
 const waiting=Promise.withResolvers();
 await del.route('**/api/user/balance',route=>route.fulfill({json:{ok:true,limitMicros:1000000,
   spentMicros:250000,balanceMicros:750000,estimated:false,serverTime:monday,resetsAt:monday+7*86400000}}));
 await del.route('**/api/user/delete',async route=>{
   calls.push(route.request());
   if (calls.length===1) return route.fulfill({status:503,json:{ok:false,error:'模拟服务异常'}});
   await waiting.promise;
   await route.fulfill({json:{ok:true}});
 });
 await del.locator('#userBadge').click();
 await del.waitForFunction(()=>document.getElementById('balancePercent').textContent==='75%');
 await del.getByRole('button',{name:'注销账户',exact:true}).click();
 assert.equal(await del.locator('#deleteName').textContent(),'tester');
 assert(await confirmButton.isDisabled());
 assert.equal(await del.locator('#deletePhrase').textContent(),phrase);
 assert.equal(await del.locator('#deletePhrase').evaluate(el=>getComputedStyle(el).userSelect),'none');
 for (const width of [320,390,1280]) {
   await del.setViewportSize({width,height:width===320?568:780});
   assert(await del.locator('#userModal .card').evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
 }
 await del.setViewportSize({width:390,height:844});
 for(const type of ['copy','cut','paste','dragstart','drop']){
   assert(await input.evaluate((el,t)=>!el.dispatchEvent(new Event(t,{bubbles:true,cancelable:true})),type));
 }
 await del.keyboard.insertText(phrase);
 assert.equal(await input.inputValue(),'');
 await input.pressSequentially(phrase.toLowerCase());
 assert(await confirmButton.isDisabled());
 await del.locator('#cancelDeletion').click();
 assert.equal(await input.inputValue(),'');
 await del.locator('#deleteAccount').click();
 await input.pressSequentially(phrase);
 await del.evaluate(()=>localStorage.setItem('ds_token','switched-account'));
 await confirmButton.click();
 assert.match(await del.locator('#deleteMessage').textContent(),/切换账号/);
 assert.equal(calls.length,0);
 await del.evaluate(()=>localStorage.setItem('ds_token','fixture-token'));
 await del.locator('#cancelDeletion').click();
 await del.locator('#deleteAccount').click();
 await input.pressSequentially(phrase);
 assert(await confirmButton.isEnabled());
 await del.keyboard.press('Escape');
 assert(await del.locator('#accountSummary').isVisible());
 assert.equal(calls.length,0);
 await del.locator('#deleteAccount').click();
 assert(await confirmButton.isDisabled());
 await input.pressSequentially(phrase+' ');
 assert(await confirmButton.isDisabled());
 await input.press('Backspace');
 assert(await confirmButton.isEnabled());
 assert.equal(calls.length,0);
 await confirmButton.click();
 await del.waitForFunction(()=>document.getElementById('deleteMessage').textContent.includes('模拟服务异常'));
 assert.equal(await input.inputValue(),'');
 assert(await confirmButton.isDisabled());
 assert.equal(await del.evaluate(()=>localStorage.ds_token),'fixture-token');
 await input.pressSequentially(phrase);
 await confirmButton.evaluate(el=>{el.click();el.click();});
 await until(()=>calls.length===2);
 assert(await confirmButton.isDisabled());
 assert(await del.locator('#cancelDeletion').isDisabled());
 await del.keyboard.press('Escape');
 assert(await del.locator('#deleteConfirmation').isVisible());
 waiting.resolve();
 await del.locator('#loginWrap').waitFor({state:'visible'});
 assert.equal(calls.length,2);
 assert.equal(calls[1].method(),'POST');
 assert.equal(calls[1].headers().authorization,'Bearer fixture-token');
 assert.deepEqual(calls[1].postDataJSON(),{confirmation:phrase,expectedUsername:'tester'});
 assert(await del.locator('#userModal').isHidden());
 assert.equal(await del.locator('#loginErr').textContent(),'账户已注销。');
 assert.deepEqual(await del.evaluate(()=>[localStorage.getItem('ds_token'),localStorage.getItem('ds_user'),authToken,authUser]),[null,null,null,null]);
 assert.deepEqual(removal.errors,[]);
 await removal.ctx.close();
 console.log('PASS account deletion: manual confirmation, cancellation, retry, double click, logout, screen sizes.');
 // Browser-level pet integration. Desktop Chromium video decode varies by build;
 // force the production Apple/WebP branch independently of the page viewport.
 const petPage=await page({sprite:true,saveData:true});
 const {pg:pet}=petPage;
 await pet.waitForFunction(()=>window.__dshClosurePet?.animation==='Idle');
 const initialClips = seen.filter(([,url])=>url.includes('/sprites/interact_'));
 assert.equal(initialClips.length,0);
 await pet.evaluate(()=>{
   window._petRectReads=0;
   const og=Element.prototype.getBoundingClientRect;
   Element.prototype.getBoundingClientRect=function(){
     if(this.id==='dsh-closure-pet') _petRectReads++;
     return og.call(this);
   };
 });
 const point=await pet.evaluate(()=>{
   const svg=document.getElementById('dsh-closure-pet-hit');
   const rect=svg.getBoundingClientRect();
   for(let fy=.4;fy<.85;fy+=.05)for(let fx=.4;fx<.85;fx+=.05){
     const x=Math.floor(rect.left+rect.width*fx),y=Math.floor(rect.top+rect.height*fy);
     if(svg.contains(document.elementFromPoint(x,y))) return {x,y};
   }
 });
 assert(point,'visible SVG hit region');
 for(let i=0;i<3;i++) await pet.mouse.click(point.x,point.y);
 await pet.locator('#clPetPrompt').waitFor();
 await pet.waitForTimeout(500);
 const quiet=await pet.evaluate(()=>_petRectReads);
 await pet.waitForTimeout(200);
 assert.equal(await pet.evaluate(()=>_petRectReads),quiet,'stationary prompt has no frame polling');
 const original=await pet.locator('#clPetWrap').boundingBox();
 await pet.mouse.move(point.x,point.y);
 await pet.mouse.down();await pet.mouse.move(point.x-58,point.y-45,{steps:6});
 await pet.mouse.up();
 await pet.waitForTimeout(350);
 const moved=await pet.locator('#clPetWrap').boundingBox();
 assert(moved && original && (Math.abs(moved.x-original.x)>10 || Math.abs(moved.y-original.y)>10),'invite follows drag');
 await pet.locator('#clOpenChatBtn').click();
 await pet.locator('#clChatWrap').waitFor();
 assert.equal(await pet.evaluate(()=>document.body.classList.contains('cl-pet-feedback-open')),false);
 await pet.locator('#clChatCloseBtn').click();
 await pet.locator('#clChatWrap').waitFor({state:'hidden'});
 await pet.evaluate(()=>window.__dshClosurePet.showBubble('复测气泡',5000));
 await pet.waitForFunction(()=>document.getElementById('dsh-closure-pet-bubble')?.textContent.includes('复测气泡'));
 assert.deepEqual(petPage.errors,[]);
 assert(!seen.some(([method,p])=>method==='POST'&&(p==='/api/chat/send'||p==='/api/feedback')));
 console.log('PASS real Chromium forced WebP, save-data, three taps, stationary invite, drag, opens/closes and pet bubbles resume.');
 await petPage.ctx.close();
 {
 const draftPage=await page();
 const dp=draftPage.pg;
 await dp.waitForFunction(()=>window.chatTsReady);
 const savedBefore=saves.length;
 await dp.evaluate(()=>{
   const real=window.fetch;
   window.fetch=(path,opts)=>path!=='/api/chat'?real(path,opts):new Promise(resolve=>{
     // Intentionally deliver after abort, as with a buffered response.
     window.refuse=status=>resolve(Response.json({ok:false,code:{
       429:'weekly_balance_exhausted',409:'weekly_balance_changed',503:'weekly_balance_unavailable'
     }[status]},{status}));
   });
   window.confirm=()=>true;
   setModel('deepseek-v4-flash');
 });
 async function picture(color){
   await dp.evaluate(color=>{
     const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
     ctx.fillStyle=color;ctx.fillRect(0,0,300,150);
     const dt=new DataTransfer();
     dt.items.add(new File([Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),c=>c.charCodeAt(0))],'local.png',{type:'image/png'}));
     $('imgInput').files=dt.files;
     $('imgInput').dispatchEvent(new Event('change'));
   },color);
   await dp.waitForFunction(()=>!imageBusy && pendingImage);
   return dp.evaluate(()=>pendingImage);
 }
 const original=await picture('red');
 await dp.locator('#input').fill('  草稿 A  ');
 await dp.evaluate(()=>{window.originalConv=activeConv;send();newConversation();});
 await dp.locator('#input').fill('草稿 B');
 const other=await picture('blue');
 assert.notEqual(original,other);
 await dp.evaluate(()=>refuse(429));
 await dp.waitForFunction(()=>!sending);
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage]),['草稿 B',other]);
 await dp.evaluate(()=>{useConversationList([]);return openConv(originalConv.id);});
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage]),['  草稿 A  ',original]);
 await dp.evaluate(()=>send());
 await dp.locator('#input').fill('新的输入');
 await picture('blue');
 await dp.evaluate(()=>refuse(409));
 await dp.waitForFunction(()=>!sending);
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage]),['新的输入',other]);
 await dp.locator('#recoverDraft').click();
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage]),['  草稿 A  ',original]);
 await dp.evaluate(()=>{send();refuse(503);});
 await dp.waitForFunction(()=>!sending);
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage,messages.length]),['  草稿 A  ',original,0]);
 await dp.evaluate(()=>{
   messages.push({role:'user',content:'Q'},{role:'assistant',content:'原回答'});
   renderMessages();regenMsg(1);refuse(429);
 });
 await dp.waitForFunction(()=>!sending);
 assert.equal(await dp.evaluate(()=>messages[1].content),'原回答');
 await dp.evaluate(()=>{send();doLogout();authToken='bob';authUser='bob';refuse(429);});
 await dp.waitForFunction(()=>!sending);
 assert.deepEqual(await dp.evaluate(()=>[$('input').value,pendingImage,convRecords.size,balancePauseTimer,messages.length]),['',null,0,null,0]);
 assert.equal(saves.length,savedBefore);
 assert.deepEqual(draftPage.errors,[]);
 await draftPage.ctx.close();
 console.log('PASS 429/409/503, delayed after navigation, two real file selections, queued drafts, regeneration and account isolation.');
 }
 // First anonymous visit, including touch input, responsive navigation and the real form handlers.
 {
  const startTour=seen.length;
  const {pg,ctx,errors}=await page({loginForm:true,firstVisit:true,touch:true});
  const tour=pg.locator('#entryTour'), form=pg.locator('#loginBox');
  const at=async index=>pg.waitForFunction(i=>{
    const scroller=document.querySelector('#entryPages'), target=scroller.children[i];
    return document.querySelectorAll('#entrySteps button')[i].getAttribute('aria-current')==='step' &&
      Math.abs(scroller.scrollTop-target.offsetTop)<2;
  },index,{timeout:4500});
  const petHost=pg.locator('#entryPet #dsh-closure-pet');
  const moving=async art=>{
    await pg.waitForFunction(name=>{
      const active=document.querySelectorAll('.entry-frame:has(canvas)');
      return active.length===1 && active[0].closest('[data-art]').dataset.art===name &&
        active[0].getAnimations({subtree:true}).some(a=>a.playState==='running');
    },art,{timeout:4800});
    assert.equal(await petHost.isVisible(),true);
    assert.equal(await pg.locator('#dsh-closure-pet').count(),1);
  };
  await tour.waitFor();
  await moving('whale');
  const originalPet=await petHost.elementHandle();
  const clicks=pg.locator('.cl-pixel-click');
  await pg.touchscreen.tap(88,256);
  await pg.waitForFunction(()=>{
    const canvas=document.querySelector('#loginWrap > .cl-pixel-click');
    if(!canvas||getComputedStyle(canvas).pointerEvents!=='none')return false;
    return canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some(v=>v);
  });
  assert.equal(await clicks.count(),1,'one tap creates one visible pixel animation');
  await pg.evaluate(()=>{
    const root=document.getElementById('loginWrap');
    for(let i=0;i<9;i++)root.dispatchEvent(new MouseEvent('click',{detail:1,clientX:230,clientY:90}));
  });
  assert.equal(await clicks.count(),6,'rapid taps share a bounded set of overlays');
  await clicks.first().waitFor({state:'detached',timeout:3000});
  assert.equal(await clicks.count(),0);
  // Drive one hop synchronously through a slow first paint, then normal frames.
  const survivedStall=await pg.evaluate(()=>{
    const request=window.requestAnimationFrame, root=document.getElementById('loginWrap');
    let frame;
    try {
      window.requestAnimationFrame=fn=>{frame=fn;};
      root.dispatchEvent(new MouseEvent('click',{detail:1,clientX:140,clientY:165}));
      const canvas=root.querySelector('.cl-pixel-click'), start=performance.now();
      frame(start);
      frame(start+1100);
      const resumed=canvas.isConnected;
      for(let t=1120;t<=1900 && canvas.isConnected;t+=20)frame(start+t);
      return resumed && !canvas.isConnected;
    } finally { window.requestAnimationFrame=request; }
  });
  assert.ok(survivedStall,'a long frame must not skip the entire effect or prevent cleanup');
  await pg.locator('#entryHello').click();
  assert.equal(await clicks.count(),1);
  const guest=pg.locator('#entryChat');
  assert.equal(await guest.isVisible(),true);
  const guestBounds=await guest.boundingBox(), loginBounds=await pg.locator('#entrySkip').boundingBox();
  assert.ok(guestBounds.x+guestBounds.width < loginBounds.x && guestBounds.y===loginBounds.y);
  assert.ok(!seen.slice(startTour).some(([,url])=>url.startsWith('/api/chat/')));
  await guest.tap();
  await pg.locator('#clChatWrap').waitFor();
  assert.equal(await pg.locator('#clChatWrap').evaluate(el=>el.matches(':modal')),true);
  assert.equal(await pg.locator('#clGuestBadge').innerText(),'游客');
  assert.equal(await pg.locator('#clChatTitle').innerText(),'在线对话');
  assert.equal(await pg.locator('.entry-frame canvas').count(),0);
  await pg.locator('#clChatInput').tap();
  assert.equal(await clicks.count(),0,'the guest conversation has no login effects');
  await pg.locator('#clChatInput').fill('游客草稿');
  // Simulate a keyboard above the layout viewport while both the challenge and pick are visible.
  const composerVisible=await pg.evaluate(async()=>{
    const viewport=window.visualViewport, sheet=document.querySelector('#clChatWrap .cl-sheet');
    const pick=document.getElementById('clChatPick'), captcha=document.getElementById('clChatTsWrap');
    await Promise.all(sheet.getAnimations().map(a=>a.finished));
    try {
      pick.hidden=captcha.hidden=false;
      Object.defineProperty(viewport,'height',{value:180,configurable:true});
      viewport.dispatchEvent(new Event('resize'));
      return ['clImgBtn','clChatInput','clChatSendBtn'].every(id=>{
        const el=document.getElementById(id), r=el.getBoundingClientRect();
        return r.top>=0 && r.bottom<=180 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
    } finally {
      pick.hidden=captcha.hidden=true;
      delete viewport.height;
      viewport.dispatchEvent(new Event('resize'));
    }
  });
  assert.ok(composerVisible,'feedback composer stays above the keyboard');
  await pg.keyboard.press('ArrowDown');
  await pg.keyboard.press('Escape');
  await pg.locator('#clChatWrap').waitFor({state:'hidden'});
  await at(0);await moving('whale');
  assert.equal(await pg.evaluate(()=>document.activeElement.id),'entryChat');

  assert.deepEqual(interactions(startTour),[]);
  await pg.getByRole('button',{name:'和可露希尔打招呼'}).tap();
  await pg.waitForFunction(()=>document.querySelector('#entryPet span').textContent.includes('博士'));
  assert.equal(await pg.locator('#clPetPrompt').isVisible(),false);
  assert.equal(await pg.evaluate(()=>localStorage.getItem('dshcl-pos')),null);
  assert.deepEqual(await pg.locator('#entrySteps button').allTextContents(),['初见','搜索','同步','计费','提问']);
  assert.equal(await pg.locator('#entryTotal').textContent(),'05');
  assert.equal(await pg.locator('#entryModels').evaluate(el=>el.closest('section')===document.querySelectorAll('.entry-page')[3]),true);
  assert.equal(seen.slice(startTour).some(([,url])=>url==='/welcome/models.webp'),false);
  await pg.locator('#entrySteps button').last().tap();
  await at(4);await moving('join');
  await pg.locator('#entrySteps button').first().tap();
  await at(0);await moving('whale');
  assert.ok(!seen.slice(startTour).some(([,url])=>/^\/welcome\/(search|cloud|models)\.webp$/.test(url)),
    'jumping between the first and last scenes should skip the middle artwork');
  assert.ok(!seen.slice(startTour).some(([,url])=>url==='/bg-closure-v2.jpg'),'defer wallpaper until chat');
  // Keep this independent of the wall clock, including after Christmas.
  await pg.evaluate(()=>{
    const original=Date.now;
    try {
      Date.now=()=>Date.parse('2026-12-31T23:59:59+08:00');syncChristmasNotice();
      if(document.getElementById('entryHoliday').hidden)throw Error('missing Christmas benefit');
      Date.now=()=>Date.parse('2027-01-01T00:00:00+08:00');syncChristmasNotice();
      if(!document.getElementById('entryHoliday').hidden)throw Error('expired Christmas benefit');
    } finally {Date.now=original;syncChristmasNotice()}
  });
  assert.equal(await pg.locator('#noticeWrap').isVisible(),false);
  assert.equal(await form.isVisible(),false);
  assert.equal(await pg.locator('#entryBack').isVisible(),false);
  assert.equal(await pg.locator('#loginWrap').evaluate(el=>el.matches(':modal')),true);
  const cdp=await ctx.newCDPSession(pg);
  async function swipe(x,y,dx,dy){
    const point=t=>[{x:x+dx*t,y:y+dy*t,id:0}];
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(0)});
    for(let i=1;i<=12;i++){
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point(i/12)});
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  await swipe(185,672,0,-488);
  await at(1);await moving('search');
  assert.equal(await guest.isVisible(),false);
  await swipe(325,360,-246,0);
  await at(2);await moving('cloud');
  await pg.keyboard.press('ArrowDown');
  await at(3);await moving('models');
  await pg.waitForFunction(()=>document.querySelector('[data-rate="flash_hit"]').textContent==='0.03');
  assert.equal(await pg.locator('[data-rate="search"]').textContent(),'0.003');
  assert.equal(await pg.locator('[data-rate="peak_mult"]').textContent(),'1.5');
  assert.equal(await pg.locator('.entry-plan').innerText(),'5 小时使用限额 · 每周使用限额');
  assert.match(await pg.locator('.entry-rates').innerText(),/V4\.1 Flash 1214/);
  assert.match(await pg.locator('.entry-rates').innerText(),/V4 Pro/);
  await pg.locator('.entry-models .entry-next').click();
  await at(4);await moving('join');
  await pg.keyboard.press('ArrowUp');
  await at(3);
  await pg.keyboard.press('End');
  await at(4);
  const example = pg.locator('#entryQuestion');
  const initialQuestion = await example.innerText();
  const joinTop = await pg.locator('#entryJoin').evaluate(el=>el.offsetTop);
  await pg.locator('#entryShuffle').click();
  assert.notEqual(await example.innerText(), initialQuestion);
  assert.equal(await pg.locator('#entryJoin').evaluate(el=>el.offsetTop),joinTop);
  await pg.getByRole('button',{name:'欢迎加入我们',exact:true}).click();
  await form.waitFor();
  await moving('whale');
  assert.equal(await pg.locator('#entryAuth #entryPet').isVisible(),true);
  assert.equal(await tour.isVisible(),false);
  assert.equal(await pg.locator('#entrySkip').isVisible(),false);
  assert.equal(await guest.isVisible(),false);
  await pg.locator('#entryBack').click();
  await at(4);
  assert.equal(await pg.locator('.entry-page:first-child .entry-frame img').count(),1,'restore artwork before swiping back');
  await pg.keyboard.press('Home');
  await at(0);
  await pg.emulateMedia({reducedMotion:'reduce'});
  await pg.waitForFunction(()=>!document.querySelector('.entry-frame canvas'));
  await pg.locator('#entryPricing').focus();
  await pg.keyboard.press('Enter');
  await at(3);
  assert.equal(await pg.evaluate(()=>document.activeElement.id),'entryModels');
  assert.equal(await pg.locator('.entry-page:not([data-current]) .entry-copy button:not([tabindex="-1"])').count(),0);
  await pg.keyboard.press('Home');
  await at(0);
  await pg.getByRole('button',{name:'开始探索'}).click();
  assert.equal(await clicks.count(),0,'reduced motion clears and disables click effects');
  await at(1);
  await pg.keyboard.press('ArrowUp');
  await at(0);
  await pg.mouse.move(191,332);
  await pg.mouse.wheel(0,750);
  await at(1);
  // The compact rate table and the new chapter labels must not cover the primary action.
  for (const [width,height] of [[568,320],[740,560],[320,568]]) {
    await pg.setViewportSize({width,height});
    for (let i=0;i<5;i++) {
      await pg.locator('#entrySteps button').nth(i).click();
      await at(i);
      const clear=await pg.evaluate(()=>{
        const rect=selector=>document.querySelector(selector).getBoundingClientRect();
        const button=rect('.entry-page[data-current] .entry-primary'), nav=rect('#entrySteps');
        return button.bottom<=innerHeight && button.left>=0 && button.right<=innerWidth &&
          (button.bottom<=nav.top || button.left>=nav.right);
      });
      assert.ok(clear,'chapter '+i+' at '+width+'×'+height);
    }
  }
  await pg.locator('#entryJoin').click();
  assert.equal(await pg.locator('.entry-frame canvas').count(),0);
  assert.equal(await form.evaluate(el=>el.getAnimations({subtree:true}).length),0);
  await pg.emulateMedia({reducedMotion:'no-preference'});
  await moving('whale');
  await pg.keyboard.press('Escape');
  assert.equal(await form.isVisible(),true,'Escape must not reveal unauthenticated chat');
  await pg.locator('#loginUser').tap();
  await pg.locator('#entryReveal').tap();
  await pg.locator('#entryReveal').tap();
  assert.equal(await clicks.count(),0,'input and password controls stay clear of sprites');
  await pg.locator('#regBtn').click();
  assert.equal(await clicks.count(),1,'the form resumes the effect after reduced motion');
  assert.match(await pg.locator('#loginErr').innerText(),/用户名/);
  assert.equal(await pg.locator('#loginUser:focus[aria-invalid=true][aria-describedby=loginErr]').count(),1);
  const actionTop=()=>pg.locator('.entry-actions').evaluate(el=>el.offsetTop);
  const invalidTop=await actionTop();
  await pg.locator('#loginUser').fill('tester');
  assert.equal(await pg.locator('#loginErr').isVisible(),false);
  assert.equal(await actionTop(),invalidTop,'correcting one field keeps the actions in place');
  await pg.locator('#loginPass').fill('abc');
  await pg.locator('#regBtn').click();
  assert.match(await pg.locator('#loginErr').innerText(),/密码/);
  assert.equal(await pg.locator('#loginPass:focus[aria-invalid=true]').count(),1);
  await pg.locator('#loginPass').fill('12345');
  await pg.locator('#entryReveal').click();
  assert.equal(await pg.locator('#loginPass').getAttribute('type'),'text');
  const registration=pg.waitForRequest(r=>r.url()===origin+'/api/auth');
  await pg.locator('#regBtn').click();
  assert.equal((await registration).postDataJSON().action,'register');
  await pg.locator('#noticeOk').waitFor();
  assert.equal(await pg.locator('#newYear .year-digits > *').count(),4);
  assert.equal(await pg.locator('#newYear svg').getAttribute('aria-label'),'2027');
  assert.match(await pg.locator('#newYear').textContent(),/新年快乐！[\s\S]*1 张重置卡[\s\S]*100%/);
  assert.equal(await pg.locator('#loginWrap').isVisible(),false);
  await until(()=>seen.slice(startTour).some(([,url])=>url==='/bg-closure-v2.jpg'));
  assert.equal(await pg.locator('.entry-frame canvas').count(),0);
  assert.equal(await clicks.count(),0,'registering immediately removes in-flight click effects');
  assert.equal(await pg.locator('#clChatInput').inputValue(),'');
  assert.equal(await pg.locator('#clChatTitle').textContent(),'在线反馈');
  assert.equal(await originalPet.evaluate(el=>!el.inert && el.parentElement.id==='dsh-closure-pet-mount'),true);
  await pg.locator('#noticeHide').check();
  await pg.locator('#noticeOk').click();
  await pg.locator('#flashPrompt button[value="flash"]').click();
  await pg.locator('#input').tap();
  assert.equal(await clicks.count(),0,'the signed-in app never handles login clicks');
  await pg.evaluate(()=>doLogout());
  await form.waitFor();
  await moving('whale');
  assert.equal(await originalPet.evaluate(el=>el.inert && el.parentElement.id==='entryPet'),true);
  assert.equal(await pg.locator('#loginPass').getAttribute('type'),'password');
  assert.equal(await pg.locator('#loginPass').inputValue(),'');
  assert.equal(await pg.locator('#loginErr').isVisible(),false);
  await pg.locator('label[for=loginUser]').tap();
  assert.equal(await clicks.count(),1,'a label and its forwarded input click trigger one effect after logout');
  assert.equal(await pg.evaluate(()=>document.activeElement.id),'loginUser');
  for (const file of ['/welcome/pixel-clicks.js','/welcome/closure-walk.svg']) {
    assert.equal(seen.slice(startTour).filter(([,url])=>url===file).length,1,'reuse '+file+' on return');
  }
  await pg.reload();
  await form.waitFor();
  assert.equal(await tour.isVisible(),false);
  await pg.locator('#entryBack').click();
  await at(0);
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log('PASS animated tour, pet handoff, reduced motion, first visit, swipe, buttons, keyboard, wheel, join, registration, announcement, logout and return.');
 }
 needsChallenge=true;
 const before=seen.length;
 const login=await page({loginForm:true});
 assert.equal(await login.pg.locator('#entrySkip').isVisible(),true);
 assert.equal(await login.pg.evaluate(()=>Boolean(window.tsWidgets)),false);
 await login.pg.setViewportSize({width:360,height:740});
 const keyGate=Promise.withResolvers();
 await login.pg.route('**/api/turnstile-key',async route=>{await keyGate.promise;await route.continue()});
 const initialFrame=await login.pg.locator('.entry-page:first-child .entry-frame').elementHandle();
 await login.pg.locator('#entrySkip').click();
 assert.ok(await initialFrame.evaluate(frame=>frame.closest('#entryAuth')!==null),'reuse the animated whale');
 await login.pg.evaluate(()=>Promise.all([document.fonts.ready,...document.querySelector('#loginBox').getAnimations().map(a=>a.finished)]));
 const positions=()=>login.pg.evaluate(()=>['loginUser','loginPass','loginBtn'].map(id=>document.getElementById(id).getBoundingClientRect().top));
 const positionsBeforeChallenge=await positions();
 await login.pg.evaluate(()=>{window.failFirstRender=true});
 keyGate.resolve();
 await login.pg.locator('#loginTsRetry:enabled').waitFor();
 assert.deepEqual(await positions(),positionsBeforeChallenge,'a failed render must keep the form in place');
 await login.pg.locator('#loginTsRetry').click();
 await login.pg.waitForFunction(()=>window.tsWidgets&&tsWidgets.length===1);
 assert.equal(await login.pg.evaluate(()=>tsWidgets[0].options.size),'compact');
 assert.deepEqual(await positions(),positionsBeforeChallenge,'verification must not displace the fields or buttons');
 await login.pg.waitForFunction(()=>window.__dshClosurePet?.animation==='Idle');
 await login.pg.waitForTimeout(2400);
 assert.deepEqual(interactions(before),[],'login blocks interaction preloading');
 await login.pg.locator('#loginUser').fill('tester');await login.pg.locator('#loginPass').fill('12345');
 const gate=Promise.withResolvers();
 const sent=login.pg.waitForRequest(r=>r.url()===origin+'/api/auth');
 await login.pg.route('**/api/auth',async route=>{
   await gate.promise;
   await route.fulfill({json:{ok:true,username:'tester',token:'cancelled'}});
 },{times:1});
 await login.pg.locator('#loginBtn').click();
 await sent;
 assert.ok(await login.pg.locator('#regBtn').isDisabled());
 assert.equal(await login.pg.locator('.entry-actions [aria-busy=true]').getAttribute('id'),'loginBtn');
 assert.equal(await login.pg.locator('#loginBtn').evaluate(el=>getComputedStyle(el,'::after').animationName),'accountBusy');
 await login.pg.locator('#entryBack').click();
 assert.equal(await login.pg.locator('.entry-actions [aria-busy=true]').count(),0);
 await login.pg.locator('#entryChat').click();
 await login.pg.locator('#clChatInput').fill('保留这条游客草稿');
 await login.pg.locator('#clChatTsBox > div').waitFor({state:'attached'});
 gate.resolve();
 await login.pg.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
 assert.equal(await login.pg.locator('#clChatInput').inputValue(),'保留这条游客草稿');
 assert.ok(await login.pg.locator('#clChatWrap').isVisible());
 await login.pg.locator('#clChatCloseBtn').click();
 await login.pg.locator('#entrySkip').click();
 await login.pg.locator('#loginPass').press('Enter');
 // The guest widget also uses this SDK. Count live mounts after the account switch.
 await login.pg.locator('#loginWrap').waitFor({state:'hidden'});
 await login.pg.locator('#chatTs > div').waitFor({state:'attached'});
 assert.deepEqual(await login.pg.evaluate(()=>tsWidgets.filter(w=>w.box.isConnected).map(w=>w.box.parentElement.id)),
   ['loginTs','chatTs']);
 assert.equal(seen.slice(before).filter(x=>x[1]==='/api/turnstile-key').length,1);
 assert.deepEqual(login.errors,[]);
 console.log('PASS real Chromium login/chat: login, guest and chat challenges share one key and SDK. Guest widget is removed on login.');
 await login.ctx.close();
 needsChallenge=false;
 await checkHeader();
 await checkModelPicker();
 await checkTranscript();
 await checkChatTools();
 await checkImageModel();
 await checkHistory();
} finally {await browser.close();server.close();}

// Reuse the local fixtures. No real credentials, clipboard contents or inference requests.
async function checkHeader(){
 const {pg,ctx,errors}=await page({touch:true,viewport:{width:390,height:844}});
 const loc=s=>pg.locator(s);
 try {
  await loc('#userBadge').waitFor();
  await pg.evaluate(()=>document.fonts.ready);
  await pg.evaluate(()=>{authUser='WWWWWWWW';syncAccountBadge()});
  assert.equal(await loc('#userBadge').getAttribute('aria-label'),'用户中心 · WWWWWWWW');
  assert.equal(await loc('#userBadge').getAttribute('data-initial'),'W');
  // Rate updates still feed the pet, without changing the header or its hit targets.
  for (const width of [280,320,340,360,374,375,390,396,560,561,640,641,760,761,1024,1440]){
   await pg.setViewportSize({width,height:844});
   const fits=await pg.evaluate(()=>{
    const header=document.getElementById('siteHeader');
    const buttons=[...header.querySelectorAll('button')],height=header.offsetHeight;
    return [null,99999,45].every(value=>{
     setDialogRate(value,1000,value===99999);
     if(header.scrollWidth>header.clientWidth || header.offsetHeight!==height || header.textContent.includes('tok/s')) return false;
     let right=header.querySelector('h1').getBoundingClientRect().right;
     const top=buttons[0].getBoundingClientRect().top;
     return buttons.length===4 && buttons.every(btn=>{
      const r=btn.getBoundingClientRect(),target=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      const ok=r.left>=right && r.right<=innerWidth && r.top===top && r.width>=44 && r.height>=44 && btn.contains(target);
      right=r.right;
      return ok;
     });
    });
   });
   assert.ok(fits,'header fit and hit targets at '+width);
  }
  assert.equal(await loc('#tokRateBar').count(),0);
  assert.equal(await pg.evaluate(()=>colaTokRate().label),'速率 45.0 tok/s');
  assert.equal(await loc('#accountName').isVisible(),true);
  await pg.setViewportSize({width:320,height:568});
  assert.equal(await loc('#accountName').isVisible(),false);
  assert.equal(await loc('#newBtn span').isVisible(),false);
  await loc('#input').fill('保留输入');
  await loc('#histBtn').tap();
  await loc('#histWrap[open]').waitFor();
  await pg.keyboard.press('Escape');
  await loc('#histWrap').waitFor({state:'hidden'});
  await loc('#noticeBtn').focus();
  await pg.keyboard.press('Enter');
  await loc('#noticeWrap[open]').waitFor();
  assert.ok(await loc('#noticeWrap').evaluate(el=>el.contains(document.activeElement)));
  await pg.keyboard.press('Escape');
  await loc('#noticeWrap').waitFor({state:'hidden'});
  assert.equal(await pg.evaluate(()=>document.activeElement.id),'noticeBtn');
  await loc('#noticeBtn').tap();
  const digits=loc('#newYear .year-digits path');
  const strokes=await digits.evaluateAll(paths=>paths.map(path=>{
    const style=getComputedStyle(path);
    return [style.animationName,parseFloat(style.animationDelay),parseFloat(style.animationDuration)];
  }));
  assert.equal(strokes.length,4);
  strokes.forEach(([name,start,duration],i)=>{
    assert.equal(name,'year-write');
    assert.ok(duration>0 && (!i || start>=strokes[i-1][1]+strokes[i-1][2]));
  });
  const [,lastStart,lastDuration]=strokes.at(-1);
  assert.ok(lastStart+lastDuration>=5,'allow at least five seconds for handwriting');
  await pg.emulateMedia({reducedMotion:'reduce'});
  assert.ok(await digits.evaluateAll(paths=>paths.every(path=>{
    const style=getComputedStyle(path);
    return style.animationName==='none' && style.strokeDasharray==='none' && style.opacity==='1';
  })));
  await loc('#noticeOk').tap();
  await pg.emulateMedia({reducedMotion:'no-preference'});
  await loc('#noticeWrap').waitFor({state:'hidden'});
  await loc('#userBadge').tap();
  assert.equal(await loc('#uinfoName').textContent(),'WWWWWWWW');
  await pg.keyboard.press('Escape');
  await loc('#userModal').waitFor({state:'hidden'});
  assert.equal(await loc('#input').inputValue(),'保留输入');
  await loc('#newBtn').tap();
  await loc('.starter').first().waitFor();
  assert.equal(await pg.evaluate(()=>colaTokRate()),null);
  assert.equal(await pg.evaluate(()=>/[\p{Extended_Pictographic}]/u.test(document.querySelector('header').textContent)),false);
  await pg.evaluate(()=>doLogout());
  assert.equal(await loc('#userBadge').isVisible(),false);
  assert.equal(await loc('#userBadge').getAttribute('data-initial'),'');
  assert.equal(await loc('#userBadge').getAttribute('aria-label'),'用户中心');
  assert.equal(await loc('#accountName').textContent(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS responsive header: hit targets, account, rate, drafts, history, announcements, focus and new chat.');
 } finally {await ctx.close();}
}

async function checkChatTools(){
 const {pg,ctx,errors}=await page({touch:true});
 pg.setDefaultTimeout(7000);
 try {
  const loc=s=>pg.locator(s);
  const input=loc('#input');
  const start=requests.length;
  await loc('.starter').first().waitFor();
  await pg.setViewportSize({width:320,height:568});
  await pg.waitForFunction(()=>document.getElementById('dsh-closure-pet')?.offsetWidth<=116);
  await pg.waitForFunction(()=>[...document.querySelectorAll('.starter,.starter-shuffle')].every(el=>{
   const r=el.getBoundingClientRect();
   return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }));
  assert.equal(await loc('.starter').count(),4);
  await loc('.starter').first().click();
  assert.match(await input.inputValue(),/润色/);
  await loc('.starter').nth(1).click();
  assert.doesNotMatch(await input.inputValue(),/润色/);
  await input.fill('自己的草稿');
  await loc('.starter-shuffle').click();
  await loc('.starter').first().click();
  assert.match(await input.inputValue(),/^自己的草稿\n请用生活/);
  assert.equal(requests.length,start);
  await input.fill('');
  await pg.setViewportSize({width:390,height:844});
  await loc('#effortBtn').click();
  await loc('#effortTicks button').nth(2).click();
  assert.equal(await loc('#effortSlider').inputValue(),'2');
  assert.equal(await loc('#effortTicks button[aria-pressed=true]').textContent(),'高');
  await loc('#effortTicks button').first().click();
  await pg.keyboard.press('Escape');
  assert.equal(await loc('#effortBtn').getAttribute('aria-expanded'),'false');
  await loc('#webBox').click();
  assert.equal(await loc('#webBox').getAttribute('aria-checked'),'true');
  const days=Array.from({length:30},(_,i)=>({
   day:'2026-11-'+String(i+1).padStart(2,'0'),
   samples:i%15===0?0:70, average:i%15===0?null:i, level:i%15===0?'no-data':'low'
  }));
  let loads=0,offline=false;
  await pg.route('**/api/chat-load/history',r=>{
   loads++;
   return offline ? r.fulfill({status:503,json:{ok:false}}) : r.fulfill({json:{ok:true,days}});
  });
  await loc('#siteLoadToggle').click();
  await loc('#pressureDays').waitFor();
  assert.equal(await loc('#siteLoadPanel').evaluate(el=>el.open && el.scrollWidth<=el.clientWidth),true);
  assert.equal((await loc('#pressureCurve').getAttribute('d')).match(/M/g).length,2,'leave a gap for missing days');
  await loc('#pressureDays').focus();
  await pg.keyboard.press('ArrowLeft');
  assert.match(await loc('#pressureHistoryHint').textContent(),/11月29日 · 28 分/);
  await pg.keyboard.press('Home');
  assert.match(await loc('#pressureHistoryHint').textContent(),/11月1日 · 暂无采样/);
  await loc('#pressureSpan [data-days="7"]').click();
  assert.equal(await loc('#pressureDays').getAttribute('max'),'6');
  assert.equal(await loc('#pressurePoints i').count(),7);
  assert.equal(loads,1,'reuse the 30 day response');
  await pg.waitForFunction(()=>document.querySelector('#loadActiveTasks').textContent==='0');
  await pg.evaluate(()=>renderSiteLoad({registered:100,registerLimit:100,activeTasks:18,statsMs:11,online:19,updatedAt:Date.now()}));
  assert.equal(await loc('#loadActiveTasks').textContent(),'18');
  assert.equal(await loc('#sitePressureScore').textContent(),'90');
  assert.equal(await loc('#siteLoadPanel').getAttribute('data-level'),'high');
  assert.equal(await loc('#registrationFull').isVisible(),true);
  await pg.waitForFunction(()=>!document.querySelector('.pressure-digit'));
  await pg.keyboard.press('Escape');
  await loc('#siteLoadPanel').waitFor({state:'hidden'});
  offline=true;
  await loc('#siteLoadToggle').click();
  await loc('#pressureRetry').waitFor();
  offline=false;
  await loc('#pressureRetry').click();
  await loc('#pressureDays').waitFor();
  await loc('#pressureClose').click();
  await loc('#siteLoadPanel').waitFor({state:'hidden'});

  // Drag and paste must use the same single-image preview as the file picker.
  const transfer=(type,count=1,text='')=>pg.evaluate(({type,count,text})=>{
   const dt=new DataTransfer();
   if(text) dt.setData('text/plain',text);
   const data=document.createElement('canvas').toDataURL().split(',')[1];
   for(let i=0;i<count;i++)dt.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],'local.png',{type:'image/png'}));
   const event=new Event(type,{cancelable:true,bubbles:true});
   Object.defineProperty(event,type==='paste'?'clipboardData':'dataTransfer',{value:dt});
   document.getElementById('input').dispatchEvent(event);
   return event.defaultPrevented;
  },{type,count,text});
  assert.equal(await transfer('dragover'),true);
  assert.equal(await loc('#inputWrap.is-dropping').count(),1);
  await transfer('drop',2);
  assert.equal(await loc('#inputWrap.is-dropping').count(),0);
  assert.equal(await pg.evaluate(()=>pendingImage===null&&!imageBusy),true);
  await transfer('drop');
  await pg.waitForFunction(()=>!imageBusy && !!pendingImage);
  await loc('#imgRemove').click();
  assert.equal(await transfer('paste',1,'原文'),false);
  assert.equal(await transfer('paste'),true);
  await pg.waitForFunction(()=>!imageBusy && !!pendingImage);
  await loc('#imgRemove').click();
  assert.equal(requests.length,start);

  const firstStream=streams.length;
  const atEnd=()=>pg.waitForFunction(()=>chatNearEnd()&&document.querySelector('#jumpLatest').hidden);
  await input.fill('滚动测试');
  await loc('#sendBtn').click();
  await until(()=>streams.length===firstStream+1);
  await loc('.reply-wait').waitFor();
  const stream=streams[firstStream];
  stream.add('第一段长回复。\n'.repeat(75));
  stream.add('下一段');
  await pg.waitForFunction(()=>document.querySelector('#chat').textContent.includes('第一段长回复'));
  await loc('.reply-wait').waitFor({state:'detached'});
  await atEnd();
  await pg.evaluate(()=>{document.querySelector('#chat').scrollTop=0;});
  await loc('#jumpLatest').waitFor();
  stream.add('继续输出。\n'.repeat(18)+'保留阅读位置');
  stream.add('。');
  await pg.waitForFunction(()=>document.querySelector('#chat').textContent.includes('保留阅读位置'));
  assert.equal(await loc('#chat').evaluate(el=>el.scrollTop),0);
  await loc('#jumpLatest').click();
  await atEnd();
  stream.add('\n结束。');
  stream.end();
  await loc('#chat .musage').waitFor({state:'attached'});
  await atEnd();
  await pg.waitForFunction(()=>document.querySelector('.msg-actions').getBoundingClientRect().bottom<=
    document.getElementById('dsh-closure-pet').getBoundingClientRect().top+1);

  const now=Date.now();
  const records=[{id:'tools-1',title:'第一条 <b>标题</b>',t:now},{id:'tools-2',title:'JavaScript 旅行',t:now-100}];
  conversations.set('tools-2',[{role:'user',content:'历史测试',t:now},{role:'assistant',content:'已载入旧消息',t:now}]);
  await pg.route('**/api/convs',r=>r.fulfill({json:{ok:true,convs:records}}));
  await input.focus();
  await pg.keyboard.press('Control+k');
  await pg.waitForFunction(()=>document.activeElement.id==='histSearch');
  await pg.waitForFunction(()=>document.querySelector('#histList').textContent.includes('第一条'));
  assert.equal(await loc('#histList b').count(),0);
  const search=loc('#histSearch');
  await search.fill('不存在');
  assert.equal(await loc('.hist-empty').count(),1);
  await search.fill(' javaSCRIPT ');
  assert.equal(await loc('.hist-open').count(),1);
  await search.press('ArrowDown');
  assert.equal(await loc('.hist-open:focus').count(),1);
  await pg.keyboard.press('ArrowUp');
  await pg.keyboard.press('Escape');
  assert.equal(await loc('#histWrap[open]').count(),0);
  assert.equal(await pg.evaluate(()=>document.activeElement.id),'input');
  await pg.emulateMedia({reducedMotion:'reduce'});
  await pg.keyboard.press('Meta+k');
  await search.fill('旅行');
  assert.equal(await loc('#histWrap').evaluate(el=>getComputedStyle(el).animationName),'none');
  await search.press('Enter');
  await pg.waitForFunction(()=>document.querySelector('#chat').textContent.includes('已载入旧消息'));
  assert.equal(await loc('.arriving').count(),0);
  await loc('#histBtn').click();
  await loc('#newConvBtn').click();
  await loc('.starter').first().waitFor();
  assert.equal(await loc('.starter').first().evaluate(el=>getComputedStyle(el).animationName),'none');
  assert.deepEqual(errors,[]);
  console.log('PASS suggestion drafts, touch targets, effort, pressure, drop/paste, stream following, history search and reduced motion.');
 } finally { await ctx.close(); }
}

async function checkModelPicker(){
 const {pg,ctx,errors}=await page({viewport:{width:1024,height:768}});
 const loc=selector=>pg.locator(selector);
 const active=()=>pg.evaluate(()=>document.activeElement.id);
 const prefs=()=>pg.evaluate(()=>[localStorage.ds_model,localStorage.ds_effort,localStorage.ds_web]);
 const trigger=loc('#effortBtn'), box=loc('#thinkBox'), slider=loc('#effortSlider');
 const flash='deepseek-v4-flash', pro='deepseek-v4-pro';
 const movingLights=()=>loc('#effortRail').evaluate(rail=>rail.getAnimations({subtree:true})
   .filter(a=>a.effect.getTiming().iterations===Infinity).map(a=>a.animationName));
 try {
  await loc('.starter').first().waitFor();
  assert.equal(await loc('#recoverDraft').isVisible(),false);
  assert.equal(await loc('#toolRow select').count(),0);
  assert.equal(await loc('#effortBtn svg').count(),1);
  assert.equal(await loc('#effortBtn .ds-chev').count(),1);
  assert.equal(await trigger.getAttribute('aria-label'),'模型与推理等级，V4.1 Flash，快速');
  await loc('#input').fill('保留这份草稿');
  await pg.keyboard.press('Control+Shift+m');
  await slider.waitFor();
  assert.equal(await active(),'effortSlider');
  await slider.press('End');
  assert.equal(await loc('#effortMaxHint').isVisible(),true);
  assert.equal(await slider.getAttribute('aria-describedby'),'effortMaxHint');
  assert.ok((await movingLights()).includes('effort-light'));
  assert.ok((await movingLights()).includes('effort-float'));
  await loc('#modelBtn').click();
  assert.deepEqual(await movingLights(),[]);
  await pg.keyboard.press('Escape');
  assert.ok((await movingLights()).includes('effort-float'));
  await pg.keyboard.press('Escape');
  assert.deepEqual(await movingLights(),[]);
  assert.equal(await active(),'input');
  await pg.keyboard.press('Control+Shift+m');
  assert.equal(await slider.inputValue(),'3');
  assert.ok((await movingLights()).includes('effort-light'));
  await slider.press('ArrowLeft');
  assert.equal(await loc('#effortMaxHint').isVisible(),false);
  assert.deepEqual(await movingLights(),[]);
  await loc('#effortFast').click();
  assert.equal(await slider.inputValue(),'0');
  await loc('#effortFast').click();
  assert.equal(await slider.inputValue(),'2');
  await loc('#modelBtn').click();
  await pg.keyboard.press('ArrowDown');
  assert.equal(await pg.evaluate(()=>document.activeElement.dataset.model),pro);
  assert.equal(await loc('#modelOptions [aria-pressed=true]').getAttribute('data-model'),flash);
  await pg.keyboard.press('Escape');
  assert.equal(await active(),'modelBtn');
  await pg.keyboard.press('Escape');
  assert.equal(await active(),'input');
  assert.equal(await loc('#input').inputValue(),'保留这份草稿');
  await loc('#webBox').click();
  await trigger.click();
  await loc('#modelBtn').click();
  await pg.keyboard.press('End');
  await pg.keyboard.press('Enter');
  await loc('#flashPrompt[open]').waitFor();
  await pg.keyboard.press('Escape');
  await loc('#flashPrompt').waitFor({state:'hidden'});
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  assert.equal(await loc('#imgBtn.off').count(),1);
  assert.deepEqual(await prefs(),[pro,'high','1']);
  await loc('#input').click();
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  await pg.reload();
  await loc('.starter').first().waitFor();
  assert.equal(await trigger.getAttribute('aria-label'),'模型与推理等级，V4 Pro，高');
  assert.equal(await loc('#webBox').getAttribute('aria-checked'),'true');
  // Inspect the real request body at the local fixture, without provider calls.
  const index=streams.length;
  await loc('#input').fill('模型选择测试');
  await loc('#sendBtn').click();
  await until(()=>streams.length===index+1);
  const request=requests.at(-1);
  streams[index].add('已收到');
  streams[index].end();
  assert.deepEqual([request.model,request.effort,request.websearch],[pro,'high',true]);
  await loc('#chat .musage').waitFor({state:'attached'});
  await pg.emulateMedia({reducedMotion:'reduce'});
  await pg.keyboard.press('Meta+Shift+m');
  await slider.waitFor();
  assert.equal(await box.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  await slider.press('End');
  assert.equal(await trigger.getAttribute('aria-label'),'模型与推理等级，V4 Pro，最高');
  assert.equal(await loc('.effort-glow').evaluate(el=>getComputedStyle(el).opacity),'1');
  assert.ok(await loc('.effort-thumb').evaluate(thumb=>{
   const track=document.querySelector('.effort-track').getBoundingClientRect();
   return Math.abs(track.right-track.height/2-thumb.getBoundingClientRect().left)<1;
  }),'End key centers the thumb on the right rounded end of the track');
  assert.deepEqual(await movingLights(),[]);
  await loc('#effortReset').click();
  assert.deepEqual(await prefs(),[flash,'off','1']);
  assert.equal(await loc('#imgBtn.off').count(),0);
  await loc('#modelBtn').click();
  await loc('#modelBack').click();
  await loc('#webBox').focus();
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  assert.equal(await box.isVisible(),false);
  // Older installs retained the effort only. Keep their original model mapping.
  await pg.evaluate(()=>{localStorage.removeItem('ds_model');localStorage.ds_effort='low';});
  await pg.reload();
  await loc('.starter').first().waitFor();
  assert.equal(await trigger.getAttribute('aria-label'),'模型与推理等级，V4 Pro，低');
  await trigger.click();
  await pg.keyboard.press('Control+k');
  await loc('#histWrap[open]').waitFor();
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  await pg.keyboard.press('Control+Shift+m');
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  assert.deepEqual(errors,[]);
  console.log('PASS combined model picker, focus return, independent preferences, legacy settings, reset and outgoing body.');
 } finally { await ctx.close(); }
}

async function checkTranscript(){
 const {pg,ctx,errors}=await page({touch:true,viewport:{width:390,height:844}});
 const loc=s=>pg.locator(s);
 const start=streams.length;
 try {
  await loc('.starter').first().waitFor();
  await pg.evaluate(()=>{
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.lastCopy=value;}}});
  });
  await loc('#effortBtn').tap();
  await loc('#effortTicks button').nth(2).tap();
  await loc('#webBox').tap();
  await loc('#input').fill('保留原文 **文字**');
  await loc('#sendBtn').tap();
  await until(()=>streams.length===start+1);
  const first=streams[start];
  assert.equal(await loc('.user .msg-body').textContent(),'保留原文 **文字**');
  assert.equal(await loc('.msg .web-note').count(),1);
  first.event({cola_search:{state:'web_search',query:'徐州天气 <b>预报</b>',attempted:1,success:0}});
  await pg.waitForFunction(()=>document.querySelector('.web-note').textContent.includes('正在查询'));
  assert.equal(await loc('.web-note b').count(),0);
  assert.match(await loc('.web-note').textContent(),/徐州天气/);
  first.event({cola_search:{state:'found',query:'徐州天气 <b>预报</b>',attempted:1,success:1}});
  first.event({cola_search:{state:'found',query:'徐州出行',attempted:2,success:2}});
  first.event({cola_search:{state:'complete',attempted:2,success:2}});
  await loc('.web-note summary').waitFor();
  assert.equal(await loc('.web-note summary').textContent(),'已联网查询 2 次');
  await loc('.web-note summary').tap();
  assert.equal(await loc('.web-note li').count(),2);
  assert.equal(await loc('.web-note b').count(),0);
  await loc('.web-note summary').tap();
  assert.equal(await loc('#sendBtn.stop').getAttribute('aria-label'),'停止');
  first.event({choices:[{delta:{reasoning_content:'思路一。'}}]});
  const toggle=loc('.think-toggle');
  await toggle.waitFor();
  await toggle.press('Enter');
  await pg.waitForFunction(()=>document.querySelector('.think-body').textContent.length>0);
  assert.equal(await loc('.think-body').textContent(),'思路一。');
  await loc('.think-body').tap();
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  await toggle.press('Space');
  assert.equal(await loc('.think-body').isVisible(),false);
  first.event({choices:[{delta:{reasoning_content:'对照。'.repeat(510)}}]});
  await loc('.think-skip').waitFor();
  const parts=['## 本周','计划\n\n先**检查','行李**，再看 <b>路线</b>。\n',fence+'js\nconst note="**原文**";\n'+fence,'\n完成。'];
  for(const part of parts) first.add(part);
  first.event({usage:{completion_tokens:129}});
  first.end({inputTokens:46,totalTokens:175,costMicros:603});
  await loc('.msg-actions').waitFor();
  assert.equal(await loc('.think-skip').isVisible(),false);
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await loc('.msg-body .answer-title').textContent(),'本周计划');
  assert.equal(await loc('.msg-body strong:not(.answer-title)').textContent(),'检查行李');
  assert.equal(await loc('.msg-body b').count(),0);
  assert.equal(await loc('.code-file-body code').textContent(),'const note="**原文**";');
  assert.deepEqual(await loc('.msg-actions > button').evaluateAll(bs=>bs.map(b=>b.title)),['复制','评价回复','朗读','更多']);
  assert.equal(await loc('.musage').isVisible(),false);
  await loc('[aria-label="评价回复"]').tap();
  await loc('.reply-choices button').first().tap();
  await loc('[aria-label="已点赞，修改评价"]').tap();
  assert.equal(await loc('.reply-choices button').first().getAttribute('aria-pressed'),'true');
  await loc('.reply-choices button').last().tap();
  await loc('[aria-label="已点踩，修改评价"]').waitFor();
  await pg.evaluate(()=>{
    Object.defineProperty(window,'speechSynthesis',{value:{
      speak(utterance){window.spoken=utterance;},
      cancel(){window.stopped=true;}
    }});
  });
  await loc('[aria-label="朗读"]').tap();
  assert.equal(await pg.evaluate(()=>window.spoken.text),parts.join(''));
  await loc('[aria-label="停止朗读"]').tap();
  assert.equal(await pg.evaluate(()=>window.stopped),true);
  assert.equal(await loc('[aria-label="朗读"]').count(),1);
  const copy=loc('.copy-reply');
  await copy.tap();
  await pg.waitForFunction(()=>window.lastCopy);
  assert.equal(await pg.evaluate(()=>window.lastCopy),parts.join(''));
  assert.equal(await copy.getAttribute('aria-label'),'已复制');
  await loc('.reply-dots').tap();
  assert.equal(await loc('.musage').textContent(),'175 tokens · ¥0.000603');
  await loc('.musage').tap();
  assert.deepEqual(await loc('.usage-detail dd').allTextContents(),['46 tokens','175 tokens','¥0.000603']);
  await pg.setViewportSize({width:320,height:568});
  assert.ok(await pg.evaluate(()=>['#inputWrap','#chat','.msg.ai','.code-file','.usage-detail'].every(s=>{
   const el=document.querySelector(s);return el.clientWidth>=el.scrollWidth-1;
  })));
  await loc('.musage').tap();
  assert.equal(await loc('.usage-detail').isVisible(),false);
  await pg.waitForFunction(()=>document.querySelector('.copy-reply').getAttribute('aria-label')==='复制');
  assert.equal(await loc('.copy-reply svg').count(),1);
  await loc('#input').fill('中断测试');
  await loc('#sendBtn').tap();
  await until(()=>streams.length===start+2);
  const second=streams[start+1];
  // A new thinking row must not break bottom-follow or push the next line behind the pet.
  const atBottom=()=>pg.waitForFunction(()=>{
    const chat=document.querySelector('#chat');
    return chat.scrollTop>0 && chat.scrollHeight-chat.scrollTop-chat.clientHeight<5;
  },null,{timeout:3000});
  second.event({choices:[{delta:{reasoning_content:'仅有思考，尚无正文。'}}]});
  await loc('.msg.ai').last().locator('.think-toggle').waitFor();
  await atBottom();
  second.event({choices:[{delta:{},finish_reason:'length'}]});
  second.end();
  await loc('.retry-note').waitFor();
  assert.equal(await loc('.retry-note button').count(),3);
  assert.equal(await loc('.msg.ai').last().locator('.think-toggle').getAttribute('aria-expanded'),'true');
  assert.equal(await loc('.msg.ai').last().locator('.msg-actions').count(),0);
  await atBottom();
  await loc('#input').fill('继续测试');
  await loc('#sendBtn').tap();
  await until(()=>streams.length===start+3);
  const third=streams[start+2];
  third.event({choices:[{delta:{reasoning_content:'思路。'}}]});
  await loc('.msg.ai').last().locator('.think-toggle').waitFor();
  third.add('第一行。\n');
  await loc('.msg.ai').last().locator('.msg-body').waitFor();
  await atBottom();
  third.add('正文。\n'.repeat(14)+'最后一行。');
  await loc('.msg.ai').last().getByText('最后一行。',{exact:false}).waitFor();
  await atBottom();
  third.end();
  await loc('.msg.ai').last().locator('.msg-actions').waitFor();
  await atBottom();
  assert.equal(await pg.evaluate(()=>/[\p{Extended_Pictographic}]/u.test(document.querySelector('#chat').textContent+document.querySelector('#inputBar').textContent)),false);
  await pg.waitForFunction(()=>!sending);
  await loc('.retry-note button').last().click();
  assert.equal(await pg.evaluate(()=>sending),false,'an older retry must not send the newest question');
  assert.equal(streams.length,start+3);
  assert.match(await loc('#fbToast').innerText(),/已有新内容/);
  assert.deepEqual(errors,[]);
  console.log('PASS transcript: streamed reasoning, keyboard, files, literal markup, raw copy, receipts and retry actions.');
 } finally { await ctx.close(); }
}

async function checkImageModel(){
 const {pg,ctx,errors}=await page({touch:true});
 const start=streams.length;
 try {
  await pg.locator('.starter').first().waitFor();
  assert.ok(await pg.evaluate(()=>!window.Navigation || window.navigation instanceof Navigation));
  const source=await pg.evaluate(()=>{
   setEffort(2);
   const png=document.createElement('canvas').toDataURL();
   putDraft({text:'看看这张图',image:png});
   setModel('deepseek-v4-pro');
   return png;
  });
  await pg.locator('#sendBtn').tap();
  assert.deepEqual(await pg.evaluate(()=>[$('input').value,pendingImage,messages.length,sending]),['看看这张图',source,0,false]);
  assert.equal(requests.length,start);
  await pg.evaluate(()=>setModel('deepseek-v4-flash'));
  await pg.locator('#sendBtn').tap();
  await until(()=>streams.length===start+1);
  assert.equal(requests[start].messages.at(-1).content[1].image_url.url,source);
  assert.equal(requests[start].effort,'off');
  assert.equal(await pg.evaluate(()=>effortIdx),2,'the preference must survive a vision turn');
  streams[start].add('这是半段回复'); streams[start].disconnect();
  await pg.waitForFunction(()=>!sending);
  assert.equal(await pg.locator('.msg.ai .msg-actions').count(),1);
  assert.match(await pg.locator('.retry-note').innerText(),/中断/);
  assert.deepEqual(await pg.evaluate(()=>[messages.length,messages[1].content,messages[1].model]),[2,'这是半段回复','deepseek-v4-flash']);
  await pg.evaluate(()=>flushConversation(activeConv));
  assert.equal(saves.at(-1).messages[0].content[1].text,'[图片]');
  assert.equal(saves.at(-1).think,'');
  pg.once('dialog',dialog=>dialog.accept());
  await pg.evaluate(()=>{ setModel('deepseek-v4-pro'); regenMsg(1); });
  assert.equal(await pg.evaluate(()=>sending),false);
  assert.equal(requests.length,start+1,'Pro cannot regenerate an image prompt as text');
  assert.match(await pg.locator('#fbToast').innerText(),/切回 Flash/);
  assert.deepEqual(errors,[]);
  console.log('PASS native navigation, Pro attachment retention, actual Flash effort and partial reply.');
 } finally { await ctx.close(); }
}

async function checkHistory(){
 const {pg,ctx,errors}=await page({touch:true});
 const loc=s=>pg.locator(s);
 const flash='deepseek-v4-flash', pro='deepseek-v4-pro', start=streams.length;
 const labels=()=>loc('.msg.ai .msg-model').allTextContents();
 try {
  await loc('.starter').first().waitFor();
  await pg.evaluate(id=>setModel(id),flash);
  for (const [i,model] of [flash,pro].entries()) {
   await loc('#input').fill(i ? '再补充一些' : '旅行清单');
   await loc('#sendBtn').tap();
   await until(()=>streams.length===start+i+1);
   assert.equal(requests[start+i].model,model);
   assert.ok(requests[start+i].messages.every(m=>!('model' in m)));
   // Changing the next model during generation must not relabel this reply.
   await pg.evaluate(id=>setModel(id),i ? flash : pro);
   assert.equal(await loc('.msg-model').last().textContent(),i ? 'V4 Pro' : 'V4.1 Flash');
   streams[start+i].add(i ? '带好雨伞。' : '先准备证件。');
   streams[start+i].end();
   await pg.waitForFunction(()=>!sending);
  }
  await pg.evaluate(()=>flushConversation(activeConv));
  const id=await pg.evaluate(()=>activeConv.id);
  await until(()=>conversations.get(id)?.length===4);
  assert.deepEqual(conversations.get(id).map(m=>m.model),[undefined,flash,undefined,pro]);
  const daysAgo=n=>{const d=new Date();d.setDate(d.getDate()-n);d.setHours(12,30,0,0);return +d;};
  const other='old-history';
  conversations.set(other,[{role:'assistant',content:'旧对话没有型号',t:daysAgo(10)}]);
  const records=[
   {id,title:'旅行清单',t:daysAgo(0)},
   {id:other,title:'<b>昨天</b>',t:daysAgo(1)},
   {id:'week',title:'很长的标题也应该看到完整的搜索结果 [.*]',t:daysAgo(5)},
   {id:'month',title:'一份旧清单',t:daysAgo(10)}
  ];
  let offline=false,failDelete=true,deleted=0;
  await pg.route('**/api/convs',r=>r.fulfill({json:offline ? {ok:false} : {ok:true,convs:records}}));
  await pg.route('**/api/conv?*',r=>{
   if (r.request().method()!=='DELETE') return r.continue();
   deleted++;
   if (!failDelete) records.splice(records.findIndex(x=>x.id===new URL(r.request().url()).searchParams.get('id')),1);
   return r.fulfill({json:{ok:!failDelete}});
  });
  await pg.reload();
  await loc('.msg-model').nth(1).waitFor();
  assert.deepEqual(await labels(),['V4.1 Flash','V4 Pro']);
  assert.equal(await loc('.msg.user .msg-model').count(),0);
  assert.doesNotMatch(await loc('#siteHeader').textContent(),/tok\/s/);
  await pg.emulateMedia({reducedMotion:'reduce'});
  await loc('#histBtn').tap();
  await loc('#histWrap[open] #histList:not([aria-busy])').waitFor();
  assert.deepEqual((await loc('#histList h3').allTextContents()).slice(0,3),['今天','昨天','过去 7 天']);
  assert.match(await loc('#histList h3').last().textContent(),/^\d+ 年 \d+ 月$/);
  assert.equal(await loc('.hist-open[aria-current=true] .t').textContent(),'旅行清单');
  assert.equal(await loc('.hist-open b').count(),0);
  assert.equal(await loc('#histSummary').textContent(),'4');
  await loc('#histSearch').fill('[.*]');
  assert.equal(await loc('#histSummary').textContent(),'1');
  assert.equal(await loc('.hist-open mark').textContent(),'[.*]');
  assert.ok(await loc('.hist-open .t').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await loc('#histClear').tap();
  const trash=loc('[data-id="week"] .del');
  await trash.tap();
  assert.equal(await loc('#histRemoveTitle').textContent(),records[2].title);
  await pg.keyboard.press('Escape');
  await loc('#histConfirm').waitFor({state:'hidden'});
  assert.equal(deleted,0);
  await trash.tap();
  await loc('#histConfirm button[value=delete]').tap();
  await loc('#histError').waitFor();
  assert.equal(deleted,1);
  assert.ok(await trash.isEnabled());
  failDelete=false;
  await trash.tap();
  await loc('#histConfirm button[value=delete]').tap();
  await trash.waitFor({state:'detached'});
  assert.equal(deleted,2);
  assert.equal(await loc('#histSummary').textContent(),'3');
  await loc('[data-id="old-history"] .hist-open').tap();
  await pg.waitForFunction(()=>activeConv.id==='old-history');
  assert.deepEqual(await labels(),[]);
  offline=true;
  await loc('#histBtn').tap();
  await loc('#histRetry').waitFor();
  assert.equal(await loc('.hist-open').count(),3);
  offline=false;
  await loc('#histRetry').tap();
  await loc('#histList:not([aria-busy])').waitFor();
  assert.equal(await loc('#histError').isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('PASS reply models across streaming and reload, legacy history, dates, literal highlights, cancellation, deletion and retry.');
 } finally { await ctx.close(); }
}
