import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import worker from '../_worker.js';

test('桌宠静态资源响应头带长缓存与 stale-while-revalidate', async () => {
  const env = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith('.webm')) {
          return new Response('vid', { status: 200, headers: { 'Content-Type': 'video/webm' } });
        }
        if (u.pathname === '/index.html') {
          return new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
        }
        return new Response('nf', { status: 404 });
      },
    },
  };
  const assetRes = await worker.fetch(new Request('https://deepseekchatkele.pages.dev/dsh-closure/assets/video/interact_1.webm'), env);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=604800, stale-while-revalidate=86400');

  const fontRes = await worker.fetch(new Request('https://deepseekchatkele.pages.dev/fonts/proportional.woff2'), env);
  assert.equal(fontRes.status, 404);

  const htmlRes = await worker.fetch(new Request('https://deepseekchatkele.pages.dev/index.html'), env);
  assert.equal(htmlRes.headers.get('cache-control'), null);
});

test('两页共用的版本化壁纸只缓存有效的图片响应', async () => {
  const image = '/bg-closure-v2.jpg';
  for (const file of ['closure-on-cola.css','admin-closure.css']) {
    assert.ok(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8').includes(image));
  }
  for (const status of [200,206,304,404]) {
    const env = {ASSETS:{fetch:()=>new Response(null,{status,headers:{'content-type':'image/jpeg'}})}};
    const result = await worker.fetch(new Request('https://cola.example'+image),env);
    assert.equal(result.status,status);
    assert.equal(result.headers.get('cache-control'),status<300?'public, max-age=31536000, immutable':null);
  }
  const fallback = {ASSETS:{fetch:()=>new Response('fallback',{headers:{'content-type':'text/html'}})}};
  assert.equal((await worker.fetch(new Request('https://cola.example'+image),fallback)).status,404);
});

async function runPetHarness({
  safariSprite = false, warm = true, connection = {}, canvasFallback = false, delayVideo,
  storage = new Map(), startupNotice = 'off',
} = {}) {
  const code = fs.readFileSync(new URL('../dsh-closure-pet.web.js', import.meta.url), 'utf8');
  const listeners = new Map();
  const docListeners = new Map();
  const requests = [], images = [], intervals = [], revoked = [];
  let loadCalls = 0;
  let decodeCalls = 0;
  let fetchCalls = 0;

  function makeEl(tag, ns) {
    const classes = new Set();
    const attrs = new Map();
    const elListeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      namespaceURI: ns || null,
      id: '',
      style: {
        cssText: '',
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      },
      dataset: {},
      children: [],
      childNodes: [],
      parentNode: null,
      offsetWidth: 210,
      offsetHeight: 177,
      width: 300,
      height: 252,
      naturalWidth: 2700,
      naturalHeight: 2016,
      muted: false,
      defaultMuted: false,
      playsInline: false,
      autoplay: false,
      preload: '',
      loop: false,
      paused: true,
      ended: false,
      readyState: 0,
      currentTime: 0,
      playbackRate: 1,
      _src: '',
      get src() { return this._src; },
      set src(v) { this._src = v; if (this.tagName === "IMG") images.push(v); },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, on) {
          const next = on === undefined ? !classes.has(c) : !!on;
          if (next) classes.add(c); else classes.delete(c);
          return next;
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        el.childNodes.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = el;
        const i = ref ? el.childNodes.indexOf(ref) : -1;
        if (i >= 0) { el.children.splice(i, 0, child); el.childNodes.splice(i, 0, child); }
        else { el.children.push(child); el.childNodes.push(child); }
        return child;
      },
      removeChild(child) {
        const i = el.children.indexOf(child);
        if (i >= 0) { el.children.splice(i, 1); el.childNodes.splice(i, 1); child.parentNode = null; }
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, []);
        elListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = elListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      load() {
        loadCalls++;
        el.readyState = 4;
        const arr = (elListeners.get('loadeddata') || []).slice();
        arr.forEach((fn) => fn());
      },
      decode() {
        decodeCalls++;
        return Promise.resolve();
      },
      play() {
        el.paused = false;
        return Promise.resolve();
      },
      pause() {
        el.paused = true;
      },
      canPlayType(t) {
        return !safariSprite && t.includes('vp9') ? 'probably' : '';
      },
      getContext() {
        return {
          font: '',
          setTransform() {},
          clearRect() {},
          scale() {},
          fillRect() {},
          strokeRect() {},
          fillText() {},
          drawImage() {},
          measureText(s) { return { width: String(s).length * 16 }; },
        };
      },
      getBoundingClientRect() {
        return { left: 1000, top: 500, width: 210, height: 177 };
      },
      getAnimations() { return []; },
      animate() { return { onfinish: null, cancel() {} }; },
    };
    return el;
  }

  function FakeElement() {}
  FakeElement.prototype.animate = function () { return { onfinish: null, cancel() {} }; };
  function FakeImage() { return makeEl('img'); }
  if (!canvasFallback) FakeImage.prototype.decode = function () { return Promise.resolve(); };

  const head = makeEl('head');
  const body = makeEl('body');
  const docEl = makeEl('html');
  docEl.clientWidth = 1280;
  docEl.clientHeight = 800;

  const timers = [];
  const document = {
    currentScript: { dataset: { startupNotice } },
    head,
    body,
    documentElement: docEl,
    hidden: false,
    fonts: { load: () => Promise.resolve() },
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag, ns),
    getElementById(id) {
      const visit = (root) => {
        if (root.id === id) return root;
        for (const c of root.children) {
          const found = visit(c);
          if (found) return found;
        }
        return null;
      };
      return visit(head) || visit(body) || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
  };

  const sandbox = {
    __dshForceSafariAlpha: safariSprite,
    Element: FakeElement,
    HTMLImageElement: FakeImage,
    Image: FakeImage,
    console: { info() {}, warn() {}, error() {} },
    navigator: { connection, userAgent: safariSprite ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' : 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36' },
    location: { href: 'https://deepseekchatkele.pages.dev/', search: '' },
    URL: class extends URL {
      static createObjectURL() { return 'blob:https://deepseekchatkele.pages.dev/' + (++fetchCalls); }
      static revokeObjectURL(url) { revoked.push(url); }
    },
    Response,
    Request,
    Headers,
    Event,
    Blob,
    Math,
    Date,
    Number,
    String,
    Object,
    Array,
    Set,
    Map,
    Promise,
    JSON,
    isFinite,
    parseInt,
    Uint8Array,
    performance: { now: () => Date.now() },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout(t) { if (t) t.cleared = true; },
    setInterval(fn, ms) { const t = {fn, ms, cleared:false}; intervals.push(t); return t; },
    clearInterval(t) { if (t) t.cleared = true; },
    requestAnimationFrame(fn) { timers.push({ fn, ms: 16, cleared: false, raf: true }); return timers.length; },
    cancelAnimationFrame() {},
    fetch(input, init) {
      const u = String(input); requests.push(u);
      if (u.includes('/api/pricing-period')) {
        return Promise.resolve(new Response(JSON.stringify({
          period: 'valley',
          serverTime: Date.now(),
          nextChangeAt: Date.now() + 3600000,
        })));
      }
      if (/\.(webm|mp4|ogg)$/.test(u)) {
        assert.equal(init && init.cache, 'force-cache', '静态音视频应走浏览器缓存而非 no-store');
        if (delayVideo && !u.endsWith('.ogg')) return delayVideo();
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4])));
      }
      return Promise.resolve(new Response('{}'));
    },
    document,
  };
  sandbox.window = sandbox;
  sandbox.window.innerWidth = 1280;
  sandbox.window.innerHeight = 800;
  sandbox.window.devicePixelRatio = 1;
  sandbox.window.getComputedStyle = () => ({ display: 'block', visibility: 'visible', colorScheme: 'dark' });
  sandbox.window.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  sandbox.window.removeEventListener = () => {};
  sandbox.window.dispatchEvent = e => { for (const fn of listeners.get(e.type) || []) fn(e); };

  vm.runInNewContext(code, sandbox);
  const settleAsync = async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
  };
  await settleAsync();

  for (const t of timers.slice()) {
    if (!t.cleared && !t.raf && t.ms <= 200) {
      t.cleared = true;
      t.fn();
      await settleAsync();
    }
  }
  async function runTimer(t) { t.cleared = true; t.fn(); await settleAsync(); }
  if (warm) {
    for (const stage of [1500, 650]) {
      const t = timers.find(t => !t.cleared && t.ms === stage);
      if (t) await runTimer(t);
    }
  }
  return {
    requests, images, intervals, docListeners, settleAsync,
    api: sandbox.__dshClosurePet,
    document,
    docEl,
    listeners,
    timers,
    flushTimers: async (maxMs = 300) => {
      for (const timer of timers.slice()) {
        if (!timer.cleared && !timer.raf && timer.ms <= maxMs) {
          timer.cleared = true;
          timer.fn();
          await settleAsync();
        }
      }
    },
    getLoadCalls: () => loadCalls,
    getBlobCount: () => fetchCalls, revoked,
    getDecodeCalls: () => decodeCalls,
  };
}

