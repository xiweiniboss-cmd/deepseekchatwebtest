import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const root = process.cwd(); const require = createRequire(root + '/index.html');
const { chromium, devices } = require(process.env.COLA_PLAYWRIGHT || 'playwright');
// Optional mobile-emulation check (needs Playwright + Chromium outside this dependency-free project):
//   COLA_PLAYWRIGHT=/path/to/playwright-core COLA_CHROMIUM=/usr/bin/google-chrome node tests/mobile-zoom-smoke.mjs
const json = (r, j) => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(j)); };
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/api/chat-load') return json(r, { ok: true, registered: 1, online: 1, working: 0, activeTasks: 0, statsMs: 1, updatedAt: Date.now() });
  if (u.pathname.startsWith('/api/')) return json(r, u.pathname === '/api/convs' ? { ok: true, convs: [] } : { ok: true, siteKey: '', period: 'peak', serverTime: 0, nextChangeAt: 8 * 3600000 });
  const f = path.join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
  const m = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json', '.ogg': 'audio/ogg' };
  r.writeHead(200, { 'Content-Type': m[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
await new Promise(res => server.listen(0, '127.0.0.1', res));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ executablePath: process.env.COLA_CHROMIUM || undefined, headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block' });
await ctx.route('**/*', r => r.request().url().startsWith(origin) ? r.continue() : r.abort());
await ctx.addInitScript(() => { localStorage.setItem('ds_token', 't'); localStorage.setItem('ds_user', 'tester'); localStorage.ds_flash_1214_seen='1'; localStorage.setItem('ds_notice_ver', 'V2.0-christmas-2026'); });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.goto(origin + '/'); await page.waitForTimeout(3500);

// Keep the whole search switch tappable even with the pressure reading visible.
const search = page.getByRole('switch', { name: '联网搜索' });
await page.waitForSelector('#siteLoadToggleLevel');
await page.evaluate(() => document.fonts.ready);
for (const width of [320, 342, 343, 360, 374, 375, 402, 403, 440, 441, 510, 511, 390]) {
  await page.setViewportSize({ width, height: 844 });
  const box = await search.boundingBox();
  let right = 0;
  for (const id of ['imgBtn','webBox','siteLoadToggle','effortBtn','sendBtn']) {
    const button = await page.locator('#'+id).boundingBox();
    assert.ok(button.height >= 44 && button.width >= 44, id+' touch target at '+width);
    assert.equal(button.y, box.y, id+' wrapped at '+width);
    assert.ok(button.x >= right && button.x + button.width <= width, id+' overflow at '+width);
    right = button.x + button.width;
  }
  assert.ok(await page.locator('#inputWrap').evaluate(el => el.scrollWidth <= el.clientWidth), 'composer overflow at '+width);
}
await search.locator('.webLabel').tap();
assert.equal(await search.getAttribute('aria-checked'), 'true');
assert.equal(await page.evaluate(() => localStorage.getItem('ds_web')), '1');
await page.tap('#webSwitch');
assert.equal(await search.getAttribute('aria-checked'), 'false');
assert.equal(await page.evaluate(() => localStorage.getItem('ds_web')), '0');

const cdp = await ctx.newCDPSession(page);
// Real touch drags both ways. A transformed thumb must not widen the popover.
await page.tap('#effortBtn');
await page.locator('#effortRail').waitFor();
// The maximum setting has a continuous light effect. Only wait for the panel and thumb to settle.
const settlePicker = () => page.locator('#thinkBox').evaluate(box => Promise.all(
  box.getAnimations({ subtree: true }).filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished)
));
await settlePicker();
const rail = await page.locator('#effortRail').boundingBox();
const moveRail = (type, fraction) => cdp.send('Input.dispatchTouchEvent', {
  type, touchPoints: type === 'touchEnd' ? [] : [{ x: rail.x + 22 + fraction * (rail.width - 44), y: rail.y + rail.height / 2 }]
});
for (const toMax of [true, false]) {
  await moveRail('touchStart', toMax ? 0 : 1);
  for (let step = 1; step <= 12; step++) {
    await moveRail('touchMove', toMax ? step / 12 : 1 - step / 12);
    if (step === 6) {
      await page.waitForFunction(() => Math.abs(Number(document.getElementById('effortRail').style.getPropertyValue('--drag')) - .5) < .03);
    }
  }
  await moveRail('touchEnd');
  assert.equal(await page.locator('#effortRail.dragging').count(), 0);
  await page.waitForFunction(max => document.querySelector('#effortSlider').value === (max ? '3' : '0'), toMax);
  await settlePicker();
  assert.equal(await page.locator('#effortMaxHint').isVisible(), toMax);
  assert.equal(await page.locator('.effort-stars').evaluate(el => getComputedStyle(el).opacity), toMax ? '1' : '0');
  assert.equal(await page.locator('.effort-dots').evaluate(el => getComputedStyle(el).opacity), toMax ? '0' : '1');
  const ends = await page.evaluate(max => {
    const track = document.querySelector('.effort-track').getBoundingClientRect();
    const fill = document.querySelector('.effort-fill').getBoundingClientRect();
    const thumb = document.querySelector('.effort-thumb');
    const center = thumb.getBoundingClientRect().left;
    const radius = parseFloat(getComputedStyle(thumb, '::after').width) / 2;
    const tick = document.querySelector('#effortTicks button[aria-pressed=true]').getBoundingClientRect();
    return {
      gap: (max ? track.right - center : center - track.left) - radius,
      fillOffset: fill.right - center,
      tickOffset: tick.left + tick.width / 2 - center
    };
  }, toMax);
  assert.ok(ends.gap <= 0, `exposed track beyond the thumb: ${ends.gap}px`);
  assert.ok(Math.abs(ends.fillOffset) < 1, 'fill ends at the thumb');
  assert.ok(Math.abs(ends.tickOffset) < 1, 'thumb stays centered on the selected label');
  assert.ok(await page.locator('#thinkBox').evaluate(box => box.scrollWidth <= box.clientWidth));
}
await page.tap('#modelBtn');
await page.tap('#modelBack');
await page.tap('#effortBtn');
await page.locator('#thinkBox').waitFor({state:'hidden'});
const tap = async (x, y) => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await page.waitForTimeout(30); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); };
const center = async sel => { const b = await page.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
await page.evaluate(() => {
  window.__ts = []; window.__clicks = {};
  document.addEventListener('touchstart', e => window.__ts.push(e.defaultPrevented), { capture: true });
  document.addEventListener('click', e => { const el = e.target.closest('button, .switch, #input'); if (el) window.__clicks[el.id || el.className] = (window.__clicks[el.id || el.className] || 0) + 1; }, true);
});

assert.match(await page.evaluate(() => document.querySelector('meta[name=viewport]').content), /maximum-scale=1\.0, user-scalable=no/);

// 1. pinch and gesture events do not zoom
await cdp.send('Input.synthesizePinchGesture', { x: 195, y: 400, scaleFactor: 2.5, relativeSpeed: 300 }); await page.waitForTimeout(400);
assert.equal(await page.evaluate(() => window.visualViewport.scale), 1);
assert.deepEqual(await page.evaluate(() => ['gesturestart', 'gesturechange', 'gestureend'].map(n => { const e = new Event(n, { cancelable: true, bubbles: true }); document.body.dispatchEvent(e); return e.defaultPrevented; })), [true, true, true]);

// 2. a fast second tap on empty (non-interactive) area is intercepted
// Leave room for touch hit slop. The center of the chat now has starter buttons.
const chat = await page.locator('#chat').boundingBox();
const empty = { x:chat.x+chat.width/2, y:chat.y+32 };
assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y).id,empty),'chat');
await tap(empty.x, empty.y); await page.waitForTimeout(100); await tap(empty.x, empty.y);
assert.deepEqual(await page.evaluate(() => window.__ts.splice(0)), [false, true]);

