import { siteAssets } from './site-assets.mjs';
// 反馈系统 / 后台登录加固测试：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
import worker from '../_worker.js';

const KEY = 'test-admin-key-not-real';
const SELF = 'https://deepseekchatkele.pages.dev';

function memKV(init = {}) {
  const m = new Map(Object.entries(init));
  const log = [];
  return {
    m, log, failPut: null,
    async get(k) { log.push(['get', k]); return m.has(k) ? m.get(k) : null; },
    async put(k, v, o) { log.push(['put', k, o]); if (this.failPut && this.failPut(k)) throw new Error('kv put fail'); m.set(k, String(v)); },
    async delete(k) { log.push(['delete', k]); m.delete(k); },
    async list({ prefix = '' } = {}) { log.push(['list', prefix]); return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
  };
}
function memR2(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m, puts: [], deleted: [], failPutAt: -1,
    async put(k, v, o) { if (this.puts.length === this.failPutAt) { this.puts.push(k); throw new Error('r2 fail'); } this.puts.push(k); m.set(k, { data: new Uint8Array(v), type: o && o.httpMetadata && o.httpMetadata.contentType }); },
    async get(k) { const o = m.get(k); return o ? { body: o.data, size: o.data.length, httpMetadata: { contentType: o.type } } : null; },
    async delete(k) { this.deleted.push(k); m.delete(k); },
  };
}
function makeEnv(extra = {}) {
  return {
    FEEDBACK_ADMIN_KEY: KEY,
    FEEDBACK_KV: memKV({
      tp0k_write_ok: '1',
      fb_1731000000000abc: JSON.stringify({ id: 'fb_1731000000000abc', site: '[DeepSeek站]', text: 'hi', files: [{ key: 'fb/1_a.svg', name: 'a.svg', type: 'image/svg+xml' }], t: 1731000000000 }),
      sess_secret: 'SESSION', conv_1: 'CHAT',
    }),
    FEEDBACK_BUCKET: memR2({
      'fb/1_a.svg': { data: new TextEncoder().encode('<svg onload=alert(1)>'), type: 'image/svg+xml' },
      'fb/2_b.png': { data: new Uint8Array([1, 2, 3]), type: 'image/png' },
      'other/secret.txt': { data: new Uint8Array([1]), type: 'text/plain' },
    }),
    ASSETS: siteAssets,
    ...extra,
  };
}
async function call(env, p, { method = 'GET', headers = {}, body, cookie, ip = '203.0.113.9' } = {}) {
  const h = new Headers({ 'cf-connecting-ip': ip, ...headers });
  if (cookie) h.set('cookie', cookie);
  let b = body;
  if (body !== undefined && !(body instanceof FormData) && typeof body !== 'string') { b = JSON.stringify(body); if (!h.has('content-type')) h.set('content-type', 'application/json'); }
  const req = new Request(SELF + p, { method, headers: h, body: b });
  return worker.fetch(req, env, { waitUntil() {} });
}
async function login(env) {
  const r = await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: SELF } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

/* ---------- 登录 ---------- */
test('登录：JSON + 同源，下发 HttpOnly Secure SameSite=Strict 12 小时 Cookie', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: 'key=' + KEY, headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const r = await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: SELF, 'sec-fetch-site': 'same-origin' } });
  assert.equal(r.status, 200);
  const sc = r.headers.get('set-cookie');
  for (const f of ['dsk_admin=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=43200', 'Path=/']) assert.ok(sc.includes(f), f);
  assert.ok(!sc.includes(KEY));
});

test('登录：同一 IP（IPv6 /64）错 10 次锁定，计数键不带域名（预览域名共用）', async () => {
  const env = makeEnv();
  for (let i = 0; i < 10; i++) assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: 'x' }, headers: { origin: SELF }, ip: '2001:db8:5:6::' + (i + 1) })).status, 403);
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: SELF }, ip: '2001:db8:5:6::99' })).status, 429);
  assert.ok(env.FEEDBACK_KV.m.has('admfail_deepseekchatkele_2001:db8:5:6::/64'));
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: SELF }, ip: '198.51.100.1' })).status, 200);
});