test('初次使用和无效设置采用默认值，已有尺寸与静音跨刷新保留，预览不写入', async () => {
  const key = 'dshcl-settings';
  for (const raw of [undefined, '{', '{"size":0,"volume":null}']) {
    const storage = new Map(raw ? [[key, raw]] : []);
    const { api } = await runPetHarness({ storage });
    assert.equal(api.settings.size, 0.7);
    assert.equal(api.settings.volume, 0.7);
  }
  for (const size of [0.6, 1, 1.2]) {
    const saved = JSON.stringify({ size, sound:true, volume:0 });
    const storage = new Map([[key, saved]]);
    const { api } = await runPetHarness({ storage });
    assert.equal(api.settings.size, size);
    assert.equal(api.settings.volume, 0);
    assert.equal(api.settings.sound, true);
    api.setSettings({ size:1.4, volume:0.86 }, false);
    assert.equal(api.settings.size, 1.4);
    assert.equal(api.settings.volume, 0.86);
    assert.equal(storage.get(key), saved);
    api.setSettings({ size, volume:0 });
    const reload = await runPetHarness({ storage });
    assert.equal(reload.api.settings.size, size);
    assert.equal(reload.api.settings.volume, 0);
  }
});

test('开屏默认关闭且不调度，清理旧延时后依然触发实际峰谷提醒', async () => {
  const storage = new Map([['dshcl-startup-delay', '86400000000']]);
  const h = await runPetHarness({ storage });
  assert.equal(storage.has('dshcl-startup-delay'), false);
  assert.equal(h.api.lastState.period, 'valley');
  assert.equal(h.api.startup.enabled, false);
  assert.equal(h.api.startup.pending, false);
  assert.ok(h.timers.every(t => t.ms <= 2147483647));
  await h.flushTimers(5000);
  assert.equal(h.api.layers.overlay, null);
  h.api.applyState({ ...h.api.lastState, period:'peak', periodSeq:1 });
  assert.equal(h.api.layers.overlay, 'peak_time');
});