// 3. fast double tap on buttons / switches / inputs: nothing is swallowed
for (const sel of ['#newBtn', '#sendBtn', '#imgBtn', '#webBox', '#input']) {
  await page.evaluate(() => { window.__ts.length = 0; window.__clicks = {}; });
  const p = await center(sel);
  await tap(p.x, p.y); await page.waitForTimeout(90); await tap(p.x, p.y); await page.waitForTimeout(150);
  const prevented = await page.evaluate(() => window.__ts.splice(0));
  assert.deepEqual(prevented, [false, false], sel + ' second touchstart must not be prevented');
  const clicks = await page.evaluate(() => Object.values(window.__clicks).reduce((a, b) => a + b, 0));
  assert.equal(clicks, 2, sel + ' both quick taps must produce a click (got ' + clicks + ')');
  await page.evaluate(() => { const w = document.getElementById('noticeWrap'); if (w) w.classList.remove('show'); });
}

// 4. input focus + typing, scrolling, pet triple-tap and drag
await page.click('#input'); await page.keyboard.type('hello'); assert.equal(await page.inputValue('#input'), 'hello');
await page.evaluate(() => { const c = document.getElementById('chat'); for (let i = 0; i < 40; i++) { const d = document.createElement('div'); d.className = 'msg ai'; d.textContent = 'line ' + i; c.appendChild(d); } });
// Let Chromium commit the newly scrollable layer before dispatching the gesture.
await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
await cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 300, yDistance: -300, speed: 800 }); await page.waitForTimeout(400);
assert.ok(await page.evaluate(() => document.getElementById('chat').scrollTop) > 100);
const pet = await page.locator('#dsh-closure-pet').boundingBox();
const px = pet.x + pet.width * 0.5, py = pet.y + pet.height * 0.55;
for (let i = 0; i < 3; i++) { await tap(px, py); await page.waitForTimeout(110); }
await page.waitForTimeout(700);
assert.equal(await page.evaluate(() => document.body.classList.contains('cl-pet-feedback-open')), true);
assert.deepEqual(errors, []);
await browser.close(); server.close();
console.log('PASS mobile emulation: pinch/gesture blocked, empty-area double tap guarded, fast taps on buttons/switch/input all fire, input/scroll/pet triple-tap work.');