test('后台接口：?key= 不再有效，只认 Cookie；写操作要求同源', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/api/admin/feedbacks?key=' + KEY)).status, 403);
  assert.equal((await call(env, '/api/admin/users?key=' + KEY)).status, 403);
  const cookie = await login(env);
  const r = await call(env, '/api/admin/feedbacks', { cookie });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).feedbacks.length, 1);
  assert.equal((await call(env, '/api/admin/feedbacks', { method: 'DELETE', cookie, body: { ids: ['fb_1731000000000abc'] }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.ok(env.FEEDBACK_KV.m.has('fb_1731000000000abc'));
  const d = await call(env, '/api/admin/feedbacks', { method: 'DELETE', cookie, body: { ids: ['fb_1731000000000abc', 'sess_secret'] }, headers: { origin: SELF } });
  assert.equal(d.status, 400);
  const batch = await d.json();
  assert.deepEqual([batch.ok,batch.deleted,batch.failed],[false,1,1]);
  assert.deepEqual(batch.results.map(r=>r.status),['deleted','failed']);
  assert.ok(!env.FEEDBACK_KV.m.has('fb_1731000000000abc'));
  assert.ok(env.FEEDBACK_KV.m.has('sess_secret'), '非反馈键不能被删');
  assert.deepEqual(env.FEEDBACK_BUCKET.deleted, ['fb/1_a.svg']);
  // 伪造 / 过期 Cookie
  const exp = Math.floor(Date.now() / 1000) + 100;
  assert.equal((await call(env, '/api/admin/feedbacks', { cookie: 'dsk_admin=' + exp + '.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })).status, 403);
  assert.equal((await call(env, '/api/admin/feedbacks', { cookie: 'dsk_admin=' + (exp - 1000) + '.' + cookie.split('.')[1] })).status, 403);
});

test('/admin：旧书签 ?key= 换 Cookie 并跳转去掉密码；跨站带来的不校验；页面不再拼 ?key=', async () => {
  const env = makeEnv();
  const ok = await call(env, '/admin?key=' + encodeURIComponent(KEY), { headers: { 'sec-fetch-site': 'none' } });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get('location'), '/admin');
  assert.match(ok.headers.get('set-cookie'), /^dsk_admin=/);
  const cross = await call(env, '/admin?key=' + encodeURIComponent(KEY), { headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(cross.headers.get('location'), '/admin?err=cross');
  assert.equal(cross.headers.get('set-cookie'), null);
  const wrong = await call(env, '/admin?key=nope');
  assert.equal(wrong.headers.get('location'), '/admin?err=wrong');
  const page = await call(env, '/admin');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const html = await page.text();
  assert.ok(!/encodeURIComponent\(K\)/.test(html));
  assert.ok(!/key=" *\+/.test(html));
  assert.ok(html.includes('/admin-console.js?'));
  const script = fs.readFileSync(path.join(here, '..', 'admin-console.js'), 'utf8');
  assert.ok(script.includes('/api/admin/login'));
  assert.ok(!script.includes('encodeURIComponent(K)'));
});

test('退出登录清除 Cookie', async () => {
  const env = makeEnv();
  const r = await call(env, '/api/admin/logout', { method: 'POST', headers: { origin: SELF } });
  assert.match(r.headers.get('set-cookie'), /dsk_admin=; .*Max-Age=0/);
});

/* ---------- 附件 ---------- */
test('附件：白名单类型内联，SVG 强制下载；nosniff + sandbox + 私有缓存；只允许 fb/', async () => {
  const env = makeEnv();
  const cookie = await login(env);
  const png = await call(env, '/api/admin/feedback-file?k=' + encodeURIComponent('fb/2_b.png'), { cookie });
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal(png.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(png.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(png.headers.get('cache-control'), 'private, max-age=3600');
  const svg = await call(env, '/api/admin/feedback-file?k=' + encodeURIComponent('fb/1_a.svg'), { cookie });
  assert.equal(svg.headers.get('content-type'), 'application/octet-stream');
  assert.match(svg.headers.get('content-disposition'), /^attachment/);
  assert.equal((await call(env, '/api/admin/feedback-file?k=' + encodeURIComponent('other/secret.txt'), { cookie })).status, 400);
  assert.equal((await call(env, '/api/admin/feedback-file?k=' + encodeURIComponent('fb/../other/secret.txt'), { cookie })).status, 400);
  assert.equal((await call(env, '/api/admin/feedback-file?key=' + KEY + '&k=fb/2_b.png')).status, 403);
  // 旧接口 /api/fb-file/
  assert.equal((await call(env, '/api/fb-file/fb/1_a.svg?key=' + KEY)).status, 403);
  const old = await call(env, '/api/fb-file/fb/1_a.svg', { cookie });
  assert.equal(old.headers.get('content-type'), 'application/octet-stream');
  assert.equal(old.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(old.headers.get('cache-control'), 'private, max-age=3600');
  // 旧列表 / 删除接口
  assert.equal((await call(env, '/api/feedback?key=' + KEY)).status, 403);
  assert.equal((await call(env, '/api/feedback', { cookie })).status, 200);
  assert.equal((await call(env, '/api/feedback?id=fb_1731000000000abc', { method: 'DELETE', cookie, headers: { origin: 'https://evil.example' } })).status, 403);
});

/* ---------- 提交 ---------- */
const ZJ = 'https://zhijiamoniqi.pages.dev';
test('智驾跨站提交可用（zhijiamoniqi.pages.dev 及预览子域），回显 Origin 不用 *，并记录来源', async () => {
  const env = makeEnv();
  const pre = await call(env, '/api/feedback', { method: 'OPTIONS', headers: { origin: ZJ, 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ZJ);
  const r = await call(env, '/api/feedback', { method: 'POST', body: { site: '[智驾站]', text: '【其他】测试' }, headers: { origin: ZJ } });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(r.headers.get('access-control-allow-origin'), ZJ);
  const rec = [...env.FEEDBACK_KV.m.entries()].filter(([k]) => k.startsWith('fb_')).map(([, v]) => JSON.parse(v)).find((x) => x.site === '[智驾站]');
  assert.equal(rec.origin, ZJ);
  assert.equal(rec.text, '【其他】测试');
  const pv = await call(env, '/api/feedback', { method: 'POST', body: { site: '[智驾站]', text: 'preview' }, headers: { origin: 'https://abc123.zhijiamoniqi.pages.dev' }, ip: '198.51.100.7' });
  assert.equal(pv.status, 200);
  assert.equal(pv.headers.get('access-control-allow-origin'), 'https://abc123.zhijiamoniqi.pages.dev');
  // http 或仿冒域名不算
  for (const o of ['http://zhijiamoniqi.pages.dev', 'https://zhijiamoniqi.pages.dev.evil.example', 'https://evilzhijiamoniqi.pages.dev']) {
    const x = await call(env, '/api/feedback', { method: 'OPTIONS', headers: { origin: o } });
    assert.equal(x.status, 403, o);
    assert.equal(x.headers.get('access-control-allow-origin'), null, o);
  }
});

test('默认强制白名单：未知来源预检 / 提交都被拒；刹车站跨站关闭；DeepSeek 站只收本站', async () => {
  const env = makeEnv();
  const pre = await call(env, '/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(pre.status, 403);
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  const r = await call(env, '/api/feedback', { method: 'POST', body: { site: '[智驾站]', text: 'x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  // 刹车模拟器已下线：即使来自白名单来源，刹车站标签的跨站提交也拒绝
  const br = await call(env, '/api/feedback', { method: 'POST', body: { site: '[刹车站]', text: 'brake' }, headers: { origin: ZJ } });
  assert.equal(br.status, 403);
  // DeepSeek 站标签只能来自本站
  const ds = await call(env, '/api/feedback', { method: 'POST', body: { text: 'x' }, headers: { origin: ZJ } });
  assert.equal(ds.status, 403);
  assert.ok(![...env.FEEDBACK_KV.m.keys()].some((k) => k.startsWith('fb_') && k !== 'fb_1731000000000abc'));
  // 本站 + 本站预览子域
  const same = await call(env, '/api/feedback', { method: 'POST', body: { text: '本站' }, headers: { origin: SELF }, ip: '198.51.100.8' });
  assert.equal(same.status, 200);
  const prev = await call(env, '/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://abc123.deepseekchatkele.pages.dev' } });
  assert.equal(prev.headers.get('access-control-allow-origin'), 'https://abc123.deepseekchatkele.pages.dev');
});

test('FEEDBACK_ALLOWED_ORIGINS 可追加来源；FEEDBACK_CORS_ENFORCE=0 是应急放行开关', async () => {
  const env = makeEnv({ FEEDBACK_ALLOWED_ORIGINS: 'https://zhijia-mirror.example' });
  const ok = await call(env, '/api/feedback', { method: 'POST', body: { site: '[智驾站]', text: 'x' }, headers: { origin: 'https://zhijia-mirror.example' } });
  assert.equal(ok.status, 200);
  const off = makeEnv({ FEEDBACK_CORS_ENFORCE: '0' });
  const pre = await call(off, '/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://other.example' } });
  assert.equal(pre.status, 204);
});

/* ---------- 小游戏后台 ---------- */
test('智驾后台：从 zhijiamoniqi.pages.dev 跨站带 ?key= 仍可用，回显 Origin', async () => {
  const env = makeEnv();
  const pre = await call(env, '/api/admin/zhijia/board', { method: 'OPTIONS', headers: { origin: ZJ, 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ZJ);
  const r = await call(env, '/api/admin/zhijia/board?key=' + KEY, { headers: { origin: ZJ } });
  const j = await r.json().catch(() => ({}));
  assert.notEqual(r.status, 403);
  assert.notEqual(j.error, '无权');
  assert.equal(r.headers.get('access-control-allow-origin'), ZJ);
  const bad = await call(env, '/api/admin/zhijia/board?key=wrong', { headers: { origin: ZJ } });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error, '无权');
  assert.equal(bad.headers.get('access-control-allow-origin'), ZJ, '错误信息要能被智驾后台读到');
});

test('小游戏后台 CORS：未知来源被拒；刹车 / tp0k 后台只允许同源', async () => {
  const env = makeEnv();
  for (const p of ['/api/admin/zhijia/board', '/api/admin/brake/runs', '/api/admin/tp0k/board']) {
    const pre = await call(env, p, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.equal(pre.status, 403, p);
    assert.equal(pre.headers.get('access-control-allow-origin'), null, p);
    const r = await call(env, p + '?key=' + KEY, { headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 403, p);
    assert.equal(r.headers.get('access-control-allow-origin'), null, p);
  }
  for (const p of ['/api/admin/brake/runs', '/api/admin/tp0k/board', '/api/admin/brake/reset']) {
    const r = await call(env, p + '?key=' + KEY, { method: p.endsWith('reset') ? 'POST' : 'GET', headers: { origin: ZJ } });
    assert.equal(r.status, 403, p);
    assert.equal(r.headers.get('access-control-allow-origin'), null, p);
  }
  // 跨站被拒的请求不计入输错次数（不比对密码）
  assert.ok(![...env.FEEDBACK_KV.m.keys()].some((k) => k.startsWith('admfail_')));
  // 同源（DeepSeek 后台本站）不受影响
  const same = await call(env, '/api/admin/brake/runs?key=' + KEY, { headers: { origin: SELF } });
  assert.notEqual((await same.json().catch(() => ({}))).error, '来源不被允许');
});

test('小游戏后台 ?key= 输错计入同一个锁定计数：先查锁定再比对，锁定后正确密码也 429', async () => {
  const env = makeEnv();
  for (let i = 0; i < 6; i++) assert.equal((await call(env, '/api/admin/zhijia/records?key=bad' + i, { headers: { origin: ZJ }, ip: '2001:db8:7:8::' + (i + 1) })).status, 403);
  // 和后台登录共用计数
  for (let i = 0; i < 4; i++) assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: 'bad' }, headers: { origin: SELF }, ip: '2001:db8:7:8::a' + i })).status, 403);
  assert.equal(env.FEEDBACK_KV.m.get('admfail_deepseekchatkele_2001:db8:7:8::/64'), '10');
  const locked = await call(env, '/api/admin/zhijia/board?key=' + KEY, { headers: { origin: ZJ }, ip: '2001:db8:7:8::ff' });
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('access-control-allow-origin'), ZJ);
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: KEY }, headers: { origin: SELF }, ip: '2001:db8:7:8::fe' })).status, 429);
  assert.equal((await call(env, '/admin?key=' + encodeURIComponent(KEY), { ip: '2001:db8:7:8::fd' })).headers.get('location'), '/admin?err=locked');
  // 锁定期间不再比对、不再增加计数
  assert.equal(env.FEEDBACK_KV.m.get('admfail_deepseekchatkele_2001:db8:7:8::/64'), '10');
  // 其他 IP 不受影响
  const other = await call(env, '/api/admin/zhijia/board?key=' + KEY, { headers: { origin: ZJ }, ip: '198.51.100.50' });
  assert.notEqual(other.status, 429);
  assert.notEqual(other.status, 403);
});

test('GAME_ADMIN_KEY：设置后小游戏后台改用它，主密码不再能用于小游戏后台；没设置时沿用主密码', async () => {
  const env = makeEnv({ GAME_ADMIN_KEY: 'game-key-not-real' });
  const g = await call(env, '/api/admin/zhijia/board?key=game-key-not-real', { headers: { origin: ZJ } });
  assert.notEqual(g.status, 403);
  const m = await call(env, '/api/admin/zhijia/board?key=' + KEY, { headers: { origin: ZJ } });
  assert.equal(m.status, 403);
  // 小游戏密钥不能登录 DeepSeek 后台
  assert.equal((await call(env, '/api/admin/login', { method: 'POST', body: { key: 'game-key-not-real' }, headers: { origin: SELF } })).status, 403);
  // DeepSeek 后台登录 Cookie 在同源下也能用小游戏后台
  const cookie = await login(env);
  const c = await call(env, '/api/admin/zhijia/board', { cookie, headers: { origin: SELF } });
  assert.notEqual(c.status, 403);
});

test('提交：问题类型 / 链接单独存；来源页面只收 http/https', async () => {
  const env = makeEnv();
  await call(env, '/api/feedback', { method: 'POST', body: { text: 't', kind: '建议', link: 'https://x.example/1', page: 'javascript:alert(1)' }, headers: { origin: SELF } });
  await call(env, '/api/feedback', { method: 'POST', body: { text: 't2', kind: '<b>乱填</b>', page: 'https://deepseekchatkele.pages.dev/' }, headers: { origin: SELF }, ip: '198.51.100.20' });
  const recs = [...env.FEEDBACK_KV.m.entries()].filter(([k]) => k.startsWith('fb_') && k !== 'fb_1731000000000abc').map(([, v]) => JSON.parse(v));
  const a = recs.find((x) => x.text === 't'), b = recs.find((x) => x.text === 't2');
  assert.equal(a.kind, '建议'); assert.equal(a.link, 'https://x.example/1'); assert.equal(a.page, undefined);
  assert.equal(b.kind, undefined); assert.equal(b.page, 'https://deepseekchatkele.pages.dev/');
});

function fd(files, extra = {}) {
  const f = new FormData();
  f.append('text', '带附件'); for (const [k, v] of Object.entries(extra)) f.append(k, v);
  for (const [name, type, size] of files) f.append('files', new File([new Uint8Array(size)], name, { type }));
  return f;
}
test('附件上传前校验：类型白名单、单个 20MB、最多 3 个；不合格时一个都不上传', async () => {
  const env = makeEnv();
  let r = await call(env, '/api/feedback', { method: 'POST', body: fd([['a.png', 'image/png', 10], ['x.svg', 'image/svg+xml', 10]]), headers: { origin: SELF } });
  assert.equal(r.status, 400);
  r = await call(env, '/api/feedback', { method: 'POST', body: fd([['x.html', 'text/html', 10]]), headers: { origin: SELF } });
  assert.equal(r.status, 400);
  r = await call(env, '/api/feedback', { method: 'POST', body: fd([['big.mp4', 'video/mp4', 20 * 1024 * 1024 + 1]]), headers: { origin: SELF } });
  assert.equal(r.status, 400);
  r = await call(env, '/api/feedback', { method: 'POST', body: fd([['1.png', 'image/png', 1], ['2.png', 'image/png', 1], ['3.png', 'image/png', 1], ['4.png', 'image/png', 1]]), headers: { origin: SELF } });
  assert.equal(r.status, 400);
  assert.equal(env.FEEDBACK_BUCKET.puts.length, 0);
  // 没有类型的 HEIC 按扩展名识别
  r = await call(env, '/api/feedback', { method: 'POST', body: fd([['IMG_1.HEIC', '', 5], ['v.mp4', 'video/mp4', 5]]), headers: { origin: SELF } });
  assert.equal(r.status, 200);
  const types = [...env.FEEDBACK_BUCKET.m.entries()].filter(([k]) => /^fb\/\d/.test(k) && !k.startsWith('fb/1_') && !k.startsWith('fb/2_')).map(([, v]) => v.type).sort();
  assert.deepEqual(types, ['image/heic', 'video/mp4']);
});

test('上传 / 写入失败时回滚：删掉已上传附件，不留记录，不设冷却', async () => {
  const env = makeEnv();
  env.FEEDBACK_BUCKET.failPutAt = 1;
  let r = await call(env, '/api/feedback', { method: 'POST', body: fd([['1.png', 'image/png', 3], ['2.png', 'image/png', 3]]), headers: { origin: SELF } });
  assert.equal(r.status, 500);
  assert.equal(env.FEEDBACK_BUCKET.deleted.length, 1);
  assert.ok(!env.FEEDBACK_KV.m.has('cool_203.0.113.9'));
  const env2 = makeEnv();
  env2.FEEDBACK_KV.failPut = (k) => k.startsWith('fb_');
  r = await call(env2, '/api/feedback', { method: 'POST', body: fd([['1.png', 'image/png', 3]]), headers: { origin: SELF } });
  assert.equal(r.status, 500);
  assert.equal(env2.FEEDBACK_BUCKET.deleted.length, 1);
  assert.equal([...env2.FEEDBACK_BUCKET.m.keys()].filter((k) => /^fb\/\d{13}_/.test(k)).length, 0);
});

test('冷却：成功提交后 10 分钟内同一 IP 不能再提交', async () => {
  const env = makeEnv();
  assert.equal((await call(env, '/api/feedback', { method: 'POST', body: { text: 'a' }, headers: { origin: SELF } })).status, 200);
  assert.equal((await call(env, '/api/feedback', { method: 'POST', body: { text: 'b' }, headers: { origin: SELF } })).status, 429);
});

test('整个流程不碰账号 / 会话 / 聊天键', async () => {
  const env = makeEnv();
  const cookie = await login(env);
  await call(env, '/api/admin/feedbacks', { cookie });
  await call(env, '/api/feedback', { method: 'POST', body: { site: '[智驾站]', text: 'x' }, headers: { origin: ZJ } });
  const touched = env.FEEDBACK_KV.log.map((x) => x[1]).filter((k) => /^(sess_|conv_)/.test(k));
  assert.deepEqual(touched, []);
});

test('欢迎页只公开两档单价、时段倍率和单次搜索价，跟随后台更新', async () => {
  const env = makeEnv();
  const read = async () => {
    const response = await call(env, '/api/pricing-period?rates=1');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).rates;
  };
  const defaults = { flash_hit: 0.02, flash_miss: 1, flash_out: 4, pro_hit: 0.15,
    pro_miss: 4.5, pro_out: 13.5, peak_mult: 2, search: 0.005 };
  assert.deepEqual(await read(), defaults);
  env.FEEDBACK_KV.m.set('pricing2', JSON.stringify({
    flash_miss: 0, pro_out: 9, peak_mult: 0, search: 2.5,
    holidays: ['2026-12-07'], privateField: 'ignore',
  }));
  assert.deepEqual(await read(), { ...defaults, flash_miss: 0, pro_out: 9, peak_mult: 1, search: 0.0025 });
  assert.equal((await (await call(env, '/api/pricing-period')).json()).rates, undefined);
});

test('桌宠计费时段使用北京时间、后台节假日与精确的切换边界', async (t) => {
  const env = makeEnv();
  env.FEEDBACK_KV.m.set('pricing2', JSON.stringify({ holidays: ['2026-12-07'] }));
  const bj = stamp => Date.parse(stamp + '+08:00');
  let now;
  t.mock.method(Date, 'now', () => now);
  const cases = [
    ['2026-12-03T08:59:59', 'valley', '2026-12-03T09:00:00'],
    ['2026-12-03T09:00:00', 'peak',   '2026-12-03T12:00:00'],
    ['2026-12-03T12:00:00', 'valley', '2026-12-03T14:00:00'],
    ['2026-12-03T14:00:00', 'peak',   '2026-12-03T18:00:00'],
    ['2026-12-03T18:00:00', 'valley', '2026-12-04T09:00:00'],
    ['2026-12-04T18:00:00', 'valley', '2026-12-08T09:00:00'],
    ['2026-12-05T10:00:00', 'valley', '2026-12-08T09:00:00'],
    ['2026-12-07T15:00:00', 'valley', '2026-12-08T09:00:00'],
  ];
  for (const [stamp, period, boundary] of cases) {
    now = bj(stamp);
    const response = await call(env, '/api/pricing-period');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { period, serverTime: bj(stamp), nextChangeAt: bj(boundary) });
  }
});

test('后台入口只从 Pages 读取模板，别名回到同一入口，模板缺失时不会显示聊天首页', async () => {
  const env = makeEnv();
  const calls = [];
  env.ASSETS = { fetch(r) {
    calls.push([new URL(r.url).pathname, new URL(r.url).search, [...r.headers]]);
    return siteAssets.fetch(r);
  } };
  for (const alias of ['/admin.html','/admin/']) {
    const r = await call(env, alias);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/admin');
  }
  const r = await call(env, '/admin?err=wrong', {cookie:'fixture'});
  const html = await r.text();
  assert.deepEqual(calls, [['/admin','',[]]]);
  assert.match(html, /id="admin-console"/);
  assert.doesNotMatch(html, /admin-base\.css/);
  assert.match(html, /admin-closure\.css/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await (await call(env,'/admin',{method:'HEAD'})).text(),'');
  for (const fetch of [() => new Response('chat'), () => new Response(null, {status:404}), () => { throw Error('offline'); }]) {
    const missing = await call(makeEnv({ASSETS:{fetch}}), '/admin');
    assert.equal(missing.status, 503);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
  }
});

const feedbackId = 'fb_1731000000000abc';
async function feedbackAdmin(env) {
  const cookie = await login(env);
  return (ids, path = '/api/admin/feedbacks') => call(env, path, {
    cookie, headers:{origin:SELF}, method:ids ? 'DELETE' : 'GET',
    body:ids ? {ids} : undefined
  });
}

test('反馈列表区分读取失败、部分可用和空列表', async () => {
  const env = makeEnv(), request = await feedbackAdmin(env), kv = env.FEEDBACK_KV;
  const list = kv.list, get = kv.get;
  kv.list = async () => { throw Error('offline'); };
  for (const path of ['/api/admin/feedbacks','/api/feedback']) {
    const failed = await request(null,path);
    assert.equal(failed.status,503);
    assert.equal((await failed.json()).ok,false);
  }
  kv.list = list;
  kv.get = async k => { if (Array.isArray(k) || k === feedbackId) throw Error('read failed'); return get(k); };
  assert.equal((await request()).status,503);
  kv.m.set('fb_second',JSON.stringify({id:'fb_second',text:'readable'}));
  const partial = await (await request()).json();
  assert.equal(partial.incomplete,true);
  assert.deepEqual(partial.feedbacks.map(f=>f.id),['fb_second']);
  kv.get = get;
  kv.m.delete(feedbackId); kv.m.delete('fb_second');
  const empty = await (await request()).json();
  assert.deepEqual(empty,{ok:true,feedbacks:[],incomplete:false});
});

test('混合批次在 R2 失败后保留清单并重试，重复 id 只处理一次', async () => {
  const env = makeEnv(), request = await feedbackAdmin(env), kv = env.FEEDBACK_KV, bucket = env.FEEDBACK_BUCKET;
  const item = JSON.parse(kv.m.get(feedbackId));
  item.files.push({ key:'fb/2_b.png' });
  kv.m.set(feedbackId,JSON.stringify(item));
  kv.m.set('fb_good',JSON.stringify({id:'fb_good',files:[]}));
  kv.m.set('fb_broken','{bad');
  const remove = bucket.delete.bind(bucket);
  bucket.delete = async key => { if(key==='fb/2_b.png') throw Error('R2 down'); return remove(key); };
  const result = await request([feedbackId,'fb_good','fb_broken','fb_gone',feedbackId]);
  assert.equal(result.status,503);
  const data=await result.json();
  assert.deepEqual([data.ok,data.deleted,data.pending,data.failed,data.missing],[false,1,1,1,1]);
  assert.deepEqual(data.results.map(x=>x.status), ['pending','deleted','failed','missing']);
  assert.ok(kv.m.has(feedbackId) && kv.m.has('fb_broken') && !kv.m.has('fb_good'));
  assert.ok(bucket.m.has('fb/2_b.png'));
  bucket.delete=remove;
  const retry = await (await request([feedbackId])).json();
  assert.equal(retry.deleted,1);
  assert.ok(!kv.m.has(feedbackId) && !bucket.m.has('fb/1_a.svg') && !bucket.m.has('fb/2_b.png'));
  const again = await (await request([feedbackId])).json();
  assert.deepEqual([again.ok,again.deleted,again.missing],[true,0,1]);
});

test('反馈删除遇到 KV 故障、无附件存储或错误清单时不得误报成功', async () => {
  const env=makeEnv(), request=await feedbackAdmin(env), kv=env.FEEDBACK_KV;
  const bucket=env.FEEDBACK_BUCKET, remove=kv.delete, get=kv.get;
  kv.get = async k => { if(k===feedbackId) throw Error('read failed');return get(k); };
  assert.equal((await request([feedbackId])).status,503);
  kv.get=get;
  env.FEEDBACK_BUCKET=null;
  const pending=await (await request([feedbackId])).json();
  assert.equal(pending.pending,1);
  env.FEEDBACK_BUCKET=bucket;
  kv.m.set('fb_invalid',JSON.stringify({id:'fb_invalid',files:[{key:'fb/1_a.svg'},{key:'other/secret.txt'}]}));
  assert.equal((await request(['fb_invalid'])).status,503);
  assert.deepEqual(bucket.deleted,[]);
  kv.delete = async () => { throw Error('delete failed'); };
  const failed=await (await request([feedbackId])).json();
  assert.deepEqual([failed.ok,failed.failed,failed.deleted],[false,1,0]);
  assert.ok(kv.m.has(feedbackId));
  kv.delete=remove;
  assert.equal((await request([feedbackId])).status,200);
  assert.ok(!kv.m.has(feedbackId) && bucket.m.has('other/secret.txt'));
  assert.equal((await request(Array(101).fill('fb_invalid'))).status,400);
});

test('旧版反馈删除入口也保留未能清理的附件清单',async()=>{
  const env=makeEnv(), request=await feedbackAdmin(env);
  const path='/api/feedback?id='+feedbackId;
  const bucket=env.FEEDBACK_BUCKET;
  env.FEEDBACK_BUCKET=null;
  assert.equal((await request([feedbackId],path)).status,503);
  assert.ok(env.FEEDBACK_KV.m.has(feedbackId));
  env.FEEDBACK_BUCKET=bucket;
  assert.equal((await request([feedbackId],path)).status,200);
  assert.ok(!env.FEEDBACK_KV.m.has(feedbackId));
});

test('旧反馈以 KV 键补齐缺失编号，冲突记录和异常路径不得删除', async () => {
  const env = makeEnv(), request = await feedbackAdmin(env), kv = env.FEEDBACK_KV;
  const key = 'fb/1731000000000_abc123_example..png';
  kv.m.set('fb_old', JSON.stringify({ text:'旧格式', files:[{key}] }));
  kv.m.set('fb_conflict', JSON.stringify({ id:feedbackId, files:[] }));
  const list = await (await request()).json();
  assert.equal(list.incomplete, true);
  assert.ok(list.feedbacks.some(row=>row.id==='fb_old'));
  assert.ok(!list.feedbacks.some(row=>row.id==='fb_conflict'));
  kv.m.set('fb_path', JSON.stringify({files:[{key:'fb/1731000000000_abc123_../secret'}]}));
  const data = await (await request(['fb_old','fb_conflict','fb_path'])).json();
  assert.deepEqual(data.results.map(row=>row.status),['deleted','failed','failed']);
  assert.deepEqual(env.FEEDBACK_BUCKET.deleted,[key]);
  assert.ok(kv.m.has('fb_conflict') && kv.m.has('fb_path') && kv.m.has(feedbackId));
});

test('上传带连续句点的文件名时保持展示名称，附件键可读取并清理', async () => {
  const env = makeEnv(), request = await feedbackAdmin(env);
  const name = 'test...png';
  const res = await call(env, '/api/feedback', {
    method:'POST', body:fd([[name,'image/png',16]]), headers:{origin:SELF}
  });
  assert.equal(res.status,200);
  const data = await (await request()).json();
  const row = data.feedbacks.find(item=>item.files[0]?.name===name);
  const key = row.files[0].key;
  assert.ok(!key.includes('..'));
  assert.equal((await request(null,'/api/admin/feedback-file?k='+encodeURIComponent(key))).status,200);
  assert.equal((await request([row.id])).status,200);
  assert.ok(!env.FEEDBACK_BUCKET.m.has(key));
});

test('共用的清理处理器保持权限和前缀隔离，失败时不报告成功', async () => {
  for (const [action, prefix] of [['reset','tp0k_best_'],['clear-records','tp0k_rec_']]) {
    const env = makeEnv(), kv = env.FEEDBACK_KV;
    for (const k of ['tp0k_best_a','tp0k_rec_a','other']) kv.m.set(k, '1');
    const path = '/api/admin/tp0k/' + action;
    const submit = () => call(env, path, {method:'POST',headers:{'X-Admin-Key':KEY},body:{prefix:'other'}});
    assert.equal((await call(env,path,{method:'POST'})).status,403);
    const remove = kv.delete;
    kv.delete = async () => { throw Error('busy'); };
    assert.equal((await submit()).status,503);
    kv.delete = remove;
    assert.equal((await submit()).status,200);
    assert.equal(kv.m.has(prefix + 'a'),false);
    assert.ok(kv.m.has(prefix === 'tp0k_best_' ? 'tp0k_rec_a' : 'tp0k_best_a'));
    assert.ok(kv.m.has('other'));
  }
});

test('游戏管理的清理操作仅影响目标记录，删除失败可重试', async () => {
  const keys = ['tp0k_best_a','tp0k_best_b','tp0k_rec_a','brake_best_a','brake_best_b',
    'brake_run_1_x_s_a','brake_run_2_x_s_b','brake_board_v1','brake_runs_v1','brake_stats_v1','other'];
  for (const [action, body, expected] of [
    ['tp0k/delete-entry', {device:'a'}, ['tp0k_best_a']],
    ['tp0k/delete-record', {key:'tp0k_rec_a'}, ['tp0k_rec_a']],
    ['brake/delete-entry', {device:'a'}, ['brake_best_a','brake_run_1_x_s_a']],
    ['brake/reset', {}, keys.filter(k => k.startsWith('brake_'))],
  ]) {
    const env = makeEnv(), kv = env.FEEDBACK_KV;
    for (const k of keys) kv.m.set(k, '1');
    const path = '/api/admin/' + action;
    const submit = payload => call(env, path, {method:'POST', headers:{'X-Admin-Key':KEY}, body:payload});
    assert.equal((await call(env,path,{method:'POST',body})).status,403,action);
    if (!action.endsWith('/reset')) {
      assert.equal((await submit({key:'other',device:''})).status,400,action);
      assert.equal((await submit('invalid json')).status,400,action);
    }
    assert.ok(keys.every(k => kv.m.has(k)));
    const remove = kv.delete;
    kv.delete = async function(key) {
      if (key === expected[0]) throw Error('busy');
      return remove.call(this, key);
    };
    const failed = await submit(body);
    assert.equal(failed.status,503,action);
    assert.equal((await failed.json()).ok,false);
    kv.delete = remove;
    assert.equal((await submit(body)).status,200,action);
    for (const key of keys) assert.equal(kv.m.has(key),!expected.includes(key),action + ' ' + key);
  }
});

test('榜单分页跳过损坏项，分别按成绩降序和时间升序排列', async () => {
  const env = makeEnv(), kv = env.FEEDBACK_KV;
  kv.list = async ({prefix, cursor}) => ({
    keys:(cursor ? ['b'] : ['a','broken']).map(id=>({name:prefix+id})),
    list_complete:!!cursor, cursor:cursor ? undefined : 'next'
  });
  for (const prefix of ['brake_best_', 'tp0k_best_']) {
    kv.m.set(prefix+'a', JSON.stringify({n:'A',d:'a',ms:900,s:32}));
    kv.m.set(prefix+'b', JSON.stringify({n:'B',d:'b',ms:600,s:12}));
    kv.m.set(prefix+'broken', '{');
  }
  const scores = await (await call(env, '/api/leaderboard')).json();
  const times = await (await call(env, '/api/brake/board')).json();
  assert.deepEqual(scores.entries.map(e=>e.score), [32,12]);
  assert.deepEqual(times.board.map(e=>e.ms), [600,900]);
  const path = '/api/admin/tp0k/reset';
  const reset = () => call(env,path,{method:'POST',headers:{'X-Admin-Key':KEY}});
  const healthy = kv.list;
  for (const page of [{keys:[{name:'brake_best_a'}],list_complete:true},{keys:[],list_complete:false}]) {
    kv.list = async () => page;
    assert.equal((await reset()).status,503);
    assert.ok(kv.m.has('brake_best_a'));
  }
  kv.list = healthy;
  assert.equal((await reset()).status,200);
  assert.ok(!kv.m.has('tp0k_best_a') && !kv.m.has('tp0k_best_b'));
  assert.ok(kv.m.has('brake_best_a'));
});