test('显式开启时首次有效时段只提示一次，切换时段取消过期提示', async () => {
  const h = await runPetHarness({ startupNotice:'on' });
  assert.equal(h.api.startup.pending, true);
  assert.equal(h.api.startup.delay, 5000);
  await h.flushTimers(5000);
  assert.equal(h.api.layers.overlay, 'valley_time');
  h.api.applyState({ ...h.api.lastState });
  assert.equal(h.api.startup.pending, false);
  const switched = await runPetHarness({ startupNotice:'on' });
  switched.api.applyState({ ...switched.api.lastState, period:'peak', periodSeq:1 });
  assert.equal(switched.api.startup.pending, false);
  await switched.flushTimers(5000);
  assert.equal(switched.api.layers.overlay, 'peak_time');
  assert.equal(switched.api.layers.queue.length, 0);
});

test('Chrome 视频桌宠：预热后零延迟同步响应点击，连续点击立即交替不积压，微抖动不被误判为拖拽', async () => {
  const { api, document, docEl, listeners, getLoadCalls, flushTimers } = await runPetHarness({ safariSprite: false });
  assert.equal(api.phase, 'running');
  assert.equal(api.animation, 'Idle');
  const loadsAfterPrewarm = getLoadCalls();

  const hitSvg = document.getElementById('dsh-closure-pet-hit');
  assert.ok(hitSvg, '应挂载原生 SVG 命中层以避免全局 mousemove 重排');
  const firstShape = hitSvg.children[0].children[0];
  const emit = (type, props) => {
    const ev = {
      type,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      cancelable: true,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...props,
    };
    for (const fn of listeners.get(type) || []) fn(ev);
  };

  const posBefore = { ...api.position };
  emit('pointerdown', { target: firstShape, clientX: posBefore.x + 100, clientY: posBefore.y + 80 });
  assert.equal(docEl.classList.contains('dshcl-dragging'), false, '普通点击按下不应给 html 加全页拖拽锁');
  emit('pointermove', { target: firstShape, clientX: posBefore.x + 104, clientY: posBefore.y + 82 });
  assert.equal(docEl.classList.contains('dshcl-dragging'), false, '4px 微抖动不应触发拖拽锁');
  emit('pointerup', { target: firstShape, clientX: posBefore.x + 104, clientY: posBefore.y + 82 });

  const firstClip = api.animation;
  assert.ok(firstClip === 'Interact_1' || firstClip === 'Interact_2', '首次点击应同步立即切入交互动作');
  assert.equal(getLoadCalls(), loadsAfterPrewarm, '点击已预热动作不应再次调用 video.load()');
  assert.equal(api.layers.queue.length, 0);


  // 动画播放中途立即再点：应立即切换到另一支交互动作；气泡延后到连点窗口结束再出，避免三连击反馈时闪 tok/s
  emit('pointerdown', { target: firstShape, clientX: posBefore.x + 100, clientY: posBefore.y + 80 });
  emit('pointerup', { target: firstShape, clientX: posBefore.x + 100, clientY: posBefore.y + 80 });
  const secondClip = api.animation;
  assert.notEqual(secondClip, firstClip, '播放中再次点击应立即切换到另一支动作');
  assert.equal(api.layers.queue.length, 0);
  assert.equal(getLoadCalls(), loadsAfterPrewarm, '连续点击也不应再次调用 video.load()');
  await flushTimers(300);
  const bubbleTextEl = document.getElementById('dsh-closure-pet-bubble').children[1];
  assert.ok(String(bubbleTextEl.innerHTML || '').length > 0, '连点窗口结束后应出现气泡台词');

  // 真实拖拽：使用 GPU translate3d 更新坐标
  const petHost = document.getElementById('dsh-closure-pet');
  emit('pointerdown', { target: firstShape, clientX: posBefore.x + 100, clientY: posBefore.y + 80 });
  emit('pointermove', { target: firstShape, clientX: posBefore.x - 40, clientY: posBefore.y - 30 });
  assert.equal(docEl.classList.contains('dshcl-dragging'), true);
  assert.match(petHost.style.transform, /^translate3d\(/);
  emit('pointerup', { target: firstShape, clientX: posBefore.x - 40, clientY: posBefore.y - 30 });
  assert.equal(docEl.classList.contains('dshcl-dragging'), false);
});

test('Safari/iOS WebP 图集桌宠：预热后点击与回待机均复用已解码图集，零重解码响应', async () => {
  const { api, document, listeners, getDecodeCalls } = await runPetHarness({ safariSprite: true });
  assert.equal(api.phase, 'running');
  assert.equal(api.animation, 'Idle');
  const decodesAfterPrewarm = getDecodeCalls();
  assert.equal(decodesAfterPrewarm, 3, '启动后应预解码 Idle + Interact_1 + Interact_2 三份图集');

  const firstShape = document.getElementById('dsh-closure-pet-hit').children[0].children[0];
  const emit = (type, props) => {
    const ev = {
      type,
      button: 0,
      pointerId: 1,
      pointerType: 'touch',
      cancelable: true,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...props,
    };
    for (const fn of listeners.get(type) || []) fn(ev);
  };

  // 触摸端 7px 手指抖动仍应判定为点击（阈值 10px）
  const posBefore = { ...api.position };
  emit('pointerdown', { target: firstShape, clientX: posBefore.x + 60, clientY: posBefore.y + 60 });
  emit('pointermove', { target: firstShape, clientX: posBefore.x + 66, clientY: posBefore.y + 63 });
  emit('pointerup', { target: firstShape, clientX: posBefore.x + 66, clientY: posBefore.y + 63 });

  const firstClip = api.animation;
  assert.ok(firstClip === 'Interact_1' || firstClip === 'Interact_2');
  assert.equal(getDecodeCalls(), decodesAfterPrewarm, 'Safari 点击不应重新解码 WebP 图集');

  emit('pointerdown', { target: firstShape, clientX: posBefore.x + 60, clientY: posBefore.y + 60 });
  emit('pointerup', { target: firstShape, clientX: posBefore.x + 60, clientY: posBefore.y + 60 });
  assert.notEqual(api.animation, firstClip);
  assert.equal(getDecodeCalls(), decodesAfterPrewarm, '连续点击不应重新解码 WebP 图集');
});

test('桌宠只在第三次完整轻点时邀请反馈，取消、拖动和点空白均中断连击', async () => {
  const { document, listeners } = await runPetHarness();
  const shape = document.getElementById('dsh-closure-pet-hit').children[0].children[0];
  let invites = 0;
  listeners.set('cola-pet-feedback', [() => invites++]);
  function pointer(type, target = shape, x = 50) {
    const event = { type, target, pointerId:1, button:0, clientX:x, clientY:50, stopImmediatePropagation() {} };
    for (const fn of listeners.get(type) || []) fn(event);
  }
  function tap() { pointer('pointerdown'); pointer('pointerup'); }
  tap(); tap(); pointer('pointerdown', document.body);
  tap(); tap(); pointer('pointerdown'); pointer('pointercancel');
  tap(); tap(); pointer('pointerdown'); pointer('pointermove', shape, 90); pointer('pointerup', shape, 90);
  tap(); tap();
  assert.equal(invites, 0);
  tap();
  assert.equal(invites, 1);
});

test('桌宠慢网/省流空闲只取 Idle；首次主动轻点按需取当前交互，不请求另一种格式', async () => {
  for (const safariSprite of [false, true]) {
    for (const connection of [{saveData:true}, {effectiveType:'3g'}]) {
      const h = await runPetHarness({safariSprite, connection});
      const media = () => [...h.requests, ...h.images].filter(u => /\.(webm|mp4|webp)$/.test(u));
      assert.equal(media().length, 1);
      assert.ok(!h.requests.some(u => /voice|\.ogg|hardware|config/.test(u)));
      assert.ok(!h.intervals.some(t => !t.cleared && t.ms <= 15000));
      const target = h.document.getElementById('dsh-closure-pet-hit').children[0].children[0];
      for (const type of ['pointerdown','pointerup']) for (const fn of h.listeners.get(type)) {
        fn({type, target, pointerId:1, button:0, clientX:50, clientY:50, stopImmediatePropagation(){}});
      }
      await h.settleAsync();
      assert.match(h.api.animation, /^Interact_[12]$/);
      assert.equal(media().length, 2);
      assert.ok(media().every(u => u.endsWith(safariSprite?'.webp':'.webm')));
    }
  }
});

test('待机预热分开进行，后台停止、回到前台续跑；图片/字体/硬件不在首屏热身', async () => {
  const h = await runPetHarness({safariSprite:true, warm:false});
  assert.equal(h.images.length, 1);
  assert.equal(h.document.getElementById('dsh-closure-pet-bubble'), null);
  assert.equal(h.api.debug.plate, null);
  h.document.hidden = true;
  h.docListeners.get('visibilitychange').forEach(f => f());
  await h.flushTimers(2000);
  assert.equal(h.images.length, 1);
  assert.ok(!h.intervals.some(t => !t.cleared));
  h.document.hidden = false;
  h.docListeners.get('visibilitychange').forEach(f => f());
  await h.flushTimers(1500);
  assert.equal(h.images.length, 2);
  await h.flushTimers(650);
  assert.equal(h.images.length, 3);
});

test('双 MP4 降级只请求同动作的彩色和 alpha，保留公开路径', async () => {
  const h = await runPetHarness({safariSprite:true, canvasFallback:true});
  assert.deepEqual(h.requests.filter(u=>/\.(webm|mp4)$/.test(u)).map(u=>u.split('/').pop()).sort(), ['idle.a.mp4','idle.mp4']);
  assert.equal(h.api.animation, 'Idle');
  assert.equal(h.images.length, 0);
});

test('分析命中测试的 13824 个单元与发布版遮罩逐位一致，透明边界仍不可点', async () => {
  const {api, document} = await runPetHarness({warm:false});
  api.setSettings({mirror:'never'}, false);
  const {x,y} = api.position;
  const host = document.getElementById('dsh-closure-pet');
  const w = parseFloat(host.style.width), h = parseFloat(host.style.height);
  const cells = Buffer.alloc(128*108);
  for (let iy=0; iy<108; iy++) for (let ix=0; ix<128; ix++) {
    cells[iy*128+ix] = +api.hitTest(x + (ix + .5)*w/128, y + (iy + .5)*h/108);
  }
  assert.equal(createHash('sha256').update(cells).digest('hex'), '6f9941ee4af507983fe22a60fb88589f665c0fe5d44fa990a77898ae588f5929');
  assert.equal(api.hitTest(x-1, y), false);
  assert.equal(api.hitTest(x+w, y+h), false);
});

test('销毁播放器释放已加载的视频，迟到的资源不会再创建 Blob URL', async () => {
  for (const canvasFallback of [false,true]) {
    const options = {safariSprite:canvasFallback, canvasFallback, warm:false};
    const loaded = await runPetHarness(options);
    assert.equal(loaded.getBlobCount(), canvasFallback ? 2 : 1);
    loaded.api.dispose();
    assert.equal(new Set(loaded.revoked).size, loaded.getBlobCount());
    const pending = [];
    const late = await runPetHarness({...options, delayVideo:() => new Promise(r => pending.push(r))});
    assert.equal(pending.length, canvasFallback ? 2 : 1);
    late.api.dispose();
    for (const resolve of pending) resolve(new Response('video'));
    await late.settleAsync();
    assert.equal(late.getBlobCount(),0);
  }
});
