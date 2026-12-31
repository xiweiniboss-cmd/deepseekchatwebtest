// DeepSeek 网页聊天 - Worker 代理 + 反馈系统
function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/* ================= 安全辅助（管理员登录 / 附件 / 反馈来源） ================= */
// IPv6 按 /64 归一（同一台设备换后缀不能绕过限制）
function ipLimitKey(ip) {
  ip = String(ip || '').trim().toLowerCase();
  if (!ip.includes(':')) return ip;
  let s = ip.split('%')[0];
  const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4 && /^::(ffff:)?[\d.]+$/.test(s)) return v4[1];
  if (v4) s = s.slice(0, -v4[1].length) + '0:0';
  const halves = s.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  let parts = head;
  if (halves.length > 1) {
    const tail = halves[1] ? halves[1].split(':') : [];
    parts = head.concat(Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), tail);
  }
  parts = parts.slice(0, 4).map((x) => (parseInt(x || '0', 16) || 0).toString(16));
  while (parts.length < 4) parts.push('0');
  return parts.join(':') + '::/64';
}
// 管理员登录：POST /api/admin/login 校验 FEEDBACK_ADMIN_KEY 后下发 HttpOnly Cookie（HMAC 签名，12 小时有效）。
// DeepSeek 后台接口不再接受地址栏 ?key=，只认 Cookie；小游戏后台（tp0k/zhijia/brake）在别的域名上跨站调用，仍保留 ?key=（见 adminAuth）。
const ADMIN_COOKIE = 'dsk_admin';
const ADMIN_SESSION_SECS = 12 * 3600;
const ADMIN_FAIL_MAX = 10; // 同一 IP（IPv6 /64）15 分钟内最多输错 10 次
function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
async function adminSig(secret, exp) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('dsk-admin|' + exp)));
  let s = '';
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function adminCookieValue(request) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === ADMIN_COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}
async function isAdminCookie(request, env) {
  const secret = String((env && env.FEEDBACK_ADMIN_KEY) || '').trim();
  if (!secret) return false;
  const m = adminCookieValue(request).match(/^(\d{9,11})\.([A-Za-z0-9_-]{20,})$/);
  if (!m || Number(m[1]) < Math.floor(Date.now() / 1000)) return false;
  return safeEqual(m[2], await adminSig(secret, m[1]));
}
async function adminSetCookie(env) {
  const exp = Math.floor(Date.now() / 1000) + ADMIN_SESSION_SECS;
  return ADMIN_COOKIE + '=' + exp + '.' + (await adminSig(String(env.FEEDBACK_ADMIN_KEY).trim(), exp)) +
    '; Path=/; Max-Age=' + ADMIN_SESSION_SECS + '; HttpOnly; Secure; SameSite=Strict';
}
function adminClearCookie() {
  return ADMIN_COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';
}
// 校验密码（带失败次数限制）：后台登录、/admin?key= 兑换、小游戏后台 ?key= 共用一个计数；
// 计数键不带域名（每个预览部署域名都不一样，按域名分开会被绕过），但带站名，和共用 KV 的其他站分开。
// 先查是否已锁定，再比对密码。
const ADMIN_FAIL_PREFIX = 'admfail_deepseekchatkele_';
async function adminCheckPassword(request, env, key, secretOverride) {
  const secret = String(secretOverride || (env && env.FEEDBACK_ADMIN_KEY) || '').trim();
  if (!secret) return { ok: false, status: 500, error: '未配置管理密码 FEEDBACK_ADMIN_KEY' };
  const kv = env.FEEDBACK_KV;
  const ipk = ipLimitKey(request.headers.get('cf-connecting-ip') || '');
  const fk = ADMIN_FAIL_PREFIX + ipk;
  let fails = 0;
  if (kv && ipk) {
    try { fails = Number((await kv.get(fk)) || 0); } catch (e) {}
    if (fails >= ADMIN_FAIL_MAX) return { ok: false, status: 429, error: '密码错误次数过多，请 15 分钟后再试' };
  }
  if (!safeEqual(String(key || '').trim(), secret)) {
    if (kv && ipk) { try { await kv.put(fk, String(fails + 1), { expirationTtl: 900 }); } catch (e) {} }
    return { ok: false, status: 403, error: '密码错误' };
  }
  return { ok: true };
}
// 同源判断：有 Sec-Fetch-Site 就必须是 same-origin；有 Origin 就必须等于本站
function adminSameOrigin(request) {
  const sfs = request.headers.get('Sec-Fetch-Site');
  if (sfs && sfs !== 'same-origin') return false;
  const o = request.headers.get('Origin');
  if (o && o !== new URL(request.url).origin) return false;
  return true;
}
function adminJson(data, status, cookie) {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  if (cookie) h.append('Set-Cookie', cookie);
  return new Response(JSON.stringify(data), { status: status || 200, headers: h });
}
async function handleAdminLogin(request, env) {
  if (request.method !== 'POST') return adminJson({ ok: false, error: '方法不支持' }, 405);
  // 只收 JSON（跨站表单发不了 application/json），并拒绝跨站来源：防止别的网页替管理员乱输密码把 IP 锁住
  const ct = request.headers.get('content-type') || '';
  if (!ct.toLowerCase().includes('application/json')) return adminJson({ ok: false, error: '请求格式错误' }, 415);
  if (!adminSameOrigin(request)) return adminJson({ ok: false, error: '禁止跨站登录' }, 403);
  let key = '';
  try { key = String(((await request.json()) || {}).key || ''); } catch (e) {}
  const r = await adminCheckPassword(request, env, key);
  if (!r.ok) return adminJson({ ok: false, error: r.error }, r.status);
  return adminJson({ ok: true }, 200, await adminSetCookie(env));
}
function handleAdminLogout(request) {
  if (request.method !== 'POST') return adminJson({ ok: false, error: '方法不支持' }, 405);
  if (!adminSameOrigin(request)) return adminJson({ ok: false, error: '禁止跨站请求' }, 403);
  return adminJson({ ok: true }, 200, adminClearCookie());
}
// /admin：旧书签 ?key=密码 仍可用一次：校验通过换成 Cookie，并 302 跳转去掉地址栏里的密码；跨站带过来的不校验（不计失败次数）
async function serveAdminPage(request, env) {
  const url = new URL(request.url);
  const legacy = url.searchParams.get('key');
  if (legacy !== null) {
    let err = '', cookie = '';
    if ((request.headers.get('Sec-Fetch-Site') || '') === 'cross-site') err = 'cross';
    else {
      const r = await adminCheckPassword(request, env, legacy);
      if (r.ok) cookie = await adminSetCookie(env);
      else err = r.status === 429 ? 'locked' : r.status === 500 ? 'nokey' : 'wrong';
    }
    const h = new Headers({ Location: '/admin' + (err ? '?err=' + err : ''), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (cookie) h.append('Set-Cookie', cookie);
    return new Response(null, { status: 302, headers: h });
  }
  // Pages 的 /admin 静态路径对应 admin.html。只向静态资源绑定请求模板。
  if (url.pathname !== '/admin') {
    return new Response(null, { status: 302, headers: { Location: '/admin', 'Cache-Control': 'no-store' } });
  }
  let page;
  try {
    const asset = await env.ASSETS.fetch(new Request(new URL('/admin', url)));
    if (asset.ok) page = await asset.text();
  } catch {}
  // 缺少静态文件时 Pages 可能回退到聊天首页。
  if (!page?.includes('id="admin-console"')) {
    return new Response('后台页面暂时无法加载，请重试', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8' });
  h.set('Cache-Control', 'no-store');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  h.set('X-Content-Type-Options', 'nosniff');
  return new Response(request.method === 'HEAD' ? null : page, { headers: h });
}
// 附件：只允许 fb/ 前缀；白名单类型内联，其他（SVG、HTML 等）一律按下载处理；禁止嗅探 + 沙箱 + 私有缓存
const SAFE_ATTACH_TYPE = /^(image\/(png|jpe?g|pjpeg|gif|webp|heic|heif|avif|bmp)|video\/[a-z0-9.+-]+)$/i;
function feedbackFileKeyOk(key) {
  return typeof key === 'string' && /^fb\/[^\\]{1,300}$/.test(key) && !key.includes('..');
}
function feedbackFileResponse(obj, key) {
  const h = new Headers();
  const type = (obj.httpMetadata && obj.httpMetadata.contentType) || '';
  if (SAFE_ATTACH_TYPE.test(type)) {
    h.set('Content-Type', type);
    h.set('Content-Disposition', 'inline');
  } else {
    h.set('Content-Type', 'application/octet-stream');
    h.set('Content-Disposition', 'attachment; filename="' + String(key).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) + '"');
  }
  if (obj.size) h.set('Content-Length', String(obj.size));
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Content-Security-Policy', "default-src 'none'; sandbox");
  h.set('Referrer-Policy', 'no-referrer');
  h.set('Cache-Control', 'private, max-age=3600');
  return new Response(obj.body, { headers: h });
}
// 跨站来源白名单（反馈提交 + 小游戏后台共用）：
//   - 本站及本站 pages.dev 预览子域；
//   - 智驾模拟器 https://zhijiamoniqi.pages.dev 及其预览子域（游戏页和后台页都在这里，已核实）；
//   - 环境变量 FEEDBACK_ALLOWED_ORIGINS（逗号分隔）可以追加。
// 刹车模拟器已下线：刹车站标签的跨站反馈、刹车 / tp0k 后台的跨站调用一律拒绝。
// 默认强制白名单；只有 FEEDBACK_CORS_ENFORCE='0' 时才对未知来源放行（应急开关）。
const FEEDBACK_SITE_ORIGINS = ['https://deepseekchatkele.pages.dev'];
const GAME_SITE_ORIGINS = ['https://zhijiamoniqi.pages.dev'];
function originInList(origin, list) {
  let o;
  try { o = new URL(origin); } catch (e) { return false; }
  if (list.includes(origin)) return true;
  return o.protocol === 'https:' && list.some((x) => o.hostname.endsWith('.' + new URL(x).hostname));
}
function feedbackOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const self = new URL(request.url).origin;
  if (!origin) return { origin: '', same: true, known: true, allowed: true };
  if (origin === self) return { origin, same: true, known: true, allowed: true };
  const extra = String((env && env.FEEDBACK_ALLOWED_ORIGINS) || '').split(',').map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean);
  const known = extra.includes(origin) || originInList(origin, FEEDBACK_SITE_ORIGINS) || originInList(origin, GAME_SITE_ORIGINS);
  const enforce = String((env && env.FEEDBACK_CORS_ENFORCE) || '') !== '0';
  return { origin, same: false, known, allowed: known || !enforce };
}
function feedbackCors(resp, info) {
  const h = new Headers(resp.headers);
  h.delete('Access-Control-Allow-Origin');
  if (info.origin && info.allowed) h.set('Access-Control-Allow-Origin', info.origin);
  h.append('Vary', 'Origin');
  return new Response(resp.body, { status: resp.status, headers: h });
}
// 上传前校验：最多 3 个、单个 ≤20MB、合计 ≤40MB，只收图片 / 视频（浏览器没给类型时按扩展名判断）
const FB_MAX_FILES = 3;
const FB_MAX_FILE = 20 * 1024 * 1024;
const FB_MAX_TOTAL = 40 * 1024 * 1024;
const FB_UPLOAD_TYPE = /^(image\/(png|jpe?g|pjpeg|gif|webp|heic|heif|avif|bmp)|video\/(mp4|quicktime|webm|x-m4v|3gpp|mpeg|x-matroska))$/i;
const FB_EXT_TYPE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v', '3gp': 'video/3gpp' };
function feedbackUploadType(f) {
  let t = String(f.type || '').toLowerCase().split(';')[0].trim();
  if (!t || t === 'application/octet-stream') {
    const ext = String(f.name || '').toLowerCase().split('.').pop();
    t = FB_EXT_TYPE[ext] || '';
  }
  return FB_UPLOAD_TYPE.test(t) ? t : '';
}
const FB_KINDS = ['解析失败', '下载失败', '还有水印', '视频有问题', '图片有问题', '回复有问题', '账号问题', '建议', '其他'];
/* ================= 安全辅助结束 ================= */

async function verifyTurnstile(token, secret, ip) {
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip || '' }),
    });
    const j = await r.json();
    return !!j.success;
  } catch { return false; }
}

// ---------- 简易登录（用户名1-8字母 + 密码1-10数字，防聊天记录丢失） ----------
async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(function(b){ return b.toString(16).padStart(2,'0'); }).join('');
}
function validUsername(u){ return /^[a-zA-Z]{1,8}$/.test(u); }
function validPassword(p){ return /^[0-9]{1,10}$/.test(p); }
function searchBeijingTime(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}

// DeepSeek 官方联网搜索：与对话共用 DEEPSEEK_API_KEY，失败返回 null
async function deepseekSearch(query, apiKey, env, ctx) {
  const started = Date.now();
  let code = 'invalid';
  try {
    const r = await fetch('https://api.deepseek.com/v1/tools/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({
        query: query,
        ori_question: query,
        count: 8,
        need_content: false,
      }),
    });
    if (!r.ok) { code = healthHttp(r.status); return null; }
    const j = await r.json();
    const results = j.results || [];
    if (Array.isArray(j.results)) code = 'empty';
    if (!results.length) return '（未搜到有效结果）';
    const seen = {};
    const all = results.filter(function(it){
      const u = String(it.url || '');
      if (!u || !it.title) return false;
      const key = u.split('?')[0].toLowerCase();
      if (seen[key]) return false;
      seen[key] = 1;
      return true;
    }).slice(0, 8);
    if (!all.length) return '（未搜到有效结果）';
    code = 'ok';
    return all.map(function(it, i){
      const text = (it.summary || it.snippet || '');
      const published = Date.parse(it.date);
      const when = Number.isFinite(published) ? searchBeijingTime(published) + '（北京时间）' : '未知';
      return '[' + (i+1) + '] ' + it.title + '\n发布时间：' + when + '\n' + String(text).slice(0, 400) + '\n来源：' + it.url;
    }).join('\n\n');
  } catch(e) {
    code = e instanceof SyntaxError ? 'invalid' : healthException(e);
    return null;
  } finally {
    observeHealth(env, ctx, 'search', code, Date.now() - started);
  }
}
function randToken(){
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a).map(function(b){ return b.toString(36); }).join('').replace(/[^a-z0-9]/gi,'').slice(0,32);
}
// 对话索引默认代际是 legacy；计费删除标记默认是 g0。两边都要认，退役时两边一起标。
const LEGACY_GENERATION_ALIASES = ['g0', 'legacy'];
function isLegacyGenerationAlias(generation) {
  return generation === 'g0' || generation === 'legacy' || !generation;
}
function generationAliases(generation) {
  const g = generation || 'legacy';
  if (g === 'g0' || g === 'legacy') return LEGACY_GENERATION_ALIASES.slice();
  return [g];
}
function generationsEquivalent(a, b) {
  if (a === b) return true;
  if (a === '__retired__' || b === '__retired__') return false;
  return isLegacyGenerationAlias(a) && isLegacyGenerationAlias(b);
}
// 认领归属：精确代际，或 g0/legacy 这对旧默认值互相兼容。__retired__ 不算任何活代际。
function claimOwnedSql(column) {
  return `(${column} = ? OR (${column} IN ('g0', 'legacy') AND ? IN ('g0', 'legacy')))`;
}
function convGenerationOf(user) {
  if (user && typeof user.g === 'string' && user.g) return user.g;
  return 'legacy';
}
function sessionGenerationMatches(sessGeneration, accountGeneration) {
  if (!sessGeneration) return true;
  if (sessGeneration === accountGeneration) return true;
  return isLegacyGenerationAlias(sessGeneration) && isLegacyGenerationAlias(accountGeneration);
}
// Only repeat a read after a connection loss or D1 restart. Never resubmit
// the Turnstile token, create a second session, or retry a write here.
async function readAccountState(query) {
  const read = () => query.all ? query.all() : query.run();
  let result;
  try { result = await read(); }
  catch (error) {
    if (!/network connection lost|replica disconnected from primary|D1 DB reset because|D1 DB storage caused object to be reset|transient issue on remote node/i.test(error?.message || ''))
      throw error;
    result = await read();
  }
  if (result?.success === false || !Array.isArray(result?.results)) throw Error('Unconfirmed D1 read');
  return result.results;
}
async function isGenerationRetired(db, username, generation) {
  const aliases = generationAliases(generation);
  const placeholders = aliases.map(function () { return '?'; }).join(',');
  // Require a positive answer in both cases. An empty or malformed D1
  // response must never grant a login or reinstate a retired session.
  const sql = `SELECT EXISTS (SELECT 1 FROM conv_retired_generation
    WHERE user_name = ? AND generation IN (${placeholders})) AS retired`;
  const rows = await readAccountState(db.prepare(sql).bind(username, ...aliases));
  const retired = rows[0]?.retired;
  if (rows.length !== 1 || (retired !== 0 && retired !== 1)) throw Error('Unconfirmed retirement status');
  return retired === 1;
}
// 公共身份验证：KV session/账号 + D1 退役状态。无法核对退役时拒绝访问。
async function resolveAuthIdentity(request, env, requireGeneration = false) {
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(\S+)$/);
  const token = m ? m[1] : new URL(request.url).searchParams.get('token');
  if (!token || !env.FEEDBACK_KV) return { error: json({ ok: false, error: '未登录' }, 401) };
  let sessRaw;
  try { sessRaw = await env.FEEDBACK_KV.get('sess_' + token); } catch (e) {
    return { error: json({ ok: false, error: '登录状态暂时无法确认，请重试' }, 503) };
  }
  const sess = parseSessionRecord(sessRaw);
  if (!sess) return { error: json({ ok: false, error: '未登录' }, 401) };
  if (requireGeneration && !sess.generation) return { error: json({ ok: false, error: '请重新登录' }, 401) };
  const username = sess.username;
  let userRaw;
  try { userRaw = await env.FEEDBACK_KV.get('user_' + username); } catch (e) {
    return { error: json({ ok: false, error: '登录状态暂时无法确认，请重试' }, 503) };
  }
  if (!userRaw) return { error: json({ ok: false, error: '未登录' }, 401) };
  let user = null;
  try { user = JSON.parse(userRaw); } catch (e) { user = null; }
  if (!user || typeof user !== 'object' || Array.isArray(user))
    return { error: json({ok:false,error:'账号状态暂时无法确认'},503) };
  const generation = convGenerationOf(user);
  const epoch = user && typeof user.sg === 'string' ? user.sg : '';
  if (!sessionGenerationMatches(sess.generation, generation)) return { error: json({ ok: false, error: '未登录' }, 401) };
  if (sess.epoch !== epoch) return { error: json({ ok: false, error: '未登录' }, 401) };
  try {
    await ensureConvDb(env.DB);
    if (await isGenerationRetired(env.DB, username, generation)) {
      return { error: json({ ok: false, error: '未登录' }, 401) };
    }
  } catch (e) {
    return { error: json({ ok: false, error: '登录状态暂时无法确认，请重试' }, 503) };
  }
  return { username, generation, epoch };
}
function parseSessionRecord(raw) {
  if (!raw) return null;
  if (raw.charAt(0) === '{') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.u === 'string' && parsed.u) {
        return { username: parsed.u, generation: typeof parsed.g === 'string' ? parsed.g : null, epoch: typeof parsed.sg === 'string' ? parsed.sg : '' };
      }
    } catch (e) { return null; }
    return null;
  }
  return { username: raw, generation: null, epoch: '' };
}
const REGISTER_LIMIT = 100;
const REGISTRATION_HOLD_MS = 10 * 60000;

async function registeredUserKeys(kv) {
  const keys = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: 'user_', cursor });
    if (!page.list_complete && (!page.cursor || page.cursor===cursor)) throw Error('Incomplete registration page');
    for (const key of page.keys) keys.push(key.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return keys;
}

const REGISTRATION_HOLD = `CREATE TABLE IF NOT EXISTS registration_hold (
        user_key TEXT PRIMARY KEY, generation TEXT NOT NULL, expires_at INTEGER NOT NULL
      )`;
const registrationReady = new WeakSet();
async function registrationDb(db) {
  if (!registrationReady.has(db)) {
    await db.batch([
      db.prepare(REGISTRATION_HOLD),
      db.prepare(`CREATE TABLE IF NOT EXISTS registration_retry (
        user_key TEXT PRIMARY KEY REFERENCES registration_hold(user_key) ON DELETE CASCADE,
        generation TEXT NOT NULL, pass_hash TEXT NOT NULL
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS registration_count_cache (
        id INTEGER PRIMARY KEY, total INTEGER NOT NULL, valid_until INTEGER NOT NULL, revision INTEGER NOT NULL
      )`),
      db.prepare('INSERT OR IGNORE INTO registration_count_cache VALUES (1, 0, 0, 0)'),
    ]);
    registrationReady.add(db);
  }
  return db;
}

// 两处统计共用这段 SQL，同一个用户名即使同时见于 KV 和 D1，也只算一个。
const REGISTRATION_COUNT_SQL = `SELECT COUNT(*) FROM (
  SELECT value FROM json_each(?) UNION SELECT user_key FROM registration_hold WHERE expires_at > ?
)`;
const INVALIDATE_REGISTRATION_COUNT = 'UPDATE registration_count_cache SET valid_until = 0, revision = revision + 1 WHERE id = 1';

async function reserveRegistration(env, key, generation, passHash) {
  try {
    const visible = await registeredUserKeys(env.FEEDBACK_KV);
    if (visible.includes(key)) return json({ ok: false, error: '用户名已存在，请直接登录' }, 400);
    const now = Date.now();
    const until = now + REGISTRATION_HOLD_MS;
    const db = await registrationDb(env.DB);
    await ensureConvDb(db);
    const [, renewed, inserted, , existing] = await db.batch([
      db.prepare('DELETE FROM registration_hold WHERE expires_at <= ?').bind(now),
      // 只接手确认写入报错的那一代。并发写入或刚成功但 KV 尚不可见时，不可接管。
      db.prepare(`UPDATE registration_hold SET generation = ?, expires_at = ? WHERE user_key = ?
        AND NOT EXISTS (SELECT 1 FROM retirement_cleanup WHERE user_name=substr(?3,6) AND done=0)
        AND generation = (SELECT generation FROM registration_retry WHERE user_key = ? AND pass_hash = ?)`)
        .bind(generation, until, key, key, passHash),
      db.prepare(`INSERT OR IGNORE INTO registration_hold (user_key, generation, expires_at)
        SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM retirement_cleanup WHERE user_name=substr(?1,6) AND done=0)
          AND (${REGISTRATION_COUNT_SQL}) < ?`)
        .bind(key, generation, until, JSON.stringify(visible), now, REGISTER_LIMIT),
      db.prepare(INVALIDATE_REGISTRATION_COUNT +
        ' AND EXISTS (SELECT 1 FROM registration_hold WHERE user_key = ? AND generation = ?)').bind(key, generation),
      db.prepare(`SELECT 1 FROM registration_hold WHERE user_key = ?1
        UNION ALL SELECT 1 FROM retirement_cleanup WHERE user_name=substr(?1,6) AND done=0`).bind(key),
    ]);
    if (renewed.meta.changes || inserted.meta.changes) return null;
    if (existing.results.length) return json({ ok: false, error: '该用户名有待确认的注册或注销，请稍后重试' }, 503);
    return json({ ok: false, error: `注册人数已满（${REGISTER_LIMIT} 人），暂时无法注册` }, 409);
  } catch {
    return json({ ok: false, error: '暂时无法确认注册名额，请稍后重试' }, 503);
  }
}
async function handleAuth(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ ok: false, error: '暂未启用' }, 503);
  const bl = await isBlacklisted(request, env);
  if (bl) return json({ ok: false, error: blackMsg(bl) }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: '请求格式错误' }, 400); }
  const action = body.action === 'register' ? 'register' : 'login';
  const username = String(body.username || '').trim();
  if (action === 'login') {
    const ban = await checkBan(username, env);
    if (ban) return json({ ok: false, error: banMsg(ban) }, 403);
  }
  const password = String(body.password || '').trim();
  if (!validUsername(username)) return json({ ok: false, error: '用户名为1-8个字母' }, 400);
  if (action === 'register') {
    try {
      if (await brakeHasSensitive(username, request, env)) return json({ ok: false, error: '用户名包含敏感词，请换一个' }, 400);
    } catch (error) {
      if (error instanceof WordListUnavailable) return error.response();
      throw error;
    }
  }
  if (!validPassword(password)) return json({ ok: false, error: '密码为1-10位数字' }, 400);
  if (env.TURNSTILE_SECRET_KEY) {
    const tsToken = String(body.turnstile || '').trim();
    if (!tsToken) return json({ ok: false, error: '请先完成人机验证' }, 400);
    const ip = request.headers.get('cf-connecting-ip') || '';
    const tsOk = await verifyTurnstile(tsToken, env.TURNSTILE_SECRET_KEY, ip);
    if (!tsOk) return json({ ok: false, error: '人机验证失败，请重试' }, 400);
  }
  const ukey = 'user_' + username.toLowerCase();
  const passHash = await sha256('ds:' + username.toLowerCase() + ':' + password);
  let sessionGeneration, sessionEpoch;
  const devId = getDeviceId(request);
  let raw;
  try { raw = await kv.get(ukey); }
  catch { return json({ok:false,error:'暂时无法确认账号状态'},503); }
  if (action === 'register') {
    if (raw) return json({ ok: false, error: '用户名已存在，请直接登录' }, 400);
    const generation = newGen();
    const denied = await reserveRegistration(env, ukey, generation, passHash);
    if (denied) return denied;
    const regIp = request.headers.get('cf-connecting-ip') || '';
    try {
      sessionGeneration = generation;
      sessionEpoch = newGen();
      if (env.DB) {
        try {
          await ensureConvDb(env.DB);
          const retired = await env.DB.prepare(`SELECT 1 AS ok FROM conv_retired_generation WHERE user_name = ? LIMIT 1`).bind(username.toLowerCase()).run();
          const claimRes = await env.DB.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name = ?`).bind(username.toLowerCase()).run();
          const claim = ((claimRes && claimRes.results) || [])[0];
          const hadRetired = ((retired && retired.results) || []).length > 0;
          if (hadRetired || (claim && claim.generation !== generation)) {
            await env.DB.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES (?, '__retired__')
              ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'`).bind(username.toLowerCase()).run();
          }
        } catch (e) {
          return json({ ok: false, error: '旧对话隔离没有确认，没有创建账号，请稍后重试' }, 503);
        }
      }
      await kv.put(ukey, JSON.stringify({ ph: passHash, t: Date.now(), ip: regIp, dev: devId, g: generation, sg: sessionEpoch }));
    } catch {
      // KV 的失败回执不能证明写入未提交；允许原凭据重试，避免换密码覆盖账号。
      try {
        await env.DB.prepare(`INSERT OR REPLACE INTO registration_retry (user_key, generation, pass_hash)
          SELECT user_key, generation, ? FROM registration_hold WHERE user_key = ? AND generation = ?`)
          .bind(passHash, ukey, generation).run();
      } catch { /* 无法确认预留状态时，仍按原到期时间释放 */ }
      return json({ ok: false, error: '无法确认账号已保存，请稍后重试' }, 503);
    }
  } else {
    if (!raw) return json({ ok: false, error: '用户不存在，请先注册' }, 400);
    let loginUser = null;
    try {
      loginUser = JSON.parse(raw);
      if (loginUser.ph !== passHash) return json({ ok: false, error: '密码错误' }, 401);
    } catch { return json({ ok: false, error: '账户异常' }, 500); }
    if (loginUser.g!=null && (typeof loginUser.g!=='string' || !loginUser.g))
      return json({ok:false,error:'账号状态异常'},503);
    sessionGeneration = convGenerationOf(loginUser);
    sessionEpoch = loginUser.sg ?? '';
    // A later read may reject the login, never supply a different identity.
    try {
      const current = JSON.parse(await kv.get(ukey));
      if (!current || current.ph !== passHash || current.g !== loginUser.g ||
          current.sg !== loginUser.sg || typeof sessionEpoch !== 'string')
        return json({ok:false,error:'账号状态已变化，请重新登录'},401);
    } catch { return json({ok:false,error:'暂时无法确认账号状态'},503); }
  }
  const token = randToken();
  if (env.DB) {
    try {
      // Existing accounts only need the authoritative retirement lookup.
      // Never run conversation, ledger or card migrations to sign in. New
      // registrations already initialize the schema before reserving a name.
      if (await isGenerationRetired(env.DB, username.toLowerCase(), sessionGeneration)) {
        return json({ ok: false, error: '用户不存在，请先注册' }, 400);
      }
    } catch (e) {
      return json({ ok: false, error: '暂时无法确认账号状态，请稍后重试' }, 503);
    }
  }
  try {
    await kv.put('sess_' + token, JSON.stringify({ u: username.toLowerCase(), g: sessionGeneration, sg: sessionEpoch }), { expirationTtl: 30*24*3600 });
  } catch { return json({ok:false,error:'暂时无法确认登录，请稍后重试'},503); }
  // A late login must never rewrite a shared credential (even for device tracking).
  if (devId && action === 'login') {
    try { await kv.put('udev_'+username.toLowerCase()+'_'+billingGeneration(sessionGeneration),devId,{expirationTtl:90*86400}); } catch {}
  }
  // The credential may have been retired or replaced during the session put.
  // Never return a token when the final confirmation is missing or stale.
  try {
    const current=JSON.parse(await kv.get(ukey));
    if (!current || current.ph!==passHash || convGenerationOf(current)!==sessionGeneration ||
        (current.sg ?? '')!==sessionEpoch ||
        (env.DB && await isGenerationRetired(env.DB,username.toLowerCase(),sessionGeneration)))
      return json({ok:false,error:'账号状态已变化，请重新登录'},401);
  } catch { return json({ok:false,error:'登录结果暂未确认，请稍后重新登录'},503); }
  return json({ ok: true, token, username });
}
// ---------- 多会话历史 ----------
function convId(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
function cleanMessages(messages){
  messages = Array.isArray(messages) ? messages.slice(-60) : [];
  return messages.map(function(m){
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const t = m.t || Date.now();
    let out;
    if (Array.isArray(m.content)) {
      const parts = m.content.map(function(p){
        if (p && p.type === 'image_url') return { type: 'text', text: '[图片]' };
        if (p && p.type === 'text') return { type: 'text', text: String(p.text == null ? '' : p.text) };
        return null;
      }).filter(Boolean);
      out = { role, content: parts.length ? parts : [{type:'text',text:'(空)'}], t };
    } else {
      out = { role, content: String(m.content == null ? '' : m.content), t };
    }
    // 仅作历史回复的展示元数据，不参与请求路由或计费。
    if (role === 'assistant' && (m.model === 'deepseek-v4-flash' || m.model === 'deepseek-v4-pro')) {
      out.model = m.model;
    }
    const toks = Number(m.toks), ms = Number(m.ms);
    if (role === 'assistant' && isFinite(toks) && toks > 0 && isFinite(ms) && ms > 0) {
      out.toks = Math.round(toks);
      out.ms = Math.round(ms);
    }
    const receipt = m.receipt;
    if (role === 'assistant' && receipt &&
        Number.isSafeInteger(receipt.inputTokens) && receipt.inputTokens >= 0 &&
        Number.isSafeInteger(receipt.costMicros) && receipt.costMicros >= 0) {
      out.receipt = { inputTokens: receipt.inputTokens, costMicros: receipt.costMicros };
      if (Number.isSafeInteger(receipt.totalTokens) && receipt.totalTokens >= receipt.inputTokens) {
        out.receipt.totalTokens = receipt.totalTokens;
      }
    }
    return out;
  });
}
const CONV_ID_RE = /^[a-z0-9]{5,20}$/;
// 旧对话迁移扫描间隔。扫描进度由 D1 管理。
const CONV_RECOVERY_MS = 60 * 60 * 1000;
async function readConvSummary(kv, username){
  // 读失败要抛出去。迁移不能把“汇总读不到”当成“汇总是空的”，否则会把迁移标成 done。
  const raw = await kv.get('convs_' + username);
  let list = [];
  if (raw) list = JSON.parse(raw);
  return Array.isArray(list) ? list.filter(function(c){ return c && typeof c.id === 'string'; }) : [];
}
// 严格批量读：任何一批读失败都会抛错，
// 用来读删除标记：读不出来时调用方要按“可能已删除”处理，不能当作“没删过”。
async function readKeysStrict(kv, keys){
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const chunk = keys.slice(i, i + 100);
    let data = null;
    try { data = await kv.get(chunk, 'text'); } catch (e) { data = null; }
    if (!(data instanceof Map)) {
      data = new Map();
      await Promise.all(chunk.map(async function(k){ data.set(k, await kv.get(k)); })); // 失败直接抛出
    }
    for (const k of chunk) out.set(k, data.get(k) ?? null);
  }
  return out;
}
const convDelKey = (username, id) => 'convdel_' + username + '_' + id;
// ---- 对话索引：D1 是权威索引，KV 只存正文 ----
// 正常的保存、列表、读取、删除都不调用 kv.list。
// 正文写成独立版本键 convb_<用户>_<代际>_<对话>_<随机>，写完后用条件 SQL 把索引指针切过去。
// 旧保存只有在 baseVersion 等于当前版本时才能切换指针；已删除的行不会被保存改回未删除。
// 超出最新 50 条的对话只把 overflow 标成 1，不删 KV 正文。
// 旧的 hist_ / convs_ / conv_ / convdel_ 只读入 D1，迁移过程不删除这些键。
const CONV_KEEP = 50;
const CONV_LIST_DAILY_BUDGET = 600;
const convDbReady = new WeakSet();
const convDbPending = new WeakMap();

async function ensureConvDb(db) {
  if (convDbReady.has(db)) return;
  if (convDbPending.has(db)) return convDbPending.get(db);
  const pending = (async () => {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        await ensureConvDbNow(db);
        return;
      } catch (e) {
        last = e;
        if (!/transaction|duplicate column name: (?:next_list_at|last_save_hash|revoked)/i.test(String(e && e.message || e))) throw e;
      }
    }
    throw last;
  })().finally(() => convDbPending.delete(db));
  convDbPending.set(db, pending);
  return pending;
}

// Keep the schema declarations and the cold-start check in one place.
function conversationSchema() {
  return [
    `CREATE TABLE IF NOT EXISTS chat_weekly_receipt (
      user_name TEXT NOT NULL, generation TEXT NOT NULL, started INTEGER NOT NULL,
      receipt TEXT NOT NULL, micros INTEGER NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY (user_name, generation, started, receipt)
    )`,
    RESET_CARD_SCHEMA,
    ...WEEKLY_JOBS,
    REGISTRATION_HOLD,
    `CREATE TABLE IF NOT EXISTS retirement_cleanup (
      user_name TEXT NOT NULL, generation TEXT NOT NULL, receipts TEXT NOT NULL,
      page_keys TEXT NOT NULL DEFAULT '[]', done INTEGER NOT NULL DEFAULT 0, unlink INTEGER NOT NULL DEFAULT 0,
      holder TEXT, expires INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(user_name,generation)
    )`,
    'CREATE UNIQUE INDEX IF NOT EXISTS retirement_pending ON retirement_cleanup(user_name) WHERE done=0',
    `CREATE TRIGGER IF NOT EXISTS retirement_hold_guard BEFORE INSERT ON retirement_cleanup
      WHEN EXISTS(SELECT 1 FROM registration_hold WHERE user_key='user_'||NEW.user_name
        AND generation<>NEW.generation AND NOT (generation='g0' AND NEW.generation='legacy'))
      BEGIN SELECT RAISE(ABORT,'different registration generation'); END`,
    ...DELETED_LEDGER,
    `CREATE INDEX IF NOT EXISTS weekly_receipt_age ON chat_weekly_receipt(started)`,
    `CREATE TABLE IF NOT EXISTS conv_index (
      user_name TEXT NOT NULL,
      generation TEXT NOT NULL,
      conv_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '新对话',
      updated_at INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      overflow INTEGER NOT NULL DEFAULT 0,
      quarantined INTEGER NOT NULL DEFAULT 0,
      body_key TEXT,
      think TEXT NOT NULL DEFAULT '',
      web INTEGER NOT NULL DEFAULT 0,
      last_save_id TEXT,
      last_save_hash TEXT,
      PRIMARY KEY (user_name, generation, conv_id)
    )`,
    `CREATE TABLE IF NOT EXISTS reply_vote (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_name TEXT NOT NULL, generation TEXT NOT NULL, conv_id TEXT NOT NULL,
      reply_key TEXT NOT NULL, vote INTEGER NOT NULL CHECK (vote IN (-1,1)),
      rated_at INTEGER NOT NULL, reply_at INTEGER NOT NULL, model TEXT NOT NULL,
      question TEXT NOT NULL, answer TEXT NOT NULL,
      UNIQUE(user_name,generation,conv_id,reply_key)
    )`,
    `CREATE INDEX IF NOT EXISTS reply_vote_kind ON reply_vote(vote,id)`,
    `CREATE INDEX IF NOT EXISTS reply_vote_user ON reply_vote(user_name,id)`,
    `CREATE TRIGGER IF NOT EXISTS reply_vote_clear AFTER UPDATE OF deleted ON conv_index
      WHEN NEW.deleted=1 BEGIN
        DELETE FROM reply_vote WHERE user_name=NEW.user_name AND generation=NEW.generation AND conv_id=NEW.conv_id;
      END`,
    `CREATE TABLE IF NOT EXISTS conv_migration (
      user_name TEXT NOT NULL,
      generation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      cursor TEXT,
      updated_at INTEGER NOT NULL,
      next_list_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_name, generation)
    )`,
    `CREATE TABLE IF NOT EXISTS conv_kv_budget (
      day TEXT NOT NULL,
      scope TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, scope)
    )`,

    `CREATE TABLE IF NOT EXISTS conv_legacy_claim (
      user_name TEXT PRIMARY KEY,
      generation TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS conv_body_gc (
      body_key TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      reason TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS conv_retired_generation (
      user_name TEXT NOT NULL,
      generation TEXT NOT NULL,
      retired_at INTEGER NOT NULL,
      PRIMARY KEY (user_name, generation)
    )`,
    `CREATE INDEX IF NOT EXISTS conv_index_list ON conv_index (user_name, generation, deleted, quarantined, overflow, updated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS conv_index_body ON conv_index (body_key)`,
    `CREATE INDEX IF NOT EXISTS conv_body_gc_age ON conv_body_gc (created_at)`,
  ];
}

async function ensureConvDbNow(db) {
  if (convDbReady.has(db)) return;
  // A fresh isolate usually sees a fully initialized database. Inspect it in
  // one read, without issuing dozens of DDL requests (or duplicate ALTERs).
  const check = db.prepare(`SELECT type, name FROM sqlite_master
    WHERE type IN ('table','index','trigger') AND name NOT LIKE 'sqlite_%'
    UNION ALL SELECT 'column', 'chat_reset_card.revoked' FROM pragma_table_info('chat_reset_card') WHERE name='revoked'
    UNION ALL SELECT 'column', 'conv_migration.next_list_at' FROM pragma_table_info('conv_migration') WHERE name='next_list_at'
    UNION ALL SELECT 'column', 'conv_index.last_save_hash' FROM pragma_table_info('conv_index') WHERE name='last_save_hash'`);
  const rows = await readAccountState(check);
  const existing = new Map(rows.map(row => [row.name, row.type]));
  const missing = conversationSchema().filter(sql => {
    const [,type,name] = /^CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/.exec(sql);
    return existing.get(name) !== type.toLowerCase();
  });
  if (existing.has('chat_reset_card') && !existing.has('chat_reset_card.revoked'))
    missing.push('ALTER TABLE chat_reset_card ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked >= 0)');
  if (existing.has('conv_migration') && !existing.has('conv_migration.next_list_at'))
    missing.push('ALTER TABLE conv_migration ADD COLUMN next_list_at INTEGER NOT NULL DEFAULT 0');
  if (existing.has('conv_index') && !existing.has('conv_index.last_save_hash'))
    missing.push('ALTER TABLE conv_index ADD COLUMN last_save_hash TEXT');
  if (missing.length) {
    const applied = await db.batch(missing.map(sql => db.prepare(sql)));
    if (applied.length !== missing.length || applied.some(r => r?.success === false))
      throw Error('Database initialization failed');
  }
  convDbReady.add(db);
}

function convUtcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

async function takeConvListBudget(db, now) {
  const day = convUtcDay(now);
  await db.prepare(`INSERT INTO conv_kv_budget (day, scope, used) VALUES (?, 'conv', 0) ON CONFLICT(day, scope) DO NOTHING`).bind(day).run();
  const res = await db.prepare(`UPDATE conv_kv_budget SET used = used + 1 WHERE day = ? AND scope = 'conv' AND used < ?`).bind(day, CONV_LIST_DAILY_BUDGET).run();
  return !!(res && res.meta && res.meta.changes === 1);
}

async function resolveConvGeneration(kv, username) {
  let raw;
  try { raw = await kv.get('user_' + username); } catch (e) { return { ok: false }; }
  if (!raw) return { ok: false, missing: true };
  try {
    return { ok: true, generation: convGenerationOf(JSON.parse(raw)) };
  } catch (e) {
    return { ok: true, generation: 'legacy' };
  }
}

function convBodyKey(username, generation, id) {
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  return 'convb_' + username + '_' + generation + '_' + id + '_' + nonce;
}

async function noteOrphanBody(db, bodyKey, reason) {
  try {
    await db.prepare(`INSERT OR IGNORE INTO conv_body_gc (body_key, created_at, reason) VALUES (?, ?, ?)`).bind(bodyKey, Date.now(), reason).run();
  } catch (e) {}
}

// 只回收 convb_ 版本正文，且必须满 24 小时、D1 索引里已经没有任何行指向它。
// 旧的 conv_ / hist_ 不回收。每次最多删 1 个，失败就留在表里下次再试。
const CONV_GC_GRACE_MS = 24 * 60 * 60 * 1000;
async function sweepConvBodyGc(env) {
  if (!env.DB || !env.FEEDBACK_KV) return 0;
  let rows = [];
  try {
    const res = await env.DB.prepare(`SELECT body_key FROM conv_body_gc WHERE created_at <= ? AND reason NOT IN ('purged') AND (body_key GLOB 'convb_*' OR body_key GLOB 'conv_*' OR body_key GLOB 'hist_*') AND body_key NOT GLOB 'convdel_*' ORDER BY created_at ASC LIMIT 1`)
      .bind(Date.now() - CONV_GC_GRACE_MS).all();
    rows = (res && res.results) || [];
  } catch (e) { return 0; }
  if (!rows.length) return 0;
  const key = rows[0].body_key;
  try {
    const live = async function () {
      const ref = await env.DB.prepare(`SELECT 1 AS ok FROM conv_index WHERE body_key = ? AND deleted = 0 LIMIT 1`).bind(key).all();
      return ((ref && ref.results) || []).length > 0;
    };
    if (await live()) {
      await env.DB.prepare(`DELETE FROM conv_body_gc WHERE body_key = ?`).bind(key).run();
      return 0;
    }
    // 先把回收行标成 purging，迁移就不能再把这条正文挂回索引。删掉 KV 后留下 purged，避免之后再挂回去。
    await env.DB.prepare(`UPDATE conv_body_gc SET reason = 'purging' WHERE body_key = ?`).bind(key).run();
    if (await live()) {
      await env.DB.prepare(`DELETE FROM conv_body_gc WHERE body_key = ?`).bind(key).run();
      return 0;
    }
    await env.FEEDBACK_KV.delete(key);
    await env.DB.prepare(`UPDATE conv_body_gc SET reason = 'purged' WHERE body_key = ?`).bind(key).run();
    return 1;
  } catch (e) {
    return 0;
  }
}

async function readIndexRow(db, username, generation, id) {
  const res = await db.prepare(`SELECT conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key, think, web, last_save_id, last_save_hash
    FROM conv_index WHERE user_name = ? AND generation = ? AND conv_id = ?`).bind(username, generation, id).all();
  const rows = (res && res.results) || [];
  return rows[0] || null;
}

async function applyConvRetention(db, username, generation) {
  // 最新 50 条是列表展示限制，不是存储删除。这里只改 overflow 标记，且只更新状态真的变了的行。
  const keep = `SELECT conv_id FROM conv_index
      WHERE user_name = ? AND generation = ? AND deleted = 0 AND quarantined = 0
      ORDER BY updated_at DESC, version DESC, conv_id DESC
      LIMIT ${CONV_KEEP}`;
  await db.batch([
    db.prepare(`UPDATE conv_index SET overflow = 0
      WHERE user_name = ? AND generation = ? AND deleted = 0 AND overflow = 1
        AND conv_id IN (${keep})`).bind(username, generation, username, generation),
    db.prepare(`UPDATE conv_index SET overflow = 1
      WHERE user_name = ? AND generation = ? AND deleted = 0 AND overflow = 0
        AND conv_id NOT IN (${keep})`).bind(username, generation, username, generation),
  ]);
}

async function listIndexedConvs(db, username, generation) {
  // 最新 50 条直接按排序取，不依赖预先维护的 overflow，删除后自动补位。
  const res = await db.prepare(`SELECT conv_id AS id, title, updated_at AS t, think, web, version
    FROM conv_index
    WHERE user_name = ? AND generation = ? AND deleted = 0 AND quarantined = 0
    ORDER BY updated_at DESC, version DESC, conv_id DESC
    LIMIT ${CONV_KEEP}`).bind(username, generation).all();
  return ((res && res.results) || []).map(function (r) {
    return { id: r.id, title: r.title || '新对话', t: r.t || 0, think: r.think || '', web: !!r.web, version: r.version || 0 };
  });
}

async function importLegacyConversation(db, username, generation, entry, bodyKey, flags) {
  const deleted = flags && flags.deleted ? 1 : 0;
  const quarantined = flags && flags.quarantined ? 1 : 0;
  const aliases = generationAliases(generation);
  const inPh = aliases.map(function () { return '?'; }).join(',');
  const sql = `INSERT INTO conv_index
    (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key, think, web)
    SELECT ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM conv_body_gc WHERE body_key = ? AND reason IN ('purging', 'purged')
    )
    AND NOT EXISTS (
      SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${inPh})
    )
    AND EXISTS (
      SELECT 1 FROM conv_legacy_claim WHERE user_name = ? AND ${claimOwnedSql('generation')}
    )
    ON CONFLICT(user_name, generation, conv_id) DO UPDATE SET
      deleted = CASE WHEN conv_index.deleted = 1 OR excluded.deleted = 1 THEN 1 ELSE 0 END,
      quarantined = CASE
        WHEN conv_index.deleted = 1 OR excluded.deleted = 1 THEN conv_index.quarantined
        WHEN excluded.quarantined = 0 THEN 0
        ELSE conv_index.quarantined
      END
    WHERE conv_index.version = 0
      AND NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${inPh})
      )
      AND EXISTS (
        SELECT 1 FROM conv_legacy_claim WHERE user_name = ? AND ${claimOwnedSql('generation')}
      )`;
  const stmt = db.prepare(sql);
  await stmt.bind.apply(stmt, [
    username, generation, entry.id, entry.title || '新对话', entry.t || 0, deleted, quarantined, bodyKey, entry.think || '', entry.web ? 1 : 0,
    bodyKey,
    username
  ].concat(aliases).concat([
    username, generation, generation,
    username
  ]).concat(aliases).concat([
    username, generation, generation
  ])).run();
}


async function migrationStillActive(db, username, generation) {
  const aliases = generationAliases(generation);
  const inPh = aliases.map(function () { return '?'; }).join(',');
  const stmt = db.prepare(`SELECT 1 AS ok
    FROM conv_legacy_claim
    WHERE user_name = ? AND ${claimOwnedSql('generation')}
      AND NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${inPh})
      )
    LIMIT 1`);
  const res = await stmt.bind.apply(stmt, [username, generation, generation, username].concat(aliases)).run();
  return ((res && res.results) || []).length > 0;
}

async function updateMigrationIfActive(db, username, generation, status, cursor) {
  const aliases = generationAliases(generation);
  const inPh = aliases.map(function () { return '?'; }).join(',');
  const stmt = db.prepare(`UPDATE conv_migration
    SET status = ?, cursor = ?, updated_at = ?
    WHERE user_name = ? AND generation = ?
      AND EXISTS (SELECT 1 FROM conv_legacy_claim WHERE user_name = ? AND ${claimOwnedSql('generation')})
      AND NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${inPh})
      )`);
  return stmt.bind.apply(stmt, [status, cursor, Date.now(), username, generation, username, generation, generation, username].concat(aliases)).run();
}

async function migrateUserConversations(env, username, generation, options) {
  const db = env.DB;
  const kv = env.FEEDBACK_KV;
  await ensureConvDb(db);
  if (await isGenerationRetired(db, username, generation)) {
    return { status: 'stopped', retired: true };
  }
  const mig = await db.prepare(`SELECT status, cursor FROM conv_migration WHERE user_name = ? AND generation = ?`).bind(username, generation).all();
  const state = ((mig && mig.results) || [])[0];
  if (state && state.status === 'done') return { status: 'done' };
  const pendingAliases = generationAliases(generation);
  const pendingPh = pendingAliases.map(function () { return '?'; }).join(',');
  const pendingStmt = db.prepare(`INSERT INTO conv_migration (user_name, generation, status, cursor, updated_at)
    SELECT ?, ?, 'pending', NULL, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${pendingPh})
    )
    ON CONFLICT(user_name, generation) DO NOTHING`);
  await pendingStmt.bind.apply(pendingStmt, [username, generation, Date.now(), username].concat(pendingAliases)).run();

  // 汇总列表和旧单会话：各一次 KV get，不占 list 预算。
  let summary = [];
  let legacyUnread = false;
  try { summary = await readConvSummary(kv, username); } catch (e) { summary = []; legacyUnread = true; }
  const summaryIds = new Set(summary.map(function (c) { return c.id; }));
  if (await isGenerationRetired(db, username, generation)) {
    return { status: 'stopped', retired: true };
  }
  const claim = await db.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name = ?`).bind(username).all();
  const claimed = ((claim && claim.results) || [])[0];
  if (claimed && !generationsEquivalent(claimed.generation, generation)) {
    const skipAliases = generationAliases(generation);
    const skipPh = skipAliases.map(function () { return '?'; }).join(',');
    const skipStmt = db.prepare(`INSERT INTO conv_migration (user_name, generation, status, cursor, updated_at)
      SELECT ?, ?, 'done', NULL, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${skipPh})
      )
      ON CONFLICT(user_name, generation) DO UPDATE SET status = 'done', updated_at = excluded.updated_at
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${skipPh})
      )`);
    await skipStmt.bind.apply(skipStmt, [username, generation, Date.now(), username].concat(skipAliases).concat([username]).concat(skipAliases)).run();
    if (await isGenerationRetired(db, username, generation)) return { status: 'stopped', retired: true };
    return { status: 'done', skippedLegacy: true };
  }
  const claimAliases = generationAliases(generation);
  const claimInPh = claimAliases.map(function () { return '?'; }).join(',');
  const claimInsert = db.prepare(`INSERT INTO conv_legacy_claim (user_name, generation)
    SELECT ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${claimInPh})
    )
    ON CONFLICT(user_name) DO NOTHING`);
  await claimInsert.bind.apply(claimInsert, [username, generation, username].concat(claimAliases)).run();
  const claimAgain = await db.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name = ?`).bind(username).run();
  const owner = ((claimAgain && claimAgain.results) || [])[0];
  if (!owner || !generationsEquivalent(owner.generation, generation)) {
    if (await isGenerationRetired(db, username, generation)) return { status: 'stopped', retired: true };
    const skipAliases2 = generationAliases(generation);
    const skipPh2 = skipAliases2.map(function () { return '?'; }).join(',');
    const skipStmt2 = db.prepare(`INSERT INTO conv_migration (user_name, generation, status, cursor, updated_at)
      SELECT ?, ?, 'done', NULL, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${skipPh2})
      )
      ON CONFLICT(user_name, generation) DO UPDATE SET status = 'done', updated_at = excluded.updated_at
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${skipPh2})
      )`);
    await skipStmt2.bind.apply(skipStmt2, [username, generation, Date.now(), username].concat(skipAliases2).concat([username]).concat(skipAliases2)).run();
    return { status: 'done', skippedLegacy: true };
  }
  let summaryMarkers = null;
  try { summaryMarkers = await readKeysStrict(kv, summary.map(function (c) { return convDelKey(username, c.id); })); } catch (e) { summaryMarkers = null; }
  for (const c of summary) {
    if (summaryMarkers === null) {
      // 标记读失败时先隔离。这次不能标成 done，否则标记恢复后也清不掉隔离。
      legacyUnread = true;
      await importLegacyConversation(db, username, generation, c, 'conv_' + username + '_' + c.id, { quarantined: true });
      continue;
    }
    const marked = !!summaryMarkers.get(convDelKey(username, c.id));
    if (marked) {
      await importLegacyConversation(db, username, generation, c, 'conv_' + username + '_' + c.id, { deleted: true });
      continue;
    }
    // 旧删除会删掉 conv_ 正文。汇总里还留着、标记已过期、正文也不在，按已删除处理，避免空对话复活。
    // 正文读失败时不判删除。
    let rawBody;
    try {
      rawBody = await kv.get('conv_' + username + '_' + c.id);
    } catch (e) {
      // 读失败不能当成没有正文，这次不导入这一条。
      // 只在汇总里的对话扫前缀也补不回来，所以这次不能把迁移标成 done。
      legacyUnread = true;
      continue;
    }
    if (rawBody == null) {
      // 一次 KV get 返回 null 可能只是暂时不可见，不能写成永久墓碑。先隔离，并且这次不把迁移标成 done。
      legacyUnread = true;
      await importLegacyConversation(db, username, generation, c, 'conv_' + username + '_' + c.id, { quarantined: true });
      continue;
    }
    await importLegacyConversation(db, username, generation, c, 'conv_' + username + '_' + c.id, {});
  }
  try {
    const old = await kv.get('hist_' + username);
    if (old) {
      const msgs = JSON.parse(old);
      if (Array.isArray(msgs) && msgs.length) {
        const id = 'legacyhist';
        await importLegacyConversation(db, username, generation, { id, title: '旧对话', t: 1 }, 'hist_' + username, {});
      }
    }
  } catch (e) {
    // 前缀扫描不扫 hist_。读失败时不能标成 done，下次再导入。
    legacyUnread = true;
  }

  if (!(await migrationStillActive(db, username, generation))) {
    return { status: 'stopped', retired: true };
  }
  if (!options || !options.scan) return { status: 'summary' };

  // 前缀扫描不跟在每次打开列表/保存后面连着跑。同一个用户两次扫描至少隔 1 小时，且每次只扫 1 页。
  // 用 D1 条件更新抢这一次扫描资格，跨 isolate 也只有一个请求能扫。
  const now = Date.now();
  if (!(await migrationStillActive(db, username, generation))) {
    return { status: 'stopped', retired: true };
  }
  const aliasesGate = generationAliases(generation);
  const inPhGate = aliasesGate.map(function () { return '?'; }).join(',');
  const gateStmt = db.prepare(`UPDATE conv_migration SET next_list_at = ?
    WHERE user_name = ? AND generation = ? AND next_list_at <= ?
      AND EXISTS (SELECT 1 FROM conv_legacy_claim WHERE user_name = ? AND ${claimOwnedSql('generation')})
      AND NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${inPhGate})
      )`);
  const gate = await gateStmt.bind.apply(gateStmt, [now + CONV_RECOVERY_MS, username, generation, now, username, generation, generation, username].concat(aliasesGate)).run();
  if (!(gate && gate.meta && gate.meta.changes === 1)) {
    return { status: 'partial', deferred: true };
  }

  // 扫描 conv_ 前缀：每次分页先扣 1 次预算。预算不够或分页失败就停在当前 cursor，不删任何正文。
  let cursor = state && state.cursor ? state.cursor : undefined;
  let complete = false;
  for (let guard = 0; guard < 1; guard++) {
    const allowed = await takeConvListBudget(db, Date.now());
    if (!allowed) break;
    let page;
    try {
      page = await kv.list({ prefix: 'conv_' + username + '_', cursor });
    } catch (e) {
      break;
    }
    const keys = (page && page.keys) || [];
    const delKeys = keys.map(function (k) { return convDelKey(username, k.name.slice(('conv_' + username + '_').length)); });
    let markers = null;
    try { markers = await readKeysStrict(kv, delKeys); } catch (e) { markers = null; }
    for (const k of keys) {
      const id = k.name.slice(('conv_' + username + '_').length);
      if (!CONV_ID_RE.test(id)) continue;
      const md = k.metadata;
      const meta = md && md.cv === 1 && Number.isFinite(md.t)
        ? { id, title: String(md.title || '新对话'), t: md.t, think: md.think || '', web: !!md.web }
        : { id, title: '旧对话', t: 0 };
      const marked = markers ? !!markers.get(convDelKey(username, id)) : null;
      const inSummary = summaryIds.has(id);
      const hasMeta = !!(md && md.cv === 1);
      let flags = {};
      if (marked === true) flags = { deleted: true };
      else if (marked === null) flags = { quarantined: true };
      else if (!inSummary && !hasMeta) flags = { quarantined: true };
      await importLegacyConversation(db, username, generation, meta, k.name, flags);
    }
    if (markers === null) { complete = false; break; }
    if (!page || page.list_complete) { complete = !legacyUnread; break; }
    cursor = page.cursor;
    await updateMigrationIfActive(db, username, generation, 'partial', cursor || null);
  }
  if (complete) {
    if (await migrationStillActive(db, username, generation)) {
      await updateMigrationIfActive(db, username, generation, 'done', null);
      await applyConvRetention(db, username, generation);
      return { status: 'done' };
    }
    return { status: 'stopped', retired: true };
  }
  await updateMigrationIfActive(db, username, generation, 'partial', cursor || null);
  return { status: 'partial' };
}

async function convIdentity(request, env) {
  const who = await resolveAuthIdentity(request, env);
  if (who.error) return who;
  if (!env.DB) return { error: json({ ok: false, error: '对话索引暂时不可用，请重试' }, 503) };
  return who;
}

async function handleConvsList(request, env){
  const who = await convIdentity(request, env);
  if (who.error) return who.error;
  try { await migrateUserConversations(env, who.username, who.generation, { scan: true }); } catch (e) {}
  try {
    const convs = await listIndexedConvs(env.DB, who.username, who.generation);
    return json({ ok: true, convs });
  } catch (e) {
    return json({ ok: false, error: '对话列表暂时读不到，请重试' }, 503);
  }
}
// Only accept references into the authenticated user's saved conversation.
// Keep the rated pair intact even when a later regeneration replaces the answer.
async function voteKey(message) {
  return sha256(JSON.stringify([message.t, message.content]));
}
function voteText(message) {
  if (!message) return '';
  const text = Array.isArray(message.content)
    ? message.content.map(p => p?.type === 'text' ? String(p.text || '') : '[图片]').join('\n')
    : String(message.content || '');
  return text.length > 128000 ? text.slice(0,128000).replace(/[\uD800-\uDBFF]$/, '') + '…（内容已截断）' : text;
}
async function savedVotes(db, who, id, messages) {
  const rows = await readAccountState(db.prepare(`SELECT reply_key, vote FROM reply_vote
    WHERE user_name=? AND generation=? AND conv_id=?`).bind(who.username,who.generation,id));
  const votes = {};
  if (rows.length) {
    const byKey = new Map(rows.map(r => [r.reply_key,r.vote]));
    for (const [i,m] of messages.entries()) {
      if (m?.role !== 'assistant') continue;
      const vote = byKey.get(await voteKey(m));
      if (vote) votes[i] = vote;
    }
  }
  return votes;
}
async function handleReplyVote(request, env) {
  const who = await convIdentity(request,env);
  if (who.error) return who.error;
  const invalid = () => json({ok:false,error:'评价参数错误'},400);
  let body;
  try { body = await request.json(); } catch { return invalid(); }
  const {id,index,t,version,vote} = body || {};
  if (typeof id !== 'string' || !CONV_ID_RE.test(id) || !Number.isInteger(index) || index < 0 ||
      index >= 60 || !Number.isSafeInteger(version) || !Number.isSafeInteger(t) || ![1,-1,0].includes(vote)) return invalid();
  const owner = [who.username,who.generation,id];
  const row = await readIndexRow(env.DB,...owner);
  const stale = () => json({ok:false,error:'对话已变更，请重新打开后评价'},409);
  if (!row?.body_key || row.deleted || row.quarantined || row.version !== version) return stale();
  const messages = JSON.parse(await env.FEEDBACK_KV.get(row.body_key));
  if (!Array.isArray(messages)) throw Error('Missing conversation');
  const reply = messages[index];
  if (reply?.role !== 'assistant' || reply.t !== t) return stale();
  const key = await voteKey(reply);
  if (!vote) {
    await env.DB.prepare(`DELETE FROM reply_vote WHERE user_name=? AND generation=? AND conv_id=? AND reply_key=?`)
      .bind(...owner,key).run();
  } else {
    const question = messages[index-1]?.role === 'user' ? messages[index-1] : null;
    // Recheck the conversation pointer atomically, including deletion during the KV read.
    const result = await env.DB.prepare(`INSERT OR REPLACE INTO reply_vote
      (user_name,generation,conv_id,reply_key,vote,rated_at,reply_at,model,question,answer)
      SELECT user_name,generation,conv_id,?,?,?,?,?,?,? FROM conv_index
      WHERE user_name=? AND generation=? AND conv_id=? AND body_key=? AND deleted=0 AND quarantined=0`)
      .bind(key,vote,Date.now(),t,reply.model || '',voteText(question),voteText(reply),...owner,row.body_key).run();
    if (result.meta?.changes !== 1) return stale();
  }
  return json({ok:true,vote});
}
async function handleAdminVotes(request,env) {
  if (!(await adminAuth(request,env))) return json({ok:false,error:'无权'},403);
  const params = new URL(request.url).searchParams;
  const id = params.get('id'), before = params.get('before'), vote = params.get('vote');
  const user = (params.get('user') || '').trim().toLowerCase();
  if ((user && !validUsername(user)) || (vote && !['1','-1'].includes(vote)) ||
      [id,before].some(x => x !== null && (!Number.isSafeInteger(Number(x)) || Number(x) < 1)))
    return json({ok:false,error:'筛选条件无效'},400);
  await ensureConvDb(env.DB);
  const where = ['c.deleted=0','c.quarantined=0'];
  const args = [];
  if (id) { where.push('v.id=?'); args.push(Number(id)); }
  if (before) { where.push('v.id<?'); args.push(Number(before)); }
  if (vote) { where.push('v.vote=?'); args.push(Number(vote)); }
  if (user) { where.push('v.user_name=?'); args.push(user); }
  const fields = id ? 'v.question,v.answer' : 'substr(v.question,1,100) AS preview';
  const query = env.DB.prepare(`SELECT v.id,v.user_name AS username,
      v.conv_id,v.vote,v.rated_at,v.reply_at,v.model,c.title,${fields}
    FROM reply_vote v JOIN conv_index c USING(user_name,generation,conv_id)
    WHERE ${where.join(' AND ')} ORDER BY v.id DESC LIMIT 21`);
  const rows = await readAccountState(args.length ? query.bind(...args) : query);
  if (id) return rows.length ? json({ok:true,item:rows[0]}) : json({ok:false,error:'评价已更新或撤销，请刷新列表'},404);
  return json({ok:true,items:rows.slice(0,20),next:rows.length>20 ? rows[19].id : null});
}
async function handleConvGet(request, env){
  const who = await convIdentity(request, env);
  if (who.error) return who.error;
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!CONV_ID_RE.test(id)) return json({ ok: false, error: '参数错误' }, 400);
  try { await migrateUserConversations(env, who.username, who.generation); } catch (e) {}
  let row;
  try { row = await readIndexRow(env.DB, who.username, who.generation, id); } catch (e) {
    return json({ ok: false, error: '读取历史失败，请重试' }, 503);
  }
  if (row && row.deleted) return json({ ok: false, deleted: true, error: '这个对话已被删除' }, 409);
  if (row && row.quarantined) return json({ ok: false, error: '这个对话暂时无法确认，请稍后重试' }, 503);
  // 没有本代际的 D1 索引时，不回退读取旧 KV 正文，避免同名新账号读到旧账号内容。
  if (!row || !row.body_key) return json({ ok: false, error: '对话不存在' }, 404);
  let raw;
  try {
    raw = await env.FEEDBACK_KV.get(row.body_key);
  } catch (e) {
    return json({ ok: false, error: '读取历史失败，请重试' }, 503);
  }
  if (raw == null) return json({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
  let messages;
  try { messages = JSON.parse(raw); } catch (e) {
    return json({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
  }
  if (!Array.isArray(messages)) return json({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
  // A ratings outage must not prevent users from reading their conversations.
  let votes;
  try { votes = await savedVotes(env.DB,who,id,messages); } catch {}
  return json({ ok: true, messages, votes, version: Number(row.version) || 0 });
}
async function handleConvSave(request, env){
  const who = await convIdentity(request, env);
  if (who.error) return who.error;
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: '格式错误' }, 400); }
  const kv = env.FEEDBACK_KV;
  let id = String(body.id || '');
  if (!CONV_ID_RE.test(id)) id = convId();
  const messages = cleanMessages(body.messages);
  if (!messages.length) return json({ ok: true, id });
  let title = String(body.title || '').slice(0,30);
  if (!title) {
    const firstUser = messages.find(function(m){ return m.role === 'user'; });
    if (firstUser) {
      const t = Array.isArray(firstUser.content) ? (firstUser.content.find(function(p){return p.type==='text';})||{}).text : firstUser.content;
      title = String(t||'新对话').replace(/\n/g,' ').slice(0,20) || '新对话';
    } else title = '新对话';
  }
  const saved = JSON.stringify(messages);
  if (new TextEncoder().encode(saved).byteLength > 24 * 1024 * 1024)
    return json({ ok: false, error: '对话太长，无法云端保存，请开启新对话' }, 413);
  const gone = () => json({ ok: false, deleted: true, error: '这个对话已被删除' }, 409);
  const unavailable = () => json({ ok: false, error: '云端保存暂时失败，请重试' }, 503);
  const uncertain = () => json({ ok: false, uncertain: true, error: '无法确认是否已保存，请重试' }, 503);
  try { await migrateUserConversations(env, who.username, who.generation); } catch (e) {}

  let row;
  try { row = await readIndexRow(env.DB, who.username, who.generation, id); } catch (e) { return unavailable(); }
  const saveId = typeof body.saveId === 'string' ? body.saveId.slice(0, 80) : '';
  const saveHash = await sha256(saved);
  if (row && saveId && row.last_save_id === saveId && !row.deleted) {
    // 幂等重试不走提交 SQL。鉴权之后若代际已退役，这里仍要拒绝，不能回成功。
    try {
      if (await isGenerationRetired(env.DB, who.username, who.generation)) {
        return json({ ok: false, error: '未登录' }, 401);
      }
    } catch (e) {
      return json({ ok: false, error: '登录状态暂时无法确认，请重试' }, 503);
    }
    if (row.last_save_hash && row.last_save_hash === saveHash) {
      return json({ ok: true, id, title: row.title, version: row.version });
    }
    if (!row.last_save_hash && row.body_key) {
      try {
        const prev = await kv.get(row.body_key);
        if (prev != null && await sha256(prev) === saveHash) {
          return json({ ok: true, id, title: row.title, version: row.version });
        }
      } catch (e) { return unavailable(); }
    }
    return json({ ok: false, stale: true, version: row.version, error: '这次保存和上次不是同一份内容' }, 409);
  }
  if (row && row.deleted) return gone();
  if (row && row.quarantined) return unavailable();
  if (!row || Number(row.version) === 0) {
    let legacyDeleted = false;
    try {
      const claimRes = await env.DB.prepare(`SELECT generation FROM conv_legacy_claim WHERE user_name = ?`).bind(who.username).all();
      const claim = ((claimRes && claimRes.results) || [])[0];
      const ownsLegacy = !claim || generationsEquivalent(claim.generation, who.generation);
      if (ownsLegacy) {
        const marker = await kv.get(convDelKey(who.username, id));
        legacyDeleted = !!marker;
      }
    } catch (e) {
      return unavailable();
    }
    if (legacyDeleted) {
      try {
        await env.DB.prepare(`INSERT INTO conv_index
          (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key)
          VALUES (?, ?, ?, '新对话', ?, 0, 1, 0, 0, NULL)
          ON CONFLICT(user_name, generation, conv_id) DO UPDATE SET deleted = 1`)
          .bind(who.username, who.generation, id, Date.now()).run();
      } catch (e) { return unavailable(); }
      return gone();
    }
    // 汇总里有这个 id，但旧正文已经不在：旧删除删掉了正文，标记又过期了。保存不能把它复活。
    // 正文读失败则 503，不把读失败当成没有正文。
    let inSummary = false;
    try {
      const summaryRaw = await kv.get('convs_' + who.username);
      const summary = summaryRaw ? JSON.parse(summaryRaw) : [];
      inSummary = Array.isArray(summary) && summary.some(function (c) { return c && c.id === id; });
    } catch (e) {
      return unavailable();
    }
    if (inSummary) {
      let legacyBody;
      try {
        legacyBody = await kv.get('conv_' + who.username + '_' + id);
      } catch (e) {
        return unavailable();
      }
      if (legacyBody == null) {
        // 正文暂时读不到时不写永久墓碑，让客户端重试。
        return unavailable();
      }
    }
  }

  const currentVersion = row ? Number(row.version) || 0 : 0;
  const hasBase = body.baseVersion !== undefined && body.baseVersion !== null && body.baseVersion !== '';
  let baseVersion;
  if (!hasBase) {
    // 旧客户端不带版本时，不能拿服务器当前版本去覆盖。只有还没有版本的新对话允许按 0 创建。
    if (currentVersion > 0) {
      return json({ ok: false, stale: true, version: currentVersion, error: '这个对话已有更新的保存' }, 409);
    }
    baseVersion = 0;
  } else {
    baseVersion = Number(body.baseVersion);
  }
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) return json({ ok: false, error: '参数错误' }, 400);
  if (currentVersion === 0 && baseVersion !== 0) {
    return json({ ok: false, stale: true, version: 0, error: '新对话只能从版本 0 开始保存' }, 409);
  }
  if (row && baseVersion !== currentVersion) {
    return json({ ok: false, stale: true, version: currentVersion, error: '这个对话已有更新的保存' }, 409);
  }

  const thinkLabel = String(body.think || (row && row.think) || '').slice(0, 20);
  const webFlag = !!(body.web || (row && row.web));
  const nextVersion = currentVersion + 1;
  const bodyKey = convBodyKey(who.username, who.generation, id);
  // 先登记回收，避免 KV 写成功后 D1 登记失败留下永久孤儿。
  try {
    await env.DB.prepare(`INSERT OR IGNORE INTO conv_body_gc (body_key, created_at, reason) VALUES (?, ?, ?)`).bind(bodyKey, Date.now(), 'pending-save').run();
  } catch (e) {
    return unavailable();
  }
  try {
    await kv.put(bodyKey, saved);
  } catch (e) {
    return unavailable();
  }

  const now = Date.now();
  let committed = false;
  try {
    const saveAliases = generationAliases(who.generation);
    const saveInPh = saveAliases.map(function () { return '?'; }).join(',');
    const saveStmt = env.DB.prepare(`INSERT INTO conv_index
      (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key, think, web, last_save_id, last_save_hash)
      SELECT ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${saveInPh})
      )
      ON CONFLICT(user_name, generation, conv_id) DO UPDATE SET
        title = excluded.title,
        updated_at = excluded.updated_at,
        version = excluded.version,
        body_key = excluded.body_key,
        think = excluded.think,
        web = excluded.web,
        last_save_id = excluded.last_save_id,
        last_save_hash = excluded.last_save_hash,
        quarantined = 0
      WHERE conv_index.deleted = 0 AND conv_index.quarantined = 0 AND conv_index.version = ?
        AND NOT EXISTS (
          SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${saveInPh})
        )`);
    const res = await saveStmt.bind.apply(saveStmt, [
      who.username, who.generation, id, title, now, nextVersion, bodyKey, thinkLabel, webFlag ? 1 : 0, saveId || null, saveHash,
      who.username
    ].concat(saveAliases).concat([
      baseVersion, who.username
    ]).concat(saveAliases)).run();
    committed = !!(res && res.meta && res.meta.changes === 1);
  } catch (e) {
    await noteOrphanBody(env.DB, bodyKey, 'index-uncertain');
    return uncertain();
  }
  if (!committed) {
    await noteOrphanBody(env.DB, bodyKey, 'index-rejected');
    let again = null;
    try { again = await readIndexRow(env.DB, who.username, who.generation, id); } catch (e) { return uncertain(); }
    if (again && again.deleted) return gone();
    if (again && saveId && again.last_save_id === saveId && again.last_save_hash && again.last_save_hash === saveHash) {
      return json({ ok: true, id, title: again.title, version: again.version });
    }
    return json({ ok: false, stale: true, version: again ? again.version : 0, error: '这个对话已有更新的保存' }, 409);
  }
  // 提交之后如果删除已经把这条标成已删除，不能把回收登记撤掉，也不能对客户端说保存成功。
  let live = null;
  try { live = await readIndexRow(env.DB, who.username, who.generation, id); } catch (e) {
    await noteOrphanBody(env.DB, bodyKey, 'index-uncertain');
    return uncertain();
  }
  const stillLive = !!(live && !live.deleted && live.body_key === bodyKey);
  if (stillLive) {
    try {
      await env.DB.prepare(`DELETE FROM conv_body_gc WHERE body_key = ?
        AND EXISTS (
          SELECT 1 FROM conv_index
          WHERE body_key = ? AND deleted = 0
        )`).bind(bodyKey, bodyKey).run();
    } catch (e) {}
  } else {
    await noteOrphanBody(env.DB, bodyKey, 'deleted-after-save');
  }
  if (row && row.body_key && row.body_key !== bodyKey && /^(convb_|conv_|hist_)/.test(String(row.body_key))) {
    await noteOrphanBody(env.DB, row.body_key, 'superseded');
  }
  if (!stillLive) {
    if (live && live.deleted) return gone();
    return uncertain();
  }
  try { live = await readIndexRow(env.DB, who.username, who.generation, id); } catch (e) { return uncertain(); }
  if (!live || live.deleted || live.body_key !== bodyKey) {
    await noteOrphanBody(env.DB, bodyKey, 'deleted-after-save');
    if (live && live.deleted) return gone();
    return uncertain();
  }
  try { await applyConvRetention(env.DB, who.username, who.generation); } catch (e) {}
  try { await sweepConvBodyGc(env); } catch (e) {}
  return json({ ok: true, id, title, version: nextVersion });
}
async function handleConvDelete(request, env){
  const who = await convIdentity(request, env);
  if (who.error) return who.error;
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!CONV_ID_RE.test(id)) return json({ ok: false, error: '参数错误' }, 400);
  try {
    const delAliases = generationAliases(who.generation);
    const delInPh = delAliases.map(function () { return '?'; }).join(',');
    const delStmt = env.DB.prepare(`INSERT INTO conv_index
      (user_name, generation, conv_id, title, updated_at, version, deleted, overflow, quarantined, body_key)
      SELECT ?, ?, ?, '新对话', ?, 0, 1, 0, 0, NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${delInPh})
      )
      ON CONFLICT(user_name, generation, conv_id) DO UPDATE SET deleted = 1
      WHERE NOT EXISTS (
        SELECT 1 FROM conv_retired_generation WHERE user_name = ? AND generation IN (${delInPh})
      )`);
    const delRes = await delStmt.bind.apply(delStmt, [
      who.username, who.generation, id, Date.now(), who.username
    ].concat(delAliases).concat([who.username]).concat(delAliases)).run();
    if (!(delRes && delRes.meta && delRes.meta.changes === 1)) {
      if (await isGenerationRetired(env.DB, who.username, who.generation)) {
        return json({ ok: false, error: '未登录' }, 401);
      }
    }
  } catch (e) {
    return json({ ok: false, error: '删除失败，请重试' }, 503);
  }
  // 旧删除标记不设过期，回滚到旧代码时也不会因为标记过期而复活。写失败不影响已经提交的 D1 墓碑。
  try { await env.FEEDBACK_KV.put(convDelKey(who.username, id), '1'); } catch (e) {}
  try {
    const row = await readIndexRow(env.DB, who.username, who.generation, id);
    const keys = new Set();
    if (row && row.body_key) keys.add(row.body_key);
    keys.add('conv_' + who.username + '_' + id);
    for (const key of keys) {
      await env.DB.prepare(`INSERT OR IGNORE INTO conv_body_gc (body_key, created_at, reason) VALUES (?, ?, ?)`).bind(key, Date.now(), 'deleted').run();
    }
  } catch (e) {
    return json({ ok: false, error: '对话已标记删除，但正文回收没有登记，请重试' }, 503);
  }
  return json({ ok: true });
}

// ---------- 后台管理 ----------
// 后台鉴权：DeepSeek 后台接口只认登录 Cookie（写操作还要求同源）；
// 小游戏后台（tp0k/zhijia/brake）：智驾后台页面在 zhijiamoniqi.pages.dev 上跨站带 ?key= 调用，所以仍接受 ?key=，
// 但先经过 gameAdminGate()（来源白名单 + 输错锁定），这里只做比对；也接受 DeepSeek 后台的登录 Cookie
const GAME_ADMIN_RE = /^\/api\/admin\/(tp0k|zhijia|brake)\//;
// 小游戏后台密钥可以放在请求头 X-Admin-Key（推荐：不进地址栏、访问日志和 Referer），也兼容旧的 ?key=；两者都有时以请求头为准
const GAME_ADMIN_HEADER = 'X-Admin-Key';
function gameAdminKeyOf(request, url) {
  const h = request.headers.get(GAME_ADMIN_HEADER);
  if (h !== null && h.trim() !== '') return h;
  return url.searchParams.get('key');
}
// 小游戏后台密钥：设置了 GAME_ADMIN_KEY 就用它（和主密码分开），没设置时沿用 FEEDBACK_ADMIN_KEY
function gameAdminSecret(env) {
  return String((env && (env.GAME_ADMIN_KEY || env.FEEDBACK_ADMIN_KEY)) || '').trim();
}
async function adminAuth(request, env){
  const key = (env.FEEDBACK_ADMIN_KEY || '').trim();
  if (!key) return false;
  const url = new URL(request.url);
  if (GAME_ADMIN_RE.test(url.pathname)) {
    const q = gameAdminKeyOf(request, url);
    const gk = gameAdminSecret(env);
    if (q !== null && gk && safeEqual(q.trim(), gk)) return true;
    return await isAdminCookie(request, env);
  }
  if (!(await isAdminCookie(request, env))) return false;
  if (request.method !== 'GET' && request.method !== 'HEAD' && !adminSameOrigin(request)) return false;
  return true;
}
// DeepSeek 官网价（空闲时段，元/百万 tokens；search 为元/千次成功请求）。高峰时段（北京时间工作日 9-12、14-18 点）按 peak_mult 倍
const DEFAULT_PRICING = { flash_hit: 0.02, flash_miss: 1, flash_out: 4, pro_hit: 0.15, pro_miss: 4.5, pro_out: 13.5, peak_mult: 2, search: 5 };
const PRICING_KEYS = Object.keys(DEFAULT_PRICING);
async function getPricing(env,strict=false){
  const pr = Object.assign({}, DEFAULT_PRICING);
  try {
    const v = await env.FEEDBACK_KV.get('pricing2');
    if (v) {
      const o = JSON.parse(v);
      for (const k of PRICING_KEYS) { const n = Number(o[k]); if (isFinite(n) && n >= 0) pr[k] = n; }
      if (Array.isArray(o.holidays)) pr.holidays = parseHolidays(o.holidays.join(','));
    }
  } catch(e){ if (strict) throw e; }
  if (!pr.holidays) pr.holidays = [];
  return pr;
}
function parseHolidaysEx(str){
  const ok = [], bad = [];
  for (const t0 of String(str || '').split(/[\s,，、;；]+/)) {
    const t = t0.trim();
    if (!t) continue;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
    let d = '';
    if (m) {
      d = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
      const real = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10);
      if (real !== d) d = '';
    }
    if (!d) { if (bad.indexOf(t) < 0) bad.push(t.slice(0, 20)); continue; }
    if (ok.indexOf(d) < 0) ok.push(d);
  }
  return { ok: ok.sort().slice(-200), bad: bad.slice(0, 20) };
}
function parseHolidays(str){ return parseHolidaysEx(str).ok; }
// 北京时间工作日 9:00-12:00、14:00-18:00 为高峰；holidays 里的日期（YYYY-MM-DD）按空闲
function isPeakTime(ms, holidays){
  const d = new Date(ms + 8 * 3600 * 1000);
  const wd = d.getUTCDay(), h = d.getUTCHours();
  if (wd === 0 || wd === 6) return false;
  if (holidays && holidays.length && holidays.indexOf(d.toISOString().slice(0, 10)) >= 0) return false;
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}
// 桌宠与用量记账共用 isPeakTime，包括后台配置的节假日。
async function handlePricingPeriod(env, includeRates = false) {
  const pricing = await getPricing(env);
  const { holidays } = pricing;
  const serverTime = Date.now();
  const peak = isPeakTime(serverTime, holidays);
  const hour = 3600000;
  let nextChangeAt = serverTime - serverTime % hour + hour;
  while (isPeakTime(nextChangeAt, holidays) === peak) nextChangeAt += hour;
  const data = { period: peak ? 'peak' : 'valley', serverTime, nextChangeAt };
  if (includeRates) {
    // Publish only the rates shown in the tour. Search is priced per successful request here.
    const { flash_hit, flash_miss, flash_out, pro_hit, pro_miss, pro_out, peak_mult, search } = pricing;
    data.rates = { flash_hit, flash_miss, flash_out, pro_hit, pro_miss, pro_out,
      peak_mult: peak_mult || 1, search: search / 1000 };
  }
  const response = json(data);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
// 模型名 → 计价档位。新模型名请加到这里；表里没有的按名字里是否含 pro 兜底
const MODEL_TIER = { 'deepseek-v4-pro': 'pro', 'deepseek-pro': 'pro', 'deepseek-v4-flash': 'flash', 'deepseek-flash': 'flash' };
function modelTier(model){
  const m = String(model || '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MODEL_TIER, m)) return MODEL_TIER[m];
  return /pro/.test(m) ? 'pro' : 'flash';
}
function num0(v){ v = Number(v); return isFinite(v) && v > 0 ? v : 0; }
// 返回 { cost, est, search }：v2 记录精确按缓存/时段计；改版前的旧记录按空闲未命中价估算（est=true）
function calcCost(tok, pricing){
  let cost = 0, est = false, search = 0;
  if (!tok || typeof tok !== 'object') return { cost: 0, est: false, search: 0 };
  const v2 = tok.v2;
  const oldTok = function(tier, p, c){
    p = num0(p); c = num0(c);
    if (p || c) est = true;
    return (p / 1e6) * pricing[tier + '_miss'] + (c / 1e6) * pricing[tier + '_out'];
  };
  if (v2 && typeof v2 === 'object') {
    // 新记录的金额在记账时已按当时价格算好（c6 = 百万分之一元，整数），改价不影响历史
    cost += num0(v2.c6) / 1e6;
    if (num0(v2.e6) > 0) est = true;
    search = num0(v2.search);
    const base = v2.base || {};
    for (const tier of ['flash', 'pro']) { const b = base[tier] || {}; cost += oldTok(tier, b.p, b.c); }
    return { cost, est, search };
  }
  // 纯旧格式
  const ms = tok.models || {};
  for (const name in ms) { const m = ms[name] || {}; cost += oldTok(modelTier(name), m.p, m.c); }
  const leg = tok.models ? (tok.legacy || {}) : tok;
  cost += oldTok('flash', leg.p, leg.c);
  return { cost, est, search: 0 };
}
// 记一笔用量（usage 为 DeepSeek 返回的 usage；searched 为本次是否成功调用了联网搜索）
function usageCost6(tier, hit, miss, out, peak, pricing){
  const m = peak ? (num0(pricing.peak_mult) || 1) : 1;
  // 元/百万 tokens 等于微元/token。官方单价转为百分之一微元，合计后只取整一次。
  const rates = [pricing[tier + '_hit'], pricing[tier + '_miss'], pricing[tier + '_out']];
  const units = rates.map(rate => Math.round(rate * 100));
  if (rates.every((rate, i) => units[i] / 100 === rate) && Number.isSafeInteger(m)) {
    const total = (hit * units[0] + miss * units[1] + out * units[2]) * m;
    if (Number.isSafeInteger(total)) return Math.round(total / 100);
  }
  // 保留后台自定义的更细单价及非整数倍率。
  return Math.round((hit * rates[0] + miss * rates[1] + out * rates[2]) * m);
}
function chatUsageCharge(model, usage, searched, pricing, now){
  const tier = modelTier(model);
  const peak = isPeakTime(now, pricing.holidays);
  let costMicros = searched ? Math.round(num0(pricing.search) / 1000 * 1e6) : 0;
  let inputTokens = 0, outputTokens = 0, hit = 0, miss = 0;
  if (usage) {
    inputTokens = num0(usage.prompt_tokens);
    outputTokens = num0(usage.completion_tokens);
    hit = usage.prompt_cache_hit_tokens != null ? num0(usage.prompt_cache_hit_tokens)
        : num0(usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens);
    miss = usage.prompt_cache_miss_tokens != null ? num0(usage.prompt_cache_miss_tokens) : Math.max(0, inputTokens - hit);
    costMicros += usageCost6(tier, hit, miss, outputTokens, peak, pricing);
  }
  return { costMicros, inputTokens, outputTokens, tier, peak, hit, miss };
}
// 转正过的预记账编号表（编号 → 当时入账的估算金额），只留最近 300 条
// pp：按真实 usage 记过账的预记账编号（编号 → 当时的估算），删号时这笔估算已并入合计的，并账时扣掉
function stPut(obj, key, c6, field){
  field = field || 'st';
  const st = obj[field] && typeof obj[field] === 'object' ? obj[field] : {};
  const now = Date.now();
  st[key] = { c: c6, t: now };
  // Keep promoted weekly estimates until replaced. The old 300-entry
  // buffer alone cannot prove whether a late receipt was already charged.
  for (const k of Object.keys(st)) {
    const v = st[k];
    if (v?.started && field==='st') continue;
    if (v && typeof v==='object' && now-num0(v.t) > (PEND_TTL+86400)*1000) delete st[k];
  }
  const ks = Object.keys(st).filter(k=>!st[k]?.started);
  if (field === 'st' && ks.length > 300) for (const k of ks.slice(0, ks.length - 300)) delete st[k];
  obj[field] = st;
}
function stVal(v){ return v && typeof v === 'object' ? num0(v.c) : num0(v); }
function billingGeneration(g) { return isLegacyGenerationAlias(g) ? 'legacy' : g; }
function retirementId(user,g) { return 'adel_'+user+'_'+billingGeneration(g); }
function micros6(value) {
  if (!Number.isSafeInteger(value) || value<0) throw Error('Invalid billing amount');
  return value;
}
function checkReceiptOwner(user,g,key) {
  if (!/^[a-z]{1,8}$/.test(user) || !/^[a-zA-Z0-9-]{1,100}$/.test(g) ||
      !key.startsWith('pend_'+user+'_') || key.length<=user.length+6 || key.length>512)
    throw Error('Invalid deleted receipt owner');
}

// cost_deleted is an immutable pre-upgrade snapshot. Only the singleton in D1
// changes. The primary key and the two triggers serialize the receipt and the
// signed change to the total in the same SQLite statement.
const DELETED_LEDGER = [
  `CREATE TABLE IF NOT EXISTS deleted_total(
    id INTEGER PRIMARY KEY CHECK(id=1), base_c6 INTEGER NOT NULL, base_n INTEGER NOT NULL,
    c6 INTEGER NOT NULL CHECK(typeof(c6)='integer' AND c6 BETWEEN 0 AND 9007199254740991),
    n INTEGER NOT NULL CHECK(typeof(n)='integer' AND n BETWEEN 0 AND 9007199254740991))`,
  `CREATE TABLE IF NOT EXISTS deleted_entry(
    receipt TEXT PRIMARY KEY, username TEXT NOT NULL, generation TEXT NOT NULL,
    source TEXT NOT NULL, started INTEGER NOT NULL,
    estimate INTEGER NOT NULL CHECK(typeof(estimate)='integer' AND estimate BETWEEN 0 AND 9007199254740991),
    actual INTEGER CHECK(actual IS NULL OR (typeof(actual)='integer' AND actual BETWEEN 0 AND 9007199254740991)),
    included INTEGER NOT NULL CHECK(typeof(included)='integer' AND included BETWEEN 0 AND 9007199254740991),
    n INTEGER NOT NULL DEFAULT 0 CHECK(n IN (0,1)), revision TEXT)`,
  `CREATE TRIGGER IF NOT EXISTS deleted_retire_guard BEFORE INSERT ON deleted_entry
    WHEN NEW.source='retire' AND EXISTS(
      SELECT 1 FROM weekly_writer WHERE account IN (NEW.username||'/'||NEW.generation,
        NEW.username||'/'||CASE WHEN NEW.generation='legacy' THEN 'g0' ELSE NEW.generation END)
        AND (revision IS NOT NEW.revision OR (inflight IS NOT NULL AND (expires>NEW.started
          OR EXISTS(SELECT 1 FROM weekly_job WHERE receipt=weekly_writer.inflight AND due IS NOT NULL)))))
    BEGIN SELECT RAISE(ABORT,'unconfirmed retirement snapshot'); END`,
  `CREATE TRIGGER IF NOT EXISTS deleted_reservation_guard BEFORE INSERT ON deleted_entry
    WHEN NEW.source='pending' AND NEW.receipt GLOB 'pend_*_w-*' AND NOT EXISTS(
      SELECT 1 FROM weekly_job j JOIN chat_weekly_receipt w ON w.user_name=j.username
        AND w.generation=j.generation AND w.started=j.started AND w.receipt=j.receipt
      WHERE j.receipt=NEW.receipt AND j.username=NEW.username AND j.started=NEW.started
        AND (j.generation=NEW.generation OR (j.generation='g0' AND NEW.generation='legacy'))
        AND j.applied=0 AND j.promoted IS NULL
        AND coalesce(json_extract(j.payload,'$.estimate'),w.micros)=NEW.estimate)
    BEGIN SELECT RAISE(ABORT,'unverified pending amount'); END`,
  `CREATE TRIGGER IF NOT EXISTS deleted_book AFTER INSERT ON deleted_entry
    WHEN NEW.n<>0 OR coalesce(NEW.actual,NEW.estimate)<>NEW.included BEGIN
    UPDATE deleted_total SET c6=c6+(coalesce(NEW.actual,NEW.estimate)-NEW.included), n=n+NEW.n WHERE id=1;
    SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing deleted total') END;
  END`,
  `CREATE TRIGGER IF NOT EXISTS deleted_replace AFTER UPDATE OF actual ON deleted_entry
    WHEN NEW.actual IS NOT OLD.actual BEGIN
      SELECT CASE WHEN OLD.actual IS NOT NULL OR NEW.actual IS NULL OR OLD.source='prior'
        THEN RAISE(ABORT,'conflicting deleted actual') END;
      UPDATE deleted_total SET c6=c6+(NEW.actual-OLD.estimate) WHERE id=1;
      SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing deleted total') END;
    END`
];

async function historicalDeleted(kv) {
  const raw=await kv.get('cost_deleted');
  if (raw==null) return {c6:0,n:0};
  const d=JSON.parse(raw);
  if (!Object.hasOwn(d,'n')) d.n=0;
  micros6(d.c6); micros6(d.n);
  for (const k of ['st','pp']) if (k in d && (!d[k] || typeof d[k]!=='object' || Array.isArray(d[k])))
    throw Error('Invalid historical deleted ledger');
  return d;
}
async function ensureDeletedTotal(env, base) {
  const db=env.DB;
  const {results:[row]}=await db.prepare('SELECT * FROM deleted_total WHERE id=1').run();
  if (row && !base) return row;
  base ||= await historicalDeleted(env.FEEDBACK_KV);
  if (!row) {
    const insert=await db.prepare(`INSERT INTO deleted_total VALUES(1,?1,?2,?1,?2)
      ON CONFLICT(id) DO NOTHING`).bind(base.c6,base.n).run();
    if (insert.meta.changes) return {c6:base.c6,n:base.n};
  }
  const total=row || (await db.prepare('SELECT * FROM deleted_total WHERE id=1').run()).results[0];
  if (total.base_c6!==base.c6 || total.base_n!==base.n) throw Error('Historical deleted ledger changed');
  return total;
}

// An old p marker proves that the reservation was folded at deletion. s alone
// does not identify an amount or distinguish an actual from a promotion.
function legacyIncluded(base, marker, id, estimate, actual, promoted) {
  if (!marker || marker.v===2 || !Array.isArray(marker.p) || !Array.isArray(marker.s ?? []))
    throw Error('Missing retirement evidence');
  const pending=marker.p.includes(id), settled=marker.s?.includes(id);
  const st=base.st?.[id], pp=base.pp?.[id];
  if (pp!=null) {
    if (pending || st!=null || !settled || actual==null || micros6(pp.c)!==actual)
      throw Error('Unverified historical actual');
    return actual;
  }
  if (st!=null) {
    if (pending || estimate>base.c6 || micros6(typeof st==='object'?st.c:st)!==estimate) throw Error('Historical estimate mismatch');
    return estimate;
  }
  if (pending && !settled && estimate<=base.c6) return estimate;
  if (pending) throw Error('Unverified historical reservation');
  if (settled && promoted===estimate && estimate<=base.c6) return estimate;
  if (settled || promoted!=null) throw Error('Unverified historical charge');
  return 0;
}

async function bookDeleted(env,user,opts,marker) {
  const id=opts.pendKey || opts.settleKey, g=billingGeneration(opts.gen);
  checkReceiptOwner(user,g,id);
  const actual=opts.pendKey ? micros6(opts.charge.costMicros) : null;
  const estimate=micros6(opts.pendKey ? opts.pendC6 : opts.extra6);
  const started=micros6(opts.started);
  let included=0, source='late';
  if (!opts.retired) {
    const base=await historicalDeleted(env.FEEDBACK_KV);
    included=legacyIncluded(base,marker,id,estimate,actual,opts.promoted);
    await ensureDeletedTotal(env,base);
    source='legacy';
  }
  // A replacement uses only the stored estimate. A stale lease, changed owner,
  // different reservation or conflicting actual must not acknowledge the job.
  const result=await env.DB.prepare(`INSERT INTO deleted_entry
      (receipt,username,generation,source,started,estimate,actual,included)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(
      SELECT 1 FROM weekly_writer WHERE account=? AND holder=? AND expires>? AND inflight=?)
    ON CONFLICT(receipt) DO UPDATE SET actual=coalesce(deleted_entry.actual,excluded.actual)
    WHERE username=excluded.username AND generation=excluded.generation AND started=excluded.started
      AND estimate=excluded.estimate AND source<>'prior'
      AND (actual IS NULL OR actual=excluded.actual)`)
    .bind(id,user,g,source,started,estimate,actual,included,opts.account,opts.holder,Date.now(),id).run();
  return result.meta.changes>0;
}
// 账号代号：同名用户删了再注册，代号不同，旧对话的费用不会记到新账号头上（旧账号没有代号，统一当 g0）
function newGen(){ return 'g' + crypto.randomUUID().replaceAll('-', ''); }
function genOf(raw){ try { const u = typeof raw === 'string' ? JSON.parse(raw) : raw; return (u && u.g) || 'g0'; } catch(e){ return 'g0'; } }
const PEND_TTL = 30 * 24 * 3600;      // 预记账最长保留 30 天
const PEND_SETTLE_MS = 3600 * 1000;    // 超过 1 小时还没结掉的预记账，按估算正式入账（在后台点「对账」时做）
// 记一笔用量：usage 为 DeepSeek 返回的 usage；searched 为本次是否成功调用了联网搜索；now 为请求开始时间（判断高峰）。
// opts.gen：发起对话时账号的代号（读不到就不传，不做已删判断）；opts.pendKey/pendC6：这次的预记账；
// opts.extra6 + opts.settleKey：预记账转正（按估算入账，编号记进 st，同一编号只入一次）。写成功返回 true
async function recordUsage(env, uname, model, usage, searched, pricing, now, opts){
  const kv=env.FEEDBACK_KV;
  if (!kv || !uname) return false;
  opts = opts || {};
  pricing = pricing || DEFAULT_PRICING;
  now = now || Date.now();
  const { costMicros, inputTokens: pt, outputTokens: ct, tier, peak, hit, miss } = opts.charge || chatUsageCharge(model, usage, searched, pricing, now);
  let delta = micros6((opts.extra6 ?? 0) + micros6(costMicros));
  if (opts.retired) return bookDeleted(env,uname,opts);
  const ur=await kv.get('user_'+uname);
  const mk=await kv.get('udel_'+uname+'_'+opts.gen);
  const marker=mk && JSON.parse(mk);
  if (marker && marker.v!==2) {
    const {results:[proof]}=await env.DB.prepare('SELECT 1 FROM deleted_entry WHERE receipt=?')
      .bind(opts.pendKey || opts.settleKey).run();
    return bookDeleted(env,uname,{...opts,retired:!!proof},marker);
  }
  // A staged v2 KV marker has no effect until D1 commits the retirement.
  if (opts.tombstone || !ur || !generationsEquivalent(genOf(ur),opts.gen)) return false;
  let o = null;
  const v = await kv.get('tokens_' + uname);
  o = v == null ? {} : JSON.parse(v);
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  if (opts.revision && o.weeklyRevision !== opts.revision && o.weeklyPrevious !== opts.revision) return false;
  if (o.g && !generationsEquivalent(o.g,opts.gen)) return false;
  if (opts.pendKey && o.v2?.pp?.[opts.pendKey] != null) {
    const prior = o.v2.pp[opts.pendKey];
    if (prior.actual !== costMicros || prior.started !== now) throw Error('Conflicting KV receipt');
    opts.written = o.weeklyRevision;
    return true;
  }
  if (opts.settleKey) {
    if (o.v2?.pp?.[opts.settleKey]!=null) return false;
    const prior=o.v2?.st?.[opts.settleKey];
    if (prior!=null) {
      if (stVal(prior)!==opts.extra6 || (prior.started && prior.started!==now)) return false;
      opts.written=o.weeklyRevision;
      return true;
    }
  }
  // 迟到的真实记账：只认 st 里明确记下的转正编号，扣掉当时的估算
  let adj = 0;
  if (opts.pendKey && o.v2 && o.v2.st && o.v2.st[opts.pendKey] != null) { adj = stVal(o.v2.st[opts.pendKey]); delete o.v2.st[opts.pendKey]; delta -= adj; }
  if (!o.models && o.v2) o.models = {};
  if (!o.models) {
    const leg = (typeof o.p === 'number') ? { p: o.p || 0, c: o.c || 0, t: o.t || 0 } : { p: 0, c: 0, t: 0 };
    o = { models: {}, legacy: leg };
  }
  if (opts.gen) o.g = opts.gen;
  if (!o.v2) {
    // 第一次按新算法记账：把之前的总量冻结为旧记录（按 flash/pro 归类）
    const base = { flash: { p: 0, c: 0 }, pro: { p: 0, c: 0 } };
    for (const name in o.models) { const m = o.models[name] || {}; const b = base[modelTier(name)]; b.p += num0(m.p); b.c += num0(m.c); }
    base.flash.p += num0(o.legacy && o.legacy.p); base.flash.c += num0(o.legacy && o.legacy.c);
    o.v2 = { since: now, base: base, flash: {}, pro: {}, search: 0, c6: 0 };
  }
  if (searched) o.v2.search = num0(o.v2.search) + 1;
  o.v2.c6 = micros6(micros6(o.v2.c6 ?? 0) + delta);
  if (opts.extra6) o.v2.e6 = num0(o.v2.e6) + Math.round(num0(opts.extra6));
  if (adj) o.v2.e6 = Math.max(0, num0(o.v2.e6) - adj);
  if (opts.settleKey) stPut(o.v2, opts.settleKey, Math.round(num0(opts.extra6)));
  if (opts.pendKey) {
    stPut(o.v2, opts.pendKey, Math.round(num0(opts.pendC6)), 'pp');
    Object.assign(o.v2.pp[opts.pendKey],{actual:costMicros,started:now});
  }
  if (opts.started && opts.settleKey) o.v2.st[opts.settleKey].started = now;
  if (opts.nextRevision) {
    o.weeklyPrevious = o.weeklyRevision || null;
    o.weeklyRevision = opts.written = opts.nextRevision;
  }
  if (usage) {
    const slot = peak ? 'pk' : 'op';
    const b = o.v2[tier] || (o.v2[tier] = {});
    const x = b[slot] || (b[slot] = { hit: 0, miss: 0, out: 0, n: 0 });
    x.hit += hit; x.miss += miss; x.out += ct; x.n = (x.n || 0) + 1;
    const mm = o.models[model] || (o.models[model] = { p: 0, c: 0, t: 0 });
    mm.p += pt; mm.c += ct; mm.t += (pt + ct);
  }
  try { await kv.put('tokens_' + uname, JSON.stringify(o)); return true; } catch(e){ return false; }
}
// 进行中的对话预记账（pend_<用户>_<id>，金额、时间、代号放在 metadata）。拿到 usage 记账成功后删除；
// 没删掉的在用户列表里按估算显示；超过 1 小时的在「对账」时转正
async function listPending(kv, prefix, page){
  const out = [];
  const now = Date.now();
  const res=await kv.list({prefix,cursor:page.cursor,limit:page.limit || 32});
  if (!res.list_complete && (!res.cursor || res.cursor===page.cursor)) throw Error('Missing pending cursor');
  page.next=res.list_complete ? null : res.cursor;
  for (const k of res.keys) {
    if (!k.name.startsWith(prefix)) throw Error('Invalid pending key');
    let md = k.metadata || null;
    if (!md || md.c6 == null) { try { const v = await kv.get(k.name); if (v) md = JSON.parse(v); } catch(e){} }
    if (page?.strict && (!md || !Number.isSafeInteger(md.c6) || md.c6<0 || !md.g || (md.t!=null && (!Number.isSafeInteger(md.t) || md.t<0)))) throw Error('Invalid pending evidence');
    md = md || {};
    const t = num0(md.t);
    if (t && now - t > PEND_TTL * 1000 && !k.name.includes('_w-')) continue;
    const rest = k.name.slice(5); const i = rest.indexOf('_');
    out.push({ name: k.name, user: i > 0 ? rest.slice(0, i) : rest, c6: md.c6, t: t, g: md.g || '', m: md.m || '' });
  }
  return out;
}
// 预记账转正：按估算入账（账号还在记到账号上并标估算，已删进已删合计），编号记进 st 防重复，然后删掉
async function settlePending(env, x, pricing){
  const kv=env.FEEDBACK_KV;
  // Pre-upgrade KV keys can be leftovers of a split settlement. Never
  // promote an estimate over an actual, even when the actual was zero.
  const {results:[weekly]}=await env.DB.prepare(`SELECT generation,status,micros FROM chat_weekly_receipt
    WHERE user_name=? AND generation IN (?,?) AND started=? AND receipt=?`)
    .bind(x.user,x.g || 'legacy',isLegacyGenerationAlias(x.g)?'legacy':x.g,x.t,x.name).run();
  if (weekly && (weekly.status!=='pending' || weekly.micros!==x.c6)) return false;
  if (weekly) {
    const usage=JSON.parse(await kv.get('tokens_'+x.user) || 'null');
    if (usage?.v2?.pp?.[x.name]!=null) return false;
  }
  if (!x.g || !Number.isSafeInteger(x.c6) || x.c6<0) return false;
  const account=x.user+'/'+billingGeneration(x.g), holder=crypto.randomUUID();
  if (!await claimWriter(env.DB,account,holder,x.name,Date.now())) return false;
  try {
    const {results:[state]}=await env.DB.prepare(`SELECT revision,
      EXISTS(SELECT 1 FROM deleted_entry WHERE receipt IN (?,?)) AS retired,
      EXISTS(SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation IN (?,?)) AS tombstone
      FROM weekly_writer WHERE account=? AND holder=?`)
      .bind(retirementId(x.user,x.g),x.name,x.user,x.g,billingGeneration(x.g),account,holder).run();
    if (!state) return false;
    const opts={...state,account,holder,gen:x.g,started:x.t,extra6:x.c6,settleKey:x.name,nextRevision:holder};
    if (!await recordUsage(env,x.user,x.m || 'deepseek-v4-flash',null,false,pricing,x.t,opts)) return false;
    const ack=await env.DB.prepare(`UPDATE weekly_writer SET revision=coalesce(?,revision)
      WHERE account=? AND holder=? AND expires>?`).bind(opts.written || null,account,holder,Date.now()).run();
    if (!ack.meta.changes) return false;
    await kv.delete(x.name);
    return true;
  } finally {
    await env.DB.prepare('UPDATE weekly_writer SET expires=0,inflight=NULL WHERE account=? AND holder=?').bind(account,holder).run();
  }
}
// One durable job per reservation. The triggers make the weekly transition and
// its replay data atomic. Payload contains priced counters only, never prompts.
const WEEKLY_JOBS = [
  `CREATE TABLE IF NOT EXISTS weekly_job(
    receipt TEXT PRIMARY KEY, username TEXT NOT NULL, generation TEXT NOT NULL,
    started INTEGER NOT NULL, due INTEGER, payload TEXT, promoted INTEGER, applied INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS weekly_due ON weekly_job(due) WHERE due IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS weekly_writer(
    account TEXT PRIMARY KEY, holder TEXT, expires INTEGER, revision TEXT, inflight TEXT)`,
  `CREATE TRIGGER IF NOT EXISTS weekly_queue AFTER INSERT ON chat_weekly_receipt
    WHEN NEW.status='pending' AND NEW.receipt GLOB 'pend_*_w-*' BEGIN
      INSERT INTO weekly_job VALUES(NEW.receipt,NEW.user_name,NEW.generation,NEW.started,NEW.started+3600000,NULL,NULL,0);
    END`,
  `CREATE TRIGGER IF NOT EXISTS weekly_verify_price BEFORE UPDATE OF payload ON weekly_job
    WHEN NEW.payload IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM chat_weekly_receipt WHERE user_name=NEW.username AND generation=NEW.generation
        AND started=NEW.started AND receipt=NEW.receipt AND micros=json_extract(NEW.payload,'$.estimate'))
    BEGIN SELECT RAISE(ABORT,'weekly estimate conflict'); END`,
  `CREATE TRIGGER IF NOT EXISTS weekly_price AFTER UPDATE OF payload ON weekly_job
    WHEN NEW.payload IS NOT NULL BEGIN
      UPDATE chat_weekly_receipt SET micros=json_extract(NEW.payload,'$.charge.costMicros'),status='actual'
        WHERE user_name=NEW.username AND generation=NEW.generation AND started=NEW.started
          AND receipt=NEW.receipt AND status IN ('pending','estimated');
      SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'weekly receipt conflict') END;
    END`,
  `CREATE INDEX IF NOT EXISTS weekly_completed ON chat_weekly_receipt(started) WHERE status='actual'`
];

async function storeActual(db, key, payload) {
  const priced=JSON.parse(payload);
  micros6(priced.estimate);
  micros6(priced.charge.costMicros);
  const result = await db.prepare('UPDATE weekly_job SET payload=?,due=0 WHERE receipt=? AND payload IS NULL')
    .bind(payload,key).run();
  if (!result.meta.changes) {
    const {results:[existing]} = await db.prepare('SELECT payload FROM weekly_job WHERE receipt=?').bind(key).run();
    if (existing && existing.payload!==payload) throw Error('Conflicting weekly actual');
    return !!existing;
  }
  return true;
}

async function claimWriter(db,account,holder,key,now) {
  const claim = await db.prepare(`INSERT INTO weekly_writer(account,holder,expires,inflight) VALUES(?,?,?,?)
    ON CONFLICT(account) DO UPDATE SET holder=excluded.holder,expires=excluded.expires,inflight=excluded.inflight
    WHERE expires<=? AND (inflight IS NULL OR inflight=excluded.inflight
      OR NOT EXISTS(SELECT 1 FROM weekly_job WHERE receipt=weekly_writer.inflight AND due IS NOT NULL))`).bind(account,holder,now+60000,key,now).run();
  return claim.meta.changes>0;
}

// Local serialization avoids contention in one isolate. Across isolates a D1
// lease and a KV revision check defer a stale read instead of losing an update.
const writers = new Map();
async function projectWeekly(env,key,pricing) {
  const db = env.DB, kv = env.FEEDBACK_KV;
  const {results:[job]} = await db.prepare('SELECT * FROM weekly_job WHERE receipt=?').bind(key).run();
  if (!job) return true;
  const account = job.username + '/' + billingGeneration(job.generation);
  const prior = writers.get(account) || Promise.resolve();
  const task = prior.catch(()=>{}).then(async()=>{
    const holder = crypto.randomUUID(), now = Date.now();
    if (!await claimWriter(db,account,holder,key,now)) return false;
    let writing = false;
    try {
      const {results:[row]} = await db.prepare(`SELECT j.*,w.micros,w.status,l.revision,
          CASE WHEN r.generation IS NOT NULL THEN EXISTS(
            SELECT 1 FROM deleted_entry WHERE receipt IN (?,j.receipt)) ELSE 0 END AS retired,
          r.generation IS NOT NULL AS tombstone
        FROM weekly_job j
        JOIN chat_weekly_receipt w ON w.user_name=j.username AND w.generation=j.generation
          AND w.started=j.started AND w.receipt=j.receipt
        JOIN weekly_writer l ON l.account=? AND l.holder=?
        LEFT JOIN conv_retired_generation r ON r.user_name=j.username AND r.generation=j.generation
        WHERE j.receipt=?`).bind(retirementId(job.username,job.generation),account,holder,key).run();
      if (!row) return false;
      const priced = row.payload && JSON.parse(row.payload);
      if (!priced && (row.due == null || row.due>now)) return false;
      const gen = row.generation==='legacy' ? 'g0' : row.generation;
      const opts = {gen, account, holder, retired:row.retired, tombstone:row.tombstone, revision:row.revision, nextRevision:holder, started:row.started};
      if (priced) {
        if (row.status!=='actual' || row.micros!==priced.charge.costMicros) throw Error('Receipt conflict');
        Object.assign(opts,{pendKey:key,pendC6:priced.estimate,charge:priced.charge,promoted:row.promoted});
      } else {
        if (!['pending','estimated'].includes(row.status)) throw Error('Estimate conflict');
        Object.assign(opts,{settleKey:key,extra6:row.micros});
      }
      if (!row.applied) {
        writing = true;
        if (!await recordUsage(env,row.username,priced?.model || 'deepseek-v4-flash',
            priced?.hasUsage,priced?.searched,pricing,row.started,opts)) return false;
        // Keep the claim until both the revision and the durable applied bit
        // are acknowledged. Cleanup retries can then outlive KV marker expiry.
        const ack = await db.prepare(`UPDATE weekly_writer SET revision=coalesce(?,revision)
          WHERE account=? AND holder=? AND expires>?`).bind(opts.written || null,account,holder,Date.now()).run();
        if (!ack.meta.changes) return false;
        if (priced) {
          const applied=await db.prepare('UPDATE weekly_job SET applied=1 WHERE receipt=? AND payload=?').bind(key,row.payload).run();
          if (!applied.meta.changes) return false;
        }
        writing = false;
      }
      if (priced) {
        // Delete the pending KV key last. A failed delete is also replayable.
        await kv.delete(key);
        const removed=await db.prepare('DELETE FROM weekly_job WHERE receipt=? AND payload=? AND applied=1').bind(key,row.payload).run();
        if (!removed.meta.changes) return false;
      } else {
        // A real receipt racing this estimate stays queued and replaces it by delta.
        await db.prepare(`UPDATE chat_weekly_receipt SET status='estimated'
          WHERE user_name=? AND generation=? AND started=? AND receipt=? AND status='pending'`)
          .bind(row.username,row.generation,row.started,key).run();
        await kv.delete(key);
        await db.prepare('UPDATE weekly_job SET promoted=?,due=CASE WHEN payload IS NULL THEN NULL ELSE 0 END WHERE receipt=?')
          .bind(row.micros,key).run();
      }
      return true;
    } finally {
      await db.prepare(`UPDATE weekly_writer SET expires=0,inflight=?
        WHERE account=? AND holder=?`).bind(writing?key:null,account,holder).run();
    }
  });
  writers.set(account,task);
  try { return await task; } finally { if (writers.get(account)===task) writers.delete(account); }
}

async function finishWeekly(env,key,priced,pricing) {
  const payload = JSON.stringify(priced);
  try {
    if (!await storeActual(env.DB,key,payload)) return;
  } catch {
    // Separate immutable key: a slow initial pend_ put cannot erase actuals.
    await env.FEEDBACK_KV.put('weekly_actual_'+key,payload);
    console.error('Weekly settlement queued in KV');
    return;
  }
  if (!await projectWeekly(env,key,pricing)) console.error('Weekly settlement deferred');
}
async function recoverWeekly(env,pricing) {
  const kv=env.FEEDBACK_KV, db=env.DB;
  await ensureConvDb(db);
  let settled=0, deferred=0;
  let fallback={keys:[],list_complete:true};
  try { fallback=await kv.list({prefix:'weekly_actual_',limit:32}); }
  catch { deferred++; }
  for (const {name} of fallback.keys) {
    try {
      const payload=await kv.get(name);
      if (!payload) continue;
      const key=name.slice('weekly_actual_'.length);
      if (!await storeActual(db,key,payload)) {
        // A prior attempt may have committed and lost the KV delete response.
        // Do not erase an orphan fallback without corroborating evidence.
        const user=key.split('_')[1];
        const priced=JSON.parse(payload);
        const {results:[proof]}=await db.prepare(`SELECT 1 FROM deleted_entry
          WHERE receipt=? AND username=? AND actual=? AND estimate=? AND started>0`)
          .bind(key,user,priced.charge.costMicros,priced.estimate).run();
        if (proof) { await kv.delete(name); continue; }
        const ledger=JSON.parse(await kv.get('tokens_'+user) || 'null');
        const pp=ledger?.v2?.pp?.[key];
        if (pp?.actual!==JSON.parse(payload).charge.costMicros) { deferred++; continue; }
        const {results:[found]}=await db.prepare(`SELECT 1 FROM chat_weekly_receipt WHERE user_name=?
          AND generation=? AND started=? AND receipt=? AND status='actual' AND micros=?`)
          .bind(user,ledger.g==='g0'?'legacy':ledger.g,pp.started,key,pp.actual).run();
        if (!found) { deferred++; continue; }
      }
      await kv.delete(name);
    } catch { deferred++; }
  }
  const now=Date.now();
  const {results}=await db.prepare('SELECT receipt,payload FROM weekly_job WHERE due<=? ORDER BY due LIMIT 32').bind(now).run();
  for (const job of results) {
    try {
      if (!job.payload) {
        const actual=await kv.get('weekly_actual_'+job.receipt);
        if (actual) await storeActual(db,job.receipt,actual);
      }
      if (await projectWeekly(env,job.receipt,pricing)) { settled++; continue; }
    } catch {}
    deferred++;
    await db.prepare('UPDATE weekly_job SET due=? WHERE receipt=? AND due<=?').bind(now+60000,job.receipt,now).run();
  }
  return {settled,deferred,more:results.length===32 || !fallback.list_complete};
}

// Each request belongs to its start week, even if the final usage arrives on Monday.
// Amounts are integer millionths of a yuan, exactly as in the chat receipts.
const WEEKLY_CREDIT = 1000000;
const CHRISTMAS_START = Date.parse('2026-12-24T00:00:00+08:00');
const CHRISTMAS_END = Date.parse('2027-01-01T00:00:00+08:00');
// Ignore pre-gift charges, including late settlements, without moving Monday's reset.
const CHRISTMAS_RESET = Date.parse('2026-12-24T11:27:08+08:00');
function creditStart(monday, now) {
  return now >= CHRISTMAS_RESET ? Math.max(monday, CHRISTMAS_RESET) : monday;
}
function weeklyLimit(now) {
  return now >= CHRISTMAS_START && now < CHRISTMAS_END ? 10 * WEEKLY_CREDIT : WEEKLY_CREDIT;
}
const WEEK_MS = 7 * 86400000;
function balanceWeek(now) {
  const monday = Date.UTC(1970, 0, 5, -8); // 00:00 Asia/Shanghai
  return monday + Math.floor((now - monday) / WEEK_MS) * WEEK_MS;
}

// Keep issued - used as the spendable balance, including on older readers.
// issued is net of withdrawals. issued + revoked is the cumulative grant count
// used to reject replays. Only an actual redemption changes used or used_through.
const RESET_CARD_SCHEMA = `CREATE TABLE IF NOT EXISTS chat_reset_card (
  user_name TEXT NOT NULL, generation TEXT NOT NULL,
  issued INTEGER NOT NULL CHECK (issued >= 0),
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked >= 0),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= issued),
  used_through INTEGER NOT NULL DEFAULT 0,
  hold_hash TEXT, held_at INTEGER,
  PRIMARY KEY (user_name,generation)
)`;
const RESET_HOLD_MS = 5000;
const RESET_OWNER = "user_name=?1 AND generation=CASE ?2 WHEN 'g0' THEN 'legacy' ELSE ?2 END";
const RESET_ACTIVE = `NOT EXISTS (SELECT 1 FROM conv_retired_generation WHERE user_name=?1 AND generation
    IN (?2,CASE ?2 WHEN 'legacy' THEN 'g0' WHEN 'g0' THEN 'legacy' ELSE ?2 END))`;
// Apply this cutoff in the same statement that admits a chat or a web search.
// Late settlements still update the original receipt and the admin totals.
const CREDIT_FROM_SQL = `MAX(?3,COALESCE((SELECT used_through+1 FROM chat_reset_card
  WHERE ${RESET_OWNER} AND used_through<?4),?3))`;

async function handleResetCard(request, env) {
  if (request.method !== 'POST') return json({ok:false,error:'方法不支持'},405);
  if (!adminSameOrigin(request)) return json({ok:false,error:'仅限本站操作'},403);
  const auth = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/.test(auth)) return json({ok:false,error:'请先登录'},401);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))
    return json({ok:false,error:'仅支持 JSON'},415);
  const body = await request.json().catch(()=>null);
  const begin = body?.action === 'begin';
  if (!begin && (body?.action !== 'use' || typeof body.holdId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.holdId)))
    return json({ok:false,error:'请重新长按使用重置卡'},400);
  const who = await resolveAuthIdentity(request,env,true);
  if (who.error) return who.error;
  const {username,generation} = who, db = env.DB;
  const holdId = begin ? crypto.randomUUID() : body.holdId;
  const hash = await sha256(auth + '\n' + holdId);
  let heldAt;
  if (!begin) {
    const result = await db.prepare(`SELECT held_at FROM chat_reset_card WHERE ${RESET_OWNER} AND hold_hash=?3`)
      .bind(username,generation,hash).run();
    heldAt = result.results[0]?.held_at;
    if (!Number.isSafeInteger(heldAt)) return json({ok:false,error:'本次操作已失效，请核对剩余张数'},409);
  }
  const now = Date.now(), start = balanceWeek(now), end = start + WEEK_MS;
  // Do not spend a card in another week or with a different promotional limit.
  if (body.resetsAt !== end || body.limitMicros !== weeklyLimit(now) ||
      (!begin && (heldAt < start || weeklyLimit(heldAt) !== weeklyLimit(now) || now-heldAt > 30000))) {
    return json({ok:false,error:'额度或操作时间已变化，请重新长按'},409);
  }
  if (!begin && now-heldAt < RESET_HOLD_MS)
    return json({ok:false,error:'请长按满 5 秒',retryAfterMs:RESET_HOLD_MS-(now-heldAt)},425);

  // One challenge per account. Only the newest hold can win, even across
  // devices. Recheck availability, account status and spending atomically.
  const change = begin ? 'hold_hash=?5,held_at=?6'
    : 'used=used+1,used_through=?6,hold_hash=NULL,held_at=NULL';
  const result = await db.prepare(`UPDATE chat_reset_card SET ${change}
    WHERE ${RESET_OWNER} AND used<issued AND ${RESET_ACTIVE}
      ${begin ? '' : 'AND hold_hash=?5'}
      AND (SELECT spent FROM (${WEEKLY_TOTALS_SQL}))>0`)
    .bind(username,generation,creditStart(start,now),end,hash,now).run();
  if (result.meta.changes !== 1)
    return json({ok:false,error:'余额已满、无可用卡或状态已变化，请核对后再试'},409);
  if (begin) return json({ok:true,holdId});
  return json(await weeklyBalance(db,who,Date.now()));
}

async function handleAdminResetCards(request, env) {
  if (request.method !== 'POST') return json({ok:false,error:'方法不支持'},405);
  if (!(await adminAuth(request,env))) return json({ok:false,error:'无权'},403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))
    return json({ok:false,error:'仅支持 JSON'},415);
  const body = await request.json().catch(()=>null);
  const targets = body?.targets, setting = body?.action === 'set';
  if (!Array.isArray(targets) || !targets.length || targets.length>100 ||
      targets.some(t=>typeof t?.username!=='string' || !/^[a-z]{1,8}$/.test(t.username) ||
        typeof t.generation!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(t.generation) ||
        !Number.isSafeInteger(t.issued) || t.issued<0) ||
      new Set(targets.map(t=>t.username)).size!==targets.length)
    return json({ok:false,error:'请核对用户信息'},400);

  // "quantity" is the new balance for one account. Keep "count" exclusive
  // to additive grants so older clients and servers cannot mix up the two.
  let delta, expected = null;
  if (setting) {
    expected = targets[0].remaining;
    if (targets.length!==1 || body.count!==undefined ||
        !Number.isSafeInteger(expected) || expected<0 || expected>targets[0].issued ||
        !Number.isSafeInteger(body.quantity) || body.quantity<0 || body.quantity===expected)
      return json({ok:false,error:'请核对修改前后的重置卡数量'},400);
    delta = body.quantity - expected;
  } else {
    delta = body.count;
    if (body.action!==undefined || body.quantity!==undefined ||
        !Number.isSafeInteger(delta) || delta<1 || !Number.isSafeInteger(delta*targets.length))
      return json({ok:false,error:'请核对发放张数'},400);
  }
  if (targets.some(t=>!Number.isSafeInteger(t.issued + Math.max(0,delta))))
    return json({ok:false,error:'重置卡数量过大'},400);
  const stale = ()=>json({ok:false,error:'账号或重置卡数量已变化，请刷新后核对，本次未修改'},409);
  const db = env.DB;
  await ensureConvDb(db);
  const raw = await readAdminKeyBatch(env.FEEDBACK_KV,targets.map(t=>'user_'+t.username),true);
  for (const t of targets) {
    const account = raw.get('user_'+t.username);
    if (!account || accountGeneration(account)!==t.generation) return stale();
  }
  // An absolute edit also compares the balance inside the write so it
  // cannot silently replace a card spent since the dialog opened. The
  // cumulative grant guard still makes a whole batch atomic and replay safe.
  const result = await db.prepare(`WITH targets AS (
      SELECT json_extract(value,'$.username') u, json_extract(value,'$.generation') g,
        json_extract(value,'$.issued') n FROM json_each(?1)
    ), eligible AS MATERIALIZED (
      SELECT t.u,CASE t.g WHEN 'g0' THEN 'legacy' ELSE t.g END AS g,COALESCE(c.issued,0) AS n FROM targets t
      LEFT JOIN chat_reset_card c ON c.user_name=t.u AND c.generation=CASE t.g WHEN 'g0' THEN 'legacy' ELSE t.g END
      WHERE COALESCE(c.issued+c.revoked,0)=t.n
        AND (?4 IS NULL OR COALESCE(c.issued-c.used,0)=?4)
        AND NOT EXISTS (
        SELECT 1 FROM conv_retired_generation r WHERE r.user_name=t.u
          AND r.generation IN (t.g,CASE t.g WHEN 'legacy' THEN 'g0' ELSE t.g END))
        AND NOT EXISTS (SELECT 1 FROM deleted_entry WHERE receipt='adel_'||t.u||'_'||t.g)
    )
    INSERT INTO chat_reset_card(user_name,generation,issued)
      SELECT u,g,n+?2 FROM eligible WHERE (SELECT count(*) FROM eligible)=?3
    ON CONFLICT(user_name,generation) DO UPDATE SET issued=excluded.issued,
      revoked=revoked+MAX(0,-?2),
      hold_hash=CASE WHEN ?2<0 THEN NULL ELSE hold_hash END,
      held_at=CASE WHEN ?2<0 THEN NULL ELSE held_at END`)
    .bind(JSON.stringify(targets.map(({username,generation,issued})=>({username,generation,issued}))),
      delta,targets.length,expected).run();
  if (result.meta.changes!==targets.length) return stale();
  if (setting) return json({ok:true,resetCards:body.quantity});
  return json({ok:true,users:targets.length,granted:delta*targets.length});
}

const WEEKLY_TOTALS_SQL = `SELECT COALESCE(SUM(micros),0) AS spent,
    COUNT(CASE WHEN status <> 'actual' THEN 1 END) AS estimates
  FROM chat_weekly_receipt
  WHERE user_name=?1 AND generation=?2 AND started>=${CREDIT_FROM_SQL} AND started<?4`;

async function weeklyBalance(db, who, now) {
  const start = balanceWeek(now);
  const resetsAt = start + WEEK_MS;
  const { results } = await db.prepare(`SELECT totals.*,
    COALESCE((SELECT issued-used FROM chat_reset_card WHERE ${RESET_OWNER}),0) AS resetCards
    FROM (${WEEKLY_TOTALS_SQL}) totals`)
    .bind(who.username, who.generation, creditStart(start, now), resetsAt).run();
  const { spent, estimates, resetCards } = results[0];
  if (!Number.isSafeInteger(spent) || spent < 0) throw Error('Invalid receipt total');
  const limitMicros = weeklyLimit(now);
  return { ok:true, serverTime:now, resetsAt, limitMicros, resetCards,
    ...(limitMicros > WEEKLY_CREDIT ? { christmasEndsAt:CHRISTMAS_END } : {}),
    spentMicros:spent, balanceMicros:Math.max(0, limitMicros - spent), estimated:estimates > 0 };
}

// A single D1 statement checks the current week and reserves the estimated cost.
// A stream admitted with a positive balance can finish even if its final cost exceeds it.
async function reserveWeeklyCredit(db, who, started, receipt, micros) {
  const start = balanceWeek(started);
  try {
    const result = await db.prepare(`INSERT INTO chat_weekly_receipt(user_name,generation,started,receipt,micros,status)
      SELECT ?1,?2,?5,?6,?7,'pending' FROM (${WEEKLY_TOTALS_SQL})
      WHERE ?5>=${CREDIT_FROM_SQL} AND spent >= 0 AND spent < ?8
        AND NOT EXISTS (SELECT 1 FROM conv_retired_generation WHERE user_name=?1
          AND generation IN (?2,CASE ?2 WHEN 'legacy' THEN 'g0' WHEN 'g0' THEN 'legacy' ELSE ?2 END))`)
      .bind(who.username, who.generation, creditStart(start, started), start + WEEK_MS, started, receipt, micros, weeklyLimit(started)).run();
    if (result.meta.changes > 0) return null;
    if (await isGenerationRetired(db,who.username,who.generation)) return json({ok:false,error:'请重新登录'},401);
    // An in-flight estimate can be released before Monday. Only lock the UI on settled costs.
    const balance = await weeklyBalance(db, who, Date.now());
    if (balance.balanceMicros > 0) return json({ ...balance, ok:false, code:'weekly_balance_changed', error:'余额已更新，请重新发送' }, 409);
    const response = json({ ...balance, ok:false, code:'weekly_balance_exhausted',
      error:balance.estimated ? '余额已预扣，待结算后可重试' : '本周余额已用完，下周一 00:00（北京时间）恢复发送' }, 429);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  } catch {
    return json({ ok:false, code:'weekly_balance_unavailable', error:'暂时无法核验余额，请稍后重试' }, 503);
  }
}

async function handleWeeklyBalance(request, env) {
  let response;
  try {
    // Don't accept session tokens in URLs for personal billing data.
    const who = /^Bearer\s+\S+$/.test(request.headers.get('Authorization') || '')
      ? await resolveAuthIdentity(request, env)
      : { error: json({ ok:false, error:'未登录' }, 401) };
    response = who.error || json(await weeklyBalance(env.DB, who, Date.now()));
  } catch {
    response = json({ ok:false, error:'余额暂时无法读取，请稍后重试' }, 503);
  }
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

async function handleAdminPricing(request, env){
  if (!(await adminAuth(request, env))) return adminJson({ ok: false, error: '无权' }, 403);
  if (request.method === 'GET') {
    try { return adminJson({ok:true, pricing:await getPricing(env,true), defaults:DEFAULT_PRICING}); }
    catch { return adminJson({ok:false,error:'价格读取失败，请重试'},503); }
  }
  if (request.method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch { return adminJson({ ok: false, error: '格式错误' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return adminJson({ok:false,error:'格式错误'},400);
    const pr = {};
    for (const key of PRICING_KEYS) {
      const raw = body[key];
      const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
      if (!Number.isFinite(value) || value < 0 || (key === 'peak_mult' && value < 1))
        return adminJson({ok:false,error:key === 'peak_mult' ? '高峰时段倍数不能小于 1' : '价格须为非负数字'},400);
      pr[key] = value;
    }
    if (typeof body.holidays !== 'string' && !Array.isArray(body.holidays))
      return adminJson({ok:false,error:'请提交节假日列表，可留空'},400);
    const hx = parseHolidaysEx(Array.isArray(body.holidays) ? body.holidays.join(',') : body.holidays);
    pr.holidays = hx.ok;
    try { await env.FEEDBACK_KV.put('pricing2', JSON.stringify(pr)); }
    catch(e){ return adminJson({ ok: false, error: '保存失败' }, 500); }
    return adminJson({ ok: true, pricing: pr, badHolidays: hx.bad });
  }
  return adminJson({ ok: false, error: '方法错误' }, 405);
}
// Workers KV bulk text reads: <=100 unique keys per call. Preserve per-key isolation
// on emulated bindings / oversized bulk responses without unbounded parallel work.
async function readAdminKeyBatch(kv, keys, strict=false) {
  if (!keys.length) return new Map();
  if (keys.length > 100) throw new RangeError('KV batch exceeds 100 keys');
  try {
    const data = await kv.get(keys, 'text');
    if (data instanceof Map) return data;
  } catch (_) {}
  const result = new Map();
  for (let i = 0; i < keys.length; i += 4) {
    await Promise.all(keys.slice(i, i + 4).map(async key => {
      try { result.set(key, await kv.get(key)); } catch (e) { if (strict && /^(user|tokens|ban|blackip|blackdev)_/.test(key)) throw e; result.set(key, null); }
    }));
  }
  return result;
}
async function handleAdminUsers(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let pricing, out = [];
  const pend = Object.create(null), names=new Set();
  try {
    pricing=await getPricing(env,true);
    const page={limit:1000,strict:!!env.DB};
    for (const x of await listPending(kv,'pend_',page)) (pend[x.user] ||= []).push(x);
    if (page.next) throw Error('Pending page incomplete');
  } catch { return json({ok:false,error:'请先核对预记账'},503); }
  try {
    let cursor, pages=0;
    do {
      if (++pages>8) throw Error('User list incomplete');
      const res = await kv.list({ prefix: 'user_', cursor,limit:1000 });
      if (!res.list_complete && (!res.cursor || res.cursor===cursor)) throw Error('Invalid user cursor');
      for (let i = 0; i < res.keys.length; i += 25) {
        const chunk = res.keys.slice(i, i + 25);
        const rows = await readAdminKeyBatch(kv, chunk.flatMap(k => {
          const user = k.name.slice(5);
          return [k.name, 'convs_' + user, 'umodel_' + user, 'tokens_' + user];
        }),!!env.DB);
        const metadata=env.DB && await readAdminKeyBatch(kv,chunk.flatMap(k=>{
          if (!rows.get(k.name)) return [];
          const suffix=k.name.slice(5)+'_'+accountGeneration(rows.get(k.name));
          return ['udev_'+suffix,'umodel_'+suffix];
        }));
        for (const k of chunk) {
          if (!rows.get(k.name) || names.has(k.name)) continue;
          names.add(k.name);
          const uname=k.name.slice(5), gen=billingGeneration(genOf(rows.get(k.name)));
          let convCount = 0, lastT = 0;
          try {
            const raw = rows.get('convs_' + uname);
            if (raw) { const l = JSON.parse(raw); if (Array.isArray(l)) { convCount = l.length; for (const c of l) if (c.t > lastT) lastT = c.t; } }
          } catch(e){}
          let regIp2='', lm='', tk=null, dev='';
          try { const ur=rows.get(k.name); if(ur) { const uo=JSON.parse(ur); regIp2=uo.ip||''; dev=uo.dev||''; } } catch(e){}
          try { lm=rows.get('umodel_'+uname)||''; } catch(e){}
          if (metadata) {
            const suffix=uname+'_'+gen;
            dev=metadata.get('udev_'+suffix) || dev;
            lm=metadata.get('umodel_'+suffix) || lm;
          }
          const tr=rows.get('tokens_'+uname);
          if (tr) tk=JSON.parse(tr);
          if (tk?.g && !generationsEquivalent(tk.g,gen)) tk=null;
          const cc = calcCost(tk, pricing);
          for (const x of pend[uname] || []) {
            if (!generationsEquivalent(x.g,gen) || !Number.isSafeInteger(x.c6) || x.c6<0) continue;
            if (tk?.v2?.st?.[x.name] != null || tk?.v2?.pp?.[x.name] != null) continue;
            cc.cost += x.c6 / 1e6;
            cc.est = true;
          }
          out.push({ username: uname, generation:gen, convs: convCount, ip: regIp2, model: lm, lastT: lastT, cost: cc.cost, est: cc.est, search: cc.search, dev: dev });
        }
      }
      cursor = res.list_complete ? undefined : res.cursor;
    } while (cursor);
  } catch { return json({ok:false,error:'暂时无法核对账号'},503); }
  out.sort(function(a,b){ return b.convs - a.convs; });
  let deleted=null, cleanup=[];
  try {
    let total;
    if (env.DB) {
      await ensureConvDb(env.DB);
      // Read the retirement set and aggregate at one D1 snapshot, even if a
      // deletion committed between two KV pages. Include pre-journal tombstones.
      const db=env.DB;
      const ids=out.map(x=>[x.username,x.generation]);
      const [hidden,tasks,ledger,cards]=await db.batch([
        db.prepare(`WITH targets(u,g) AS (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))
          SELECT u,g,c.done FROM targets LEFT JOIN retirement_cleanup c ON c.user_name=u AND c.generation=g
          WHERE EXISTS(SELECT 1 FROM conv_retired_generation WHERE user_name=u AND generation IN (g,CASE g WHEN 'legacy' THEN 'g0' ELSE g END))
            OR EXISTS(SELECT 1 FROM deleted_entry WHERE receipt='adel_'||u||'_'||g)`).bind(JSON.stringify(ids)),
        db.prepare('SELECT user_name AS username,generation,expires FROM retirement_cleanup WHERE done=0'),
        db.prepare('SELECT * FROM deleted_total WHERE id=1'),
        db.prepare(`SELECT c.user_name,c.generation,c.issued,c.used,c.revoked FROM json_each(?1) t
            JOIN chat_reset_card c ON c.user_name=json_extract(t.value,'$[0]')
              AND c.generation=json_extract(t.value,'$[1]')`).bind(JSON.stringify(ids))
      ]);
      if ([hidden,tasks,ledger,cards].some(x=>x.success===false)) throw Error('Unconfirmed admin snapshot');
      const retired=new Set(hidden.results.map(x=>retirementId(x.u,x.g)));
      out=out.filter(x=>!retired.has(retirementId(x.username,x.generation)));
      const wallet=new Map(cards.results.map(c=>[retirementId(c.user_name,c.generation),c]));
      for (const u of out) {
        const entry=wallet.get(retirementId(u.username,u.generation));
        u.cardsIssued=entry ? entry.issued+entry.revoked : 0;
        u.resetCards=entry ? entry.issued-entry.used : 0;
      }
      cleanup=tasks.results.map(x=>({...x,state:x.expires>Date.now()?'running':'pending'}));
      for (const x of hidden.results) if (x.done==null)
        cleanup.push({username:x.u,generation:x.g,state:'legacy'});
      total=ledger.results[0];
    }
    total ||= await historicalDeleted(kv);
    if (total.c6 || total.n) deleted={cost:micros6(total.c6)/1e6,n:micros6(total.n)};
  } catch { return json({ok:false,error:'已删账号账单暂时无法核对'},503); }
  return json({ ok: true, users: out, deleted, cleanup });
}
// Legacy writers could recreate tokens_ after the user was retired. Never
// import the original snapshot twice, or erase an unprovable mixed ledger.
async function foldRetired(env,user,raw,usage,marker,pricing) {
  const db=env.DB, kv=env.FEEDBACK_KV, g=billingGeneration(usage.g);
  const {results:[retired]}=await db.prepare('SELECT 1 FROM deleted_entry WHERE receipt=?')
    .bind(retirementId(user,g)).run();
  if (retired || marker.v===2) return false;
  const base=await historicalDeleted(kv);
  const id='fold_'+user+'_'+usage.g;
  if (base.st?.[id]!=null) return false;
  const snapshot=retirementSnapshot(user,g,usage,[],pricing);
  if (snapshot.total!==snapshot.known || !snapshot.rows.length) return false;
  for (const r of snapshot.rows) {
    if (r.source==='prior' || marker.s?.includes(r.id) || base.pp?.[r.id]!=null) return false;
    r.source='legacy';
    r.included=legacyIncluded(base,marker,r.id,r.estimate,r.actual,null);
  }
  await ensureDeletedTotal(env,base);
  const fingerprint=await sha256(raw);
  const {results:[old]}=await db.prepare('SELECT revision FROM deleted_entry WHERE receipt=?').bind(id).run();
  if (old) {
    if (old.revision!==fingerprint) return false;
  } else {
    const result=await db.batch([
      db.prepare(`INSERT INTO deleted_entry(receipt,username,generation,source,started,estimate,actual,included,revision)
        VALUES(?,?,?,'fold',?,0,0,0,?)`).bind(id,user,g,Date.now(),fingerprint),
      snapshotEntries(db,user,g,snapshot.rows)
    ]);
    if (!(result[0].meta.changes>0 && result[1].meta.changes>=snapshot.rows.length)) return false;
  }
  if (await kv.get('user_'+user) || await kv.get('tokens_'+user)!==raw) return false;
  await kv.delete('tokens_'+user);
  return true;
}

// 对账（POST）：超过 1 小时的预记账转正；已删账号被进行中对话写回的 tokens_ 并进已删合计。查看列表本身只读
async function handleAdminReconcile(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  if (request.method !== 'POST') return json({ ok: false, error: '方法错误' }, 405);
  const kv = env.FEEDBACK_KV;
  const pricing = await getPricing(env);
  let settled = 0, merged = 0, deferred = 0, more = false;
  try { ({settled,deferred,more}=await recoverWeekly(env,pricing)); }
  catch { deferred++; }
  // Resume the two legacy KV walks in bounded pages, independently of D1 jobs.
  const cursorKey='weekly_reconcile_cursor';
  try {
    // Detect a stale opening read or an old writer still changing the frozen key.
    const {results:[total]}=await env.DB.prepare('SELECT base_c6,base_n FROM deleted_total WHERE id=1').run();
    if (total) {
      const base=await historicalDeleted(kv);
      if (total.base_c6!==base.c6 || total.base_n!==base.n) deferred++;
    }
    const cursors=JSON.parse(await kv.get(cursorKey) || '{}');
    const page={cursor:cursors.pending || undefined};
    for (const x of await listPending(kv,'pend_',page)) {
      if (x.name.includes('_w-') || !x.t || Date.now()-x.t<=PEND_SETTLE_MS) continue;
      if (await settlePending(env,x,pricing)) settled++;
      else deferred++;
    }
    const res=await kv.list({prefix:'tokens_',cursor:cursors.tokens || undefined,limit:32});
    for (const k of res.keys) {
      const u=k.name.slice(7);
      if (!/^[a-z]{1,8}$/.test(u)) continue;
      const raw=await kv.get(k.name), to=JSON.parse(raw || 'null');
      if (!to?.g || !to.v2) continue;
      const marker=JSON.parse(await kv.get('udel_'+u+'_'+to.g) || 'null');
      if (!marker || await kv.get('user_'+u)) continue;
      if (await foldRetired(env,u,raw,to,marker,pricing)) merged++;
      else deferred++;
    }
    const tokens=res.list_complete?null:res.cursor;
    more=more || !!(tokens || page.next);
    if (more || cursors.tokens || cursors.pending)
      await kv.put(cursorKey,JSON.stringify({pending:page.next,tokens}));
  } catch { deferred++; }
  return json({ ok: true, settled: settled, merged: merged, deferred, more });
}
async function handleAdminUserConvs(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const uname = (new URL(request.url).searchParams.get('user') || '').toLowerCase();
  if (!/^[a-z]{1,8}$/.test(uname)) return json({ ok: false, error: '参数错误' }, 400);
  if (!env.DB) return json({ ok: false, error: '对话索引暂时不可用' }, 503);
  const gen = await resolveConvGeneration(env.FEEDBACK_KV, uname);
  if (!gen.ok) return json({ ok: true, convs: [] });
  try {
    await ensureConvDb(env.DB);
    if (await isGenerationRetired(env.DB, uname, gen.generation)) {
      return json({ ok: false, error: '该账号代际已退役' }, 409);
    }
    await migrateUserConversations(env, uname, gen.generation);
    const convs = await listIndexedConvs(env.DB, uname, gen.generation);
    return json({ ok: true, convs });
  } catch (e) {
    return json({ ok: false, error: '对话列表暂时读不到' }, 503);
  }
}
async function handleAdminConvView(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const url = new URL(request.url);
  const uname = (url.searchParams.get('user') || '').toLowerCase();
  const id = url.searchParams.get('id') || '';
  if (!/^[a-z]{1,8}$/.test(uname) || !/^[a-z0-9]{5,20}$/.test(id)) return json({ ok: false, error: '参数错误' }, 400);
  try {
    if (!env.DB) return json({ ok: false, error: '对话索引暂时不可用，请重试' }, 503);
    const gen = await resolveConvGeneration(env.FEEDBACK_KV, uname);
    if (!gen.ok) return json({ ok: false, error: gen.missing ? '用户不存在' : '对话索引暂时不可用，请重试' }, gen.missing ? 404 : 503);
    await ensureConvDb(env.DB);
    if (await isGenerationRetired(env.DB, uname, gen.generation)) {
      return json({ ok: false, error: '该账号代际已退役' }, 409);
    }
    const row = await readIndexRow(env.DB, uname, gen.generation, id);
    if (row && row.deleted) return json({ ok: false, deleted: true, error: '这个对话已被删除' }, 409);
    if (row && row.quarantined) return json({ ok: false, error: '这个对话暂时无法确认，请稍后重试' }, 503);
    if (!row || !row.body_key) return json({ ok: false, error: '对话不存在' }, 404);
    const raw = await env.FEEDBACK_KV.get(row.body_key);
    if (raw == null) return json({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
    const messages = JSON.parse(raw);
    if (!Array.isArray(messages)) return json({ ok: false, error: '对话正文暂时读不到，请重试' }, 503);
    const result = json({ ok: true, messages, version: Number(row.version) || 0 });
    result.headers.set('Cache-Control', 'no-store');
    return result;
  } catch (e) {
    return json({ ok: false, error: '对话读取失败，请重试' }, 503);
  }
}
async function retireConvGeneration(db, uname, generation, billing){
  if (!db) throw new Error('对话索引暂时不可用');
  await ensureConvDb(db);
  const aliases = generationAliases(generation || 'legacy');
  const now = Date.now();
  const inPh = aliases.map(function () { return '?'; }).join(',');
  // 退役标记、索引失效、旧数据认领放进同一个 D1 batch，避免中途失败只留下退役标记。
  const retireStatements = [];
  for (const gen of aliases) {
    retireStatements.push(db.prepare(`INSERT OR IGNORE INTO conv_retired_generation (user_name, generation, retired_at) VALUES (?, ?, ?)`).bind(uname, gen, now));
    retireStatements.push(db.prepare(`UPDATE conv_index SET deleted = 1 WHERE user_name = ? AND generation = ?`).bind(uname, gen));
  }
  // 只有当前认领仍属于这次退役的代际（含 g0/legacy 别名）时，才把认领改成 __retired__。
  // 同名新账号已经认领时，迟到的旧账号退役不能抢走认领。
  const claimStmt = db.prepare(`INSERT INTO conv_legacy_claim (user_name, generation) VALUES (?, '__retired__')
    ON CONFLICT(user_name) DO UPDATE SET generation = '__retired__'
    WHERE conv_legacy_claim.generation IN (${inPh})`);
  retireStatements.push(claimStmt.bind.apply(claimStmt, [uname].concat(aliases)));
  retireStatements.push(db.prepare(`DELETE FROM chat_reset_card WHERE ${RESET_OWNER}`).bind(uname,generation || 'legacy'));
  retireStatements.push(db.prepare(`INSERT OR IGNORE INTO conv_body_gc(body_key,created_at,reason)
    SELECT body_key,?,'account-retired' FROM conv_index WHERE user_name=? AND generation IN (${inPh}) AND body_key IS NOT NULL`)
    .bind(now,uname,...aliases));
  const results=await db.batch([...retireStatements,...billing]);
  if (results.length!==retireStatements.length+billing.length || results.some(r=>r.success===false) ||
      (billing.length && !results.slice(retireStatements.length).every(r=>r.meta.changes>0))) throw Error('Unconfirmed retirement');
}
// A pending row is also the registration fence. Insert it in the retirement
// batch, and release it only after all shared keys have been acknowledged.
function cleanupStatement(db,user,g,receipts) {
  return db.prepare(`INSERT INTO retirement_cleanup(user_name,generation,receipts)
    VALUES(?,?,?)`).bind(user,g,JSON.stringify(receipts));
}

function accountGeneration(raw) {
  const account=JSON.parse(raw);
  if (!account || typeof account!=='object' || Array.isArray(account) ||
      (account.g!=null && (typeof account.g!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(account.g))))
    throw Error('Invalid account');
  return billingGeneration(account.g);
}

async function cleanupJob(db,user,g) {
  const {results}=await db.prepare(`SELECT generation,done,expires FROM retirement_cleanup
    WHERE user_name=? AND ${g?'generation=?':'done=0'}`).bind(user,...(g?[g]:[])).run();
  return results[0];
}

async function resumeCleanup(env,user,g) {
  const {DB:db,FEEDBACK_KV:kv}=env;
  await registrationDb(db);
  const holder=crypto.randomUUID(), now=Date.now(), expires=now+120000;
  const key='user_'+user;
  // A crashed worker can be replaced after its lease. A stale response must
  // never authorize another operation or release a successor's reservation.
  const {results:[job]}=await db.prepare(`UPDATE retirement_cleanup SET holder=?,expires=?
    WHERE user_name=? AND generation=? AND done=0 AND expires<=?
      AND EXISTS (SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation IN (?,?))
    RETURNING receipts,page_keys,unlink`).bind(holder,expires,user,g,now,user,g,g==='legacy'?'g0':g).run();
  if (!job) {
    if ((await cleanupJob(db,user,g))?.done) return 'complete';
    throw Error('Cleanup busy');
  }
  function checkLease() {
    if (Date.now()>=expires-30000) throw Error('Cleanup lease expiring');
  }
  async function checkOwner(unlink=false) {
    const current=await kv.get(key);
    if (current==null ? !unlink : accountGeneration(current)!==g) throw Error('Account changed');
    checkLease();
  }
  const prefixes=['conv_'+user+'_','convdel_'+user+'_'];
  async function removePage(names) {
    await checkOwner();
    for (const name of names) {
      if (!prefixes.some(prefix=>name.startsWith(prefix))) throw Error('Invalid cleanup key');
      checkLease();
      await kv.delete(name);
    }
  }
  try {
    if (!job.unlink) {
      await checkOwner();
      const usage=await kv.get('tokens_'+user);
      if (usage!=null && !generationsEquivalent(JSON.parse(usage)?.g || g,g)) throw Error('Usage changed');
      const receipts=JSON.parse(job.receipts);
      for (const id of receipts.slice(0,64)) {
        checkReceiptOwner(user,g,id);
        const raw=await kv.get(id);
        if (raw!=null && !generationsEquivalent(JSON.parse(raw)?.g,g)) throw Error('Receipt changed');
        checkLease();
        await kv.delete(id);
      }
      if (receipts.length>64) {
        await db.prepare(`UPDATE retirement_cleanup SET receipts=? WHERE user_name=? AND generation=? AND holder=?`)
          .bind(JSON.stringify(receipts.slice(64)),user,g,holder).run();
        throw Error('More receipts');
      }
      // A stale list must not erase knowledge of a failed delete. Replay the
      // last durable page first, then scan again from the remaining first key.
      const saved=JSON.parse(job.page_keys);
      if (saved.length) await removePage(saved);
      for (const prefix of prefixes) {
        let cursor;
        const names=new Set(), seen=new Set();
        do {
          const page=await kv.list({prefix,cursor,limit:64});
          for (const {name} of page.keys) {
            if (!name.startsWith(prefix)) throw Error('Invalid cleanup key');
            names.add(name);
          }
          if (page.list_complete) { cursor=null; break; }
          cursor=page.cursor;
          if (!cursor || seen.has(cursor)) throw Error('Invalid cleanup cursor');
          seen.add(cursor);
        } while (names.size<64 && seen.size<16);
        if (names.size) {
          const saved=await db.prepare(`UPDATE retirement_cleanup SET page_keys=?
            WHERE user_name=? AND generation=? AND holder=?`).bind(JSON.stringify([...names]),user,g,holder).run();
          if (saved.meta.changes!==1) throw Error('Cleanup ownership lost');
          await removePage(names);
        }
        if (cursor) throw Error('More cleanup pages');
      }
      await checkOwner();
      for (const name of ['tokens_'+user,'umodel_'+user,'convs_'+user,'hist_'+user,
                          'umodel_'+user+'_'+g,'udev_'+user+'_'+g]) {
        checkLease();
        await kv.delete(name);
      }
      const ack=await db.prepare(`UPDATE retirement_cleanup SET unlink=1,receipts='[]',page_keys='[]'
        WHERE user_name=? AND generation=? AND holder=?`).bind(user,g,holder).run();
      if (ack.meta.changes!==1) throw Error('Cleanup ownership lost');
    }
    await checkOwner(true);
    await kv.delete(key);
    checkLease();
    const results=await db.batch([
      db.prepare(`DELETE FROM registration_hold WHERE user_key=? AND generation IN (?,?)
        AND EXISTS(SELECT 1 FROM retirement_cleanup WHERE user_name=? AND generation=? AND holder=?)`)
        .bind(key,g,g==='legacy'?'g0':g,user,g,holder),
      db.prepare(INVALIDATE_REGISTRATION_COUNT),
      db.prepare(`UPDATE retirement_cleanup SET done=1,holder=NULL,expires=0
        WHERE user_name=? AND generation=? AND holder=? AND done=0`).bind(user,g,holder),
    ]);
    if (results.some(r=>r.success===false) || results[2].meta.changes!==1) throw Error('Unconfirmed cleanup');
    return 'complete';
  } catch (error) {
    try {
      await db.prepare(`UPDATE retirement_cleanup SET holder=NULL,expires=0
        WHERE user_name=? AND generation=? AND holder=?`).bind(user,g,holder).run();
    } catch {} // Keep the pending row. Recovery can reclaim an expired lease.
    throw error;
  }
}

// Pre-upgrade retirements have a tombstone but no cleanup job. Never rebuild
// their billing from residual KV, or replace their original p/s evidence.
async function recoverRetirement(env,user,g) {
  const {DB:db,FEEDBACK_KV:kv}=env;
  const job=await cleanupJob(db,user,g);
  if (job?.done) return 'complete';
  if (!job) {
    if (!await isGenerationRetired(db,user,g)) throw Error('No retirement');
    const current=await kv.get('user_'+user);
    if (current==null || accountGeneration(current)!==g) return 'superseded';
    const gen=genOf(current);
    const marker=JSON.parse(await kv.get('udel_'+user+'_'+gen) || 'null');
    const {results:[proof]}=await db.prepare(`SELECT revision,actual FROM deleted_entry
      WHERE receipt=? AND source='retire'`).bind(retirementId(user,g)).run();
    const usage=JSON.parse(await kv.get('tokens_'+user) || 'null');
    if (proof) {
      if (usage && (proof.revision!==(usage.weeklyRevision || null) ||
          proof.actual!==retirementSnapshot(user,g,usage,[],await getPricing(env,true)).total))
        throw Error('Unverified retirement');
    } else if (!marker || marker.v===2 || !Array.isArray(marker.p) || !Array.isArray(marker.s)) {
      throw Error('Missing retirement evidence');
    }
    const ids=await pendingSnapshot(kv,user,g);
    const owned=new Set([...(marker?.p || []),...(marker?.s || [])]);
    if (ids.some(q=>!owned.has(q.name))) throw Error('Unverified reservation');
    await cleanupStatement(db,user,g,ids.map(q=>q.name)).run();
  }
  return resumeCleanup(env,user,g);
}

// Only the bearer session selects the account. The displayed name is a safety check.
async function handleDeleteOwnAccount(request, env){
  if (request.method !== 'POST') return json({ok:false,error:'方法不支持'},405);
  if (!adminSameOrigin(request)) return json({ok:false,error:'仅限本站操作'},403);
  const bearer = /^Bearer\s+(\S+)$/.exec(request.headers.get('Authorization') || '');
  if (!bearer) return json({ok:false,error:'请先登录'},401);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))
    return json({ok:false,error:'仅支持 JSON'},415);
  let body;
  try { body = await request.json(); } catch { return json({ok:false,error:'请求格式错误'},400); }
  if (!body || body.confirmation !== 'DELETE MY ACCOUNT' || typeof body.expectedUsername !== 'string' ||
      !validUsername(body.expectedUsername) || Object.keys(body).length !== 2)
    return json({ok:false,error:'请完整输入确认短语'},400);
  if (!env.DB || !env.FEEDBACK_KV) return json({ok:false,error:'账号服务暂时不可用'},503);
  let who;
  try {
    who = await resolveAuthIdentity(request, env, true);
    if (who.error) return who.error;
    if (who.username !== body.expectedUsername.toLowerCase())
      return json({ok:false,error:'当前登录账号已变化，请重新登录'},409);
    const result = await deleteAccounts(env, [who.username], who);
    if (!result.ok) return result;
    // Retirement already invalidates all sessions, including stale KV replicas.
    try { await env.FEEDBACK_KV.delete('sess_' + bearer[1]); } catch {}
    return json({ok:true});
  } catch {
    if (who?.generation) {
      try {
        const job=await cleanupJob(env.DB,who.username,billingGeneration(who.generation));
        if (job?.done) return json({ok:true});
        if (job) return json({ok:false,cleanup:'pending',error:'账号已停用，清理尚未完成，请联系管理员恢复清理'},503);
      } catch {}
    }
    return json({ok:false,cleanup:'unconfirmed',error:'暂时无法确认注销结果，请稍后重新登录核对'},503);
  }
}

async function handleAdminDeleteUser(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: '格式错误' }, 400); }
  if (!body || typeof body!=='object' || Array.isArray(body)) return json({ok:false,error:'参数错误'},400);
  const names=body.users ?? [body.user];
  if (!Array.isArray(names) || !names.length || names.length>100 ||
      names.some(u=>typeof u!=='string' || !validUsername(u)) ||
      ('cleanupOnly' in body && typeof body.cleanupOnly!=='boolean'))
    return json({ok:false,error:'参数错误'},400);
  const targets=[...new Set(names.map(u=>u.toLowerCase()))];
  if ((body.cleanupOnly || body.generations!=null) && targets.some(u=>
      typeof body.generations?.[u]!=='string' || !/^[a-zA-Z0-9-]{1,100}$/.test(body.generations[u])))
    return json({ok:false,error:'请刷新用户列表，确认账号代际'},400);
  const results=[];
  let deleted=0;
  for (const user of targets) {
    const generation=body.generations?.[user];
    try {
      const response=await deleteAccounts(env,[user],null,body.generations,body.cleanupOnly);
      const data=await response.json();
      if (!data.ok) { results.push({user,generation,state:'conflict',error:data.error}); continue; }
      deleted+=data.deleted;
      results.push(data.results[0] || {user,generation,state:'absent'});
    } catch {
      let job;
      try { job=await cleanupJob(env.DB,user,generation && billingGeneration(generation)); } catch {}
      if (job?.done) { results.push({user,generation,state:'complete'}); continue; }
      results.push({user,generation:job?.generation || generation,state:job?'pending':'unconfirmed',
        error:job?'已退役，清理未完成，请刷新后重试清理':'账号或账单状态未确认，请刷新核对'});
    }
  }
  const errors=results.filter(x=>x.error);
  return json({ok:!errors.length,deleted,results,error:errors.map(x=>x.user+'：'+x.error).join('，')},
    !errors.length?200:errors.length<results.length?207:errors.every(x=>x.state==='conflict')?409:503);
}

// Snapshot amounts already included in tokens_ separately from reservations
// that are first charged by retirement. Historical pp.c alone is not an actual.
function retirementSnapshot(user,gen,usage,pending,pricing) {
  if (usage && (typeof usage!=='object' || Array.isArray(usage) ||
      (usage.g && !generationsEquivalent(usage.g,gen)))) throw Error('Usage generation mismatch');
  const v=usage?.v2;
  if (v) micros6(v.c6);
  // Keep stored integer micros out of the floating-point legacy calculation.
  const historical=v ? {...usage,v2:{...v,c6:0}} : usage;
  const total=usage ? micros6((v?.c6 ?? 0)+Math.round(calcCost(historical,pricing).cost*1e6)) : 0;
  const rows=new Map(), p=[], s=[];
  let known=0;
  for (const field of ['st','pp']) {
    const entries=v?.[field] ?? {};
    if (!entries || typeof entries!=='object' || Array.isArray(entries)) throw Error('Invalid receipt map');
    for (const [id,r] of Object.entries(entries)) {
      checkReceiptOwner(user,gen,id);
      if (rows.has(id)) throw Error('Duplicate token receipt');
      const estimate=micros6(typeof r==='number'?r:r.c);
      const actual=field==='pp' && r.actual!==undefined ? micros6(r.actual) : null;
      const prior=field==='pp' && actual===null;
      if (!prior) known+=actual ?? estimate;
      rows.set(id,{id,source:prior?'prior':field==='st'?'promoted':'actual',started:micros6(r.started ?? 0),
        estimate,actual,included:actual ?? estimate});
      s.push(id);
    }
  }
  if (known>total) throw Error('Receipt total exceeds usage');
  for (const q of pending) {
    checkReceiptOwner(user,gen,q.name);
    const old=rows.get(q.name);
    if (old) {
      if (old.estimate!==q.c6 || (old.started && old.started!==q.t)) throw Error('Pending receipt mismatch');
      continue;
    }
    rows.set(q.name,{id:q.name,source:'pending',started:micros6(q.t),estimate:micros6(q.c6),actual:null,included:0});
    p.push(q.name);
  }
  if (rows.size>4096) throw Error('Retirement requires offline reconciliation');
  return {total,known,rows:[...rows.values()],p,s};
}

function snapshotEntries(db,user,g,rows) {
  const records=JSON.stringify(rows);
  if (new TextEncoder().encode(records).length>1000000) throw Error('Receipt snapshot too large');
  return db.prepare(`INSERT INTO deleted_entry(receipt,username,generation,source,started,estimate,actual,included)
    SELECT json_extract(value,'$.id'),?,?,json_extract(value,'$.source'),json_extract(value,'$.started'),
      json_extract(value,'$.estimate'),json_extract(value,'$.actual'),json_extract(value,'$.included')
    FROM json_each(?)`).bind(user,g,records);
}

async function pendingSnapshot(kv,user,g) {
  const page={limit:256,strict:true}, seen=new Set(), pending=[];
  do {
    pending.push(...await listPending(kv,'pend_'+user+'_',page));
    if (pending.length>256 || seen.has(page.next) || seen.size>=32)
      throw Error('Reconcile pending charges before retirement');
    seen.add(page.next);
    page.cursor=page.next;
  } while (page.next);
  return pending.filter(q=>generationsEquivalent(q.g,g));
}

async function deleteAccounts(env, unames, self, generations, cleanupOnly=false){
  const kv=env.FEEDBACK_KV, db=env.DB;
  await ensureConvDb(db);
  const info=[];
  for (const u of unames) {
    const expected=self?.generation || generations?.[u];
    if (!self) {
      const job=await cleanupJob(db,u,expected && billingGeneration(expected));
      if (job || cleanupOnly) {
        info.push({u,g:job?.generation || billingGeneration(expected),resume:true});
        continue;
      }
    }
    const raw=await kv.get('user_'+u);
    if (!raw && !self) continue;
    const g=raw && accountGeneration(raw);
    if (self && (!raw || u!==self.username || !generationsEquivalent(g,self.generation) ||
        (self.epoch!=null && self.epoch!==(JSON.parse(raw).sg || ''))))
      return json({ok:false,error:'账号状态已变化，请重新登录'},401);
    if (expected && !generationsEquivalent(g,expected)) return json({ok:false,error:'账号代际已变化，请刷新列表'},409);
    if (await isGenerationRetired(db,u,g)) {
      if (self) return json({ok:false,error:'账号状态已变化，请重新登录'},401);
      info.push({u,g,resume:true});
      continue;
    }
    // Old admin clients may delete a first generation only. Replaying an
    // unqualified request after name reuse must never select its replacement.
    if (!expected && (await db.prepare('SELECT 1 FROM conv_retired_generation WHERE user_name=? LIMIT 1').bind(u).run()).results.length)
      return json({ok:false,error:'用户名已复用，请刷新列表确认账号代际'},409);
    const gen=genOf(raw), markerKey='udel_'+u+'_'+gen;
    const pending=await pendingSnapshot(kv,u,g);
    const tokenRaw=await kv.get('tokens_'+u);
    const usage=tokenRaw==null ? null : JSON.parse(tokenRaw);
    if (tokenRaw!=null && !usage) throw Error('Unreadable token ledger');
    const snapshot=retirementSnapshot(u,g,usage,pending,await getPricing(env,true));
    const statements=[cleanupStatement(db,u,g,pending.map(q=>q.name)),
      db.prepare(`INSERT INTO deleted_entry
      (receipt,username,generation,source,started,estimate,actual,included,n,revision)
      VALUES(?,?,?,'retire',?,0,?,0,?,?)`)
      .bind(retirementId(u,g),u,g,Date.now(),snapshot.total,usage?1:0,usage?.weeklyRevision || null)];
    if (snapshot.rows.length) statements.push(snapshotEntries(db,u,g,snapshot.rows));
    const marker={v:2,t:Date.now(),p:snapshot.p,s:snapshot.s};
    info.push({u,g,raw,statements,markerKey,marker});
  }
  if (info.some(x=>!x.resume)) await ensureDeletedTotal(env);
  for (const x of info) {
    if (x.resume) {
      x.state=await recoverRetirement(env,x.u,x.g);
      continue;
    }
    // Staged v2 markers cannot route charges without the committed D1 proof.
    const prior=JSON.parse(await kv.get(x.markerKey) || 'null');
    if (prior && (prior.v!==2 || await isGenerationRetired(db,x.u,x.g)))
      throw Error('Existing retirement evidence');
    if (!prior || JSON.stringify([prior.p,prior.s])!==JSON.stringify([x.marker.p,x.marker.s]))
      await kv.put(x.markerKey,JSON.stringify(x.marker),{expirationTtl:PEND_TTL+86400});
    if (await kv.get('user_'+x.u)!==x.raw) throw Error('Account changed');
    await retireConvGeneration(db,x.u,x.g,x.statements);
    x.state=await resumeCleanup(env,x.u,x.g);
  }
  return json({ok:true,deleted:info.filter(x=>x.state==='complete').length,
    results:info.map(({u,g,state})=>({user:u,generation:g,state}))});
}

// ---------- DeepSeek 聊天代理 ----------

// 模型与推理等级相互独立（Flash 和 Pro 均支持快速/低/高/最高，Flash 带图时关闭推理）：
//   model 只认白名单 flash/pro（其它一律按 flash）；
//   effort=off → thinking disabled；low/high/max → thinking enabled + reasoning_effort（两个模型均支持 low/high/max，见 api-docs.deepseek.com/guides/thinking_mode）
//   不带 effort 的旧版前端：按 model 走，思考模式用 API 默认（enabled/high）
// MODEL_EFFORT_BEGIN
function resolveModelEffort(body) {
  const b = body || {};
  const model = b.model === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'deepseek-v4-flash';
  const eff = b.effort;
  if (eff === 'off') return { model, thinking: { type: 'disabled' }, reasoningEffort: null };
  if (eff === 'low' || eff === 'high' || eff === 'max') return { model, thinking: { type: 'enabled' }, reasoningEffort: eff };
  return { model, thinking: { type: 'enabled' }, reasoningEffort: null };
}
// MODEL_EFFORT_END

const CHAT_ONLINE_MS = 90000;
const CHAT_TASK_LEASE_MS = 120000;
const CHAT_ACCOUNT_CACHE_MS = 5 * 60 * 1000;
const chatLoadReady = new WeakSet();

const pressureDailyReady = new WeakSet();

async function chatLoadDb(db, withHistory = false) {
  if (!chatLoadReady.has(db)) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS chat_load (
        kind TEXT NOT NULL, id TEXT NOT NULL, username TEXT NOT NULL,
        expires_at INTEGER NOT NULL, PRIMARY KEY (kind, id)
      )`),
      db.prepare('CREATE INDEX IF NOT EXISTS chat_load_expiry ON chat_load (expires_at)'),
    ]);
    chatLoadReady.add(db);
  }
  // 独立初始化，历史表故障不阻塞在线统计或任务续租。
  if (withHistory && !pressureDailyReady.has(db)) {
    await db.prepare(`CREATE TABLE IF NOT EXISTS chat_pressure_daily (
      day TEXT PRIMARY KEY, samples INTEGER NOT NULL, score_sum INTEGER NOT NULL,
      low_n INTEGER NOT NULL, mid_n INTEGER NOT NULL, high_n INTEGER NOT NULL,
      last_minute INTEGER NOT NULL
    )`).run();
    pressureDailyReady.add(db);
  }
  return db;
}

async function registeredChatUsers(db, kv, snapshot, now) {
  // revision 防止注册/删号前开始的 KV 扫描覆盖变更后的缓存。
  while (snapshot.valid_until <= now) {
    const visible = await registeredUserKeys(kv);
    const deadline = now + CHAT_ACCOUNT_CACHE_MS;
    const [, current] = await db.batch([
      db.prepare(`UPDATE registration_count_cache SET total = (${REGISTRATION_COUNT_SQL}),
        valid_until = MIN(?, COALESCE((SELECT MIN(expires_at) FROM registration_hold WHERE expires_at > ?), ?)),
        revision = revision + 1 WHERE id = 1 AND revision = ?`)
        .bind(JSON.stringify(visible), now, deadline, now, deadline, snapshot.revision),
      db.prepare('SELECT total, valid_until, revision FROM registration_count_cache WHERE id = 1'),
    ]);
    snapshot = current.results[0];
    now = Date.now();
  }
  return snapshot.total;
}

function pressureDay(timestamp, offset = 0) {
  return new Date(timestamp + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
}

function pressureLevel(score) {
  return score >= 80 ? 'high' : score >= 50 ? 'medium' : 'low';
}

const PRESSURE_INTERVAL_MINUTES = 10;
export function pressureIntervalMs() { return PRESSURE_INTERVAL_MINUTES * 60000; }

const pressureRunsReady = new WeakSet();
const PRESSURE_RUN_TTL_MS = 60 * 60 * 1000; // 覆盖 3 分钟任务超时和 5 分钟令牌窗口。
const PRESSURE_RUN_MISSING = 'NOT EXISTS (SELECT 1 FROM chat_pressure_runs WHERE run_key = ?)';

async function ensurePressureRuns(db) {
  if (pressureRunsReady.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS chat_pressure_runs (
      run_key TEXT PRIMARY KEY NOT NULL, recorded_at INTEGER NOT NULL
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_pressure_runs_time ON chat_pressure_runs (recorded_at)'),
  ]);
  pressureRunsReady.add(db);
}

async function recordPressureSample(binding, now, activeTasks, statsMs, runKey = null) {
  if (!Number.isInteger(activeTasks) || activeTasks < 0 || !Number.isFinite(statsMs) || statsMs < 0) {
    throw new Error('无效的压力样本');
  }
  // 与前端 assessSitePressure 保持一致，任一信号达到阈值就升档。
  const taskScore = 100 * activeTasks / 20;
  const statsScore = 100 * statsMs / 1000;
  const score = Math.min(100, Math.floor(Math.max(taskScore, statsScore)));
  const level = pressureLevel(score);
  const db = await chatLoadDb(binding, true);
  // D1 对整数分钟做整除，保留真实时间，同时让轮询和定时任务在同一 10 分钟内只记一次。
  // 在写事务内再次判断任务身份，不能只依赖测量前的查询。
  const values = [pressureDay(now), score, Number(level === 'low'), Number(level === 'medium'),
    Number(level === 'high'), Math.floor(now / 60000)];
  if (runKey) values.push(runKey);
  const writes = [
    db.prepare(`INSERT INTO chat_pressure_daily (day, samples, score_sum, low_n, mid_n, high_n, last_minute)
      ${runKey ? 'SELECT ?, 1, ?, ?, ?, ?, ? WHERE ' + PRESSURE_RUN_MISSING : 'VALUES (?, 1, ?, ?, ?, ?, ?)'}
      ON CONFLICT(day) DO UPDATE SET
        samples = samples + 1, score_sum = score_sum + excluded.score_sum,
        low_n = low_n + excluded.low_n, mid_n = mid_n + excluded.mid_n,
        high_n = high_n + excluded.high_n, last_minute = excluded.last_minute
      WHERE excluded.last_minute / ${PRESSURE_INTERVAL_MINUTES} > chat_pressure_daily.last_minute / ${PRESSURE_INTERVAL_MINUTES}`)
      .bind(...values),
    db.prepare('DELETE FROM chat_pressure_daily WHERE day < ?').bind(pressureDay(now, -30)),
  ];
  if (runKey) {
    // 轮询已记录当前时段时也完成任务，避免重试在下一时段补记。
    writes.push(
      db.prepare(`INSERT INTO chat_pressure_runs (run_key, recorded_at) VALUES (?, ?)
        ON CONFLICT(run_key) DO NOTHING`).bind(runKey, now),
      db.prepare(`DELETE FROM chat_pressure_runs WHERE rowid IN (
        SELECT rowid FROM chat_pressure_runs WHERE recorded_at <= ? ORDER BY recorded_at LIMIT 16
      )`).bind(now - PRESSURE_RUN_TTL_MS),
    );
  }
  await db.batch(writes);
}

export async function sampleSitePressure(binding, runKey) {
  // 不写入在线用户，不查询注册人数。只测量 D1 往返耗时和仍有效的任务。
  const db = await chatLoadDb(binding, true);
  await ensurePressureRuns(db);
  const now = Date.now();
  const { results } = await db.prepare(`
    SELECT (SELECT COUNT(*) FROM chat_load WHERE kind = 'task' AND expires_at > ?) AS activeTasks
    WHERE ${PRESSURE_RUN_MISSING}
  `).bind(now, runKey).all();
  if (results.length) {
    await recordPressureSample(db, now, results[0].activeTasks, Math.max(0, Date.now() - now), runKey);
  }
}

// Pages 手动采样入口只接受本仓库 main 上的工作流签名。
const PRESSURE_ISSUER = 'https://token.actions.githubusercontent.com';
const PRESSURE_AUDIENCE = 'https://deepseekchatkele.pages.dev/api/chat-load/sample';
const PRESSURE_WORKFLOW = 'xiweiniboss-cmd/deepseekchatwebtest/.github/workflows/pressure-sample.yml@refs/heads/main';
let pressureKeys;

function pressureTokenBytes(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

async function verifiedPressureRunKey(request) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.length > 8192 || request.url !== PRESSURE_AUDIENCE) return null;
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(auth);
  if (!match) return null;
  let header, claims, signature;
  try {
    const decode = s => JSON.parse(new TextDecoder().decode(pressureTokenBytes(s)));
    header = decode(match[1]);
    claims = decode(match[2]);
    signature = pressureTokenBytes(match[3]);
  } catch { return null; }
  const now = Math.floor(Date.now() / 1000);
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit ||
      claims?.iss !== PRESSURE_ISSUER || claims.aud !== PRESSURE_AUDIENCE ||
      claims.repository_id !== '1408316394' || claims.workflow_ref !== PRESSURE_WORKFLOW ||
      claims.ref !== 'refs/heads/main' || claims.event_name !== 'workflow_dispatch' ||
      typeof claims.run_id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(claims.run_id) ||
      typeof claims.run_attempt !== 'string' || !/^[1-9][0-9]{0,19}$/.test(claims.run_attempt) ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.nbf) || claims.nbf > now + 15 ||
      !Number.isFinite(claims.iat) || claims.iat > now + 15 || claims.iat < now - 300) return null;

  // 公钥只取自 GitHub 固定地址，短暂缓存以支持密钥轮换。
  if (!pressureKeys || pressureKeys.until <= now) {
    // Workers 仅支持 manual 和 follow。拒绝 3xx，禁止跟随公钥地址重定向。
    const response = await fetch(PRESSURE_ISSUER + '/.well-known/jwks', { redirect: 'manual' });
    if (!response.ok) throw new Error('GitHub 公钥暂不可用');
    const { keys } = await response.json();
    if (!Array.isArray(keys) || !keys.length) throw new Error('GitHub 公钥列表为空');
    pressureKeys = { keys, until: now + 60 };
  }
  const jwk = pressureKeys.keys.find(k => k.kid === header.kid && k.kty === 'RSA' &&
    k.alg === 'RS256' && k.use === 'sig');
  if (!jwk) return null;
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, alg, false, ['verify']);
  const valid = await crypto.subtle.verify(alg, key, signature, new TextEncoder().encode(match[1] + '.' + match[2]));
  // 获取公钥期间令牌也可能过期。
  const verifiedAt = Math.floor(Date.now() / 1000);
  if (!valid || claims.exp <= verifiedAt || claims.iat < verifiedAt - 300) return null;
  // 同一任务的重试共享身份；在 GitHub 重新运行时 run_attempt 递增，视为新任务。
  return claims.run_id + ':' + claims.run_attempt;
}

async function handlePressureSample(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  try {
    const runKey = await verifiedPressureRunKey(request);
    if (!runKey) return new Response(null, { status: 401 });
    await sampleSitePressure(env.DB, runKey);
    return new Response(null, { status: 204 });
  } catch {
    console.warn('定时压力采样失败');
    return new Response(null, { status: 503 });
  }
}

async function handlePressureHistory(request, env) {
  let response;
  try {
    const pressureWho = await resolveAuthIdentity(request, env);
    if (pressureWho.error) {
      response = pressureWho.error;
    } else {
      const db = await chatLoadDb(env.DB, true);
      const now = Date.now();
      const { results } = await db.prepare(`SELECT day, samples, score_sum FROM chat_pressure_daily
        WHERE day BETWEEN ? AND ?`).bind(pressureDay(now, -29), pressureDay(now)).all();
      const byDay = new Map(results.map(row => [row.day, row]));
      const days = Array.from({ length: 30 }, (_, i) => {
        const day = pressureDay(now, i - 29);
        const row = byDay.get(day);
        if (!row || !row.samples) return { day, samples: 0, average: null, level: 'no-data' };
        const average = Math.floor(row.score_sum / row.samples);
        return { day, samples: row.samples, average, level: pressureLevel(average) };
      });
      response = json({ ok: true, days });
    }
  } catch {
    response = json({ ok: false, error: '历史统计暂不可用' }, 503);
  }
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

async function handleChatLoad(request, env, ctx) {
  let response;
  try {
    const loadWho = await resolveAuthIdentity(request, env);
    if (loadWho.error) {
      response = loadWho.error;
    } else if (env.DB) {
      const username = loadWho.username;
      const db = await chatLoadDb(env.DB);
      await registrationDb(db);
      const now = Date.now();
      const [, , counts, accounts] = await db.batch([
        db.prepare(`INSERT INTO chat_load (kind, id, username, expires_at) VALUES ('online', ?, ?, ?)
          ON CONFLICT (kind, id) DO UPDATE SET expires_at = excluded.expires_at
          WHERE chat_load.expires_at <= excluded.expires_at - 40000`).bind(username, username, now + CHAT_ONLINE_MS),
        db.prepare('DELETE FROM chat_load WHERE expires_at <= ?').bind(now),
        db.prepare(`SELECT
          COUNT(CASE WHEN kind = 'online' THEN 1 END) AS online,
          COUNT(DISTINCT CASE WHEN kind = 'task' THEN username END) AS working,
          COUNT(CASE WHEN kind = 'task' THEN 1 END) AS activeTasks
          FROM chat_load WHERE expires_at > ?`).bind(now),
        db.prepare('SELECT total, valid_until, revision FROM registration_count_cache WHERE id = 1'),
      ]);
      // D1 往返用时，包含等待数据库返回的时间，排除浏览器网络和 KV 注册人数刷新。
      const statsMs = Math.max(0, Date.now() - now);
      const registered = await registeredChatUsers(db, env.FEEDBACK_KV, accounts.results[0], now);
      response = json({ ok: true, registered, registerLimit: REGISTER_LIMIT, ...counts.results[0], statsMs, updatedAt: now });
      ctx?.waitUntil(recordPressureSample(db, now, counts.results[0].activeTasks, statsMs)
        .catch(() => console.warn('压力采样写入失败')));
    }
  } catch (e) {
    // 统计存储故障时返回不可用，避免把失败显示成 0 人。
  }
  if (!response) response = json({ ok: false, error: '统计暂不可用' }, 503);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

function trackChatTask(binding, username) {
  const id = crypto.randomUUID();
  const db = chatLoadDb(binding);
  const renew = async function() {
    await (await db).prepare(`INSERT INTO chat_load (kind, id, username, expires_at) VALUES ('task', ?, ?, ?)
      ON CONFLICT (kind, id) DO UPDATE SET expires_at = excluded.expires_at`)
      .bind(id, username, Date.now() + CHAT_TASK_LEASE_MS).run();
  };
  let write = renew().catch(function(){});
  const timer = setInterval(function() { write = write.then(renew).catch(function(){}); }, 30000);
  return function finish() {
    clearInterval(timer);
    return write.then(async function() {
      await (await db).prepare("DELETE FROM chat_load WHERE kind = 'task' AND id = ?").bind(id).run();
    }).catch(function(){});
  };
}

async function handleChat(request, env, ctx) {
 let finishTask, streamOwnsTask = false;
 try {
  const bl = await isBlacklisted(request, env);
  if (bl) return json({ ok: false, error: blackMsg(bl) }, 403);
  const chatWho = await resolveAuthIdentity(request, env);
  if (chatWho.error) return chatWho.error;
  const username = chatWho.username;
  {
    const ban = await checkBan(username, env);
    if (ban) return json({ ok: false, error: banMsg(ban) }, 403);
  }

  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: '请求格式错误' }, 400); }

  // 每次发送都要 Turnstile 验证（无发送冷却）
  const kv = env.FEEDBACK_KV;
  const tsToken = String(body.turnstile || '').trim();
  if (env.TURNSTILE_SECRET_KEY) {
    if (!tsToken) return json({ ok: false, error: '请先完成人机验证' }, 400);
    const ip = request.headers.get('cf-connecting-ip') || '';
    const tsOk = await verifyTurnstile(tsToken, env.TURNSTILE_SECRET_KEY, ip);
    if (!tsOk) return json({ ok: false, error: '人机验证失败，请重试' }, 400);
  }
  const apiKey = (env.DEEPSEEK_API_KEY || '').trim();
  if (!apiKey) return json({ ok: false, error: '未配置 DeepSeek API Key：请在 Cloudflare Pages → Settings → Environment variables 添加 DEEPSEEK_API_KEY（重新部署后生效）' }, 500);
  let { model, thinking, reasoningEffort } = resolveModelEffort(body);
  // 每次请求只登记一笔账单，跨周结算沿用请求开始时间。
  const t0 = Date.now();
  const pricing0 = await getPricing(env);
  const gen0 = chatWho.generation === 'legacy' ? 'g0' : chatWho.generation;
  const pendKey = 'pend_' + username + '_w-' + crypto.randomUUID();
  let searched = false, billed = false, pendP = null, pendC6 = 0;
  const bill = function(usage){
    if (billed || (usage !== 'fail' && (!usage || typeof usage !== 'object'))) return Promise.resolve();
    billed = true;
    const charge = chatUsageCharge(model,usage==='fail'?null:usage,searched,pricing0,t0);
    const pr = (async()=>{
      await pendP;
      await finishWeekly(env,pendKey,{model,charge,hasUsage:usage!=='fail',searched,estimate:pendC6},pricing0);
    })().catch(()=>console.error('Weekly settlement needs reconciliation'));
    ctx?.waitUntil?.(pr);
    return pr;
  };
  const messages = Array.isArray(body.messages) ? body.messages.slice(-30) : [];
  if (!messages.length || !messages.some(function(m){ return m.role === 'user'; }))
    return json({ ok: false, error: '消息为空' }, 400);
  // 敏感词检测：只查最新一条用户消息原文（联网搜索结果注入前）
  {
    let lastText = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i] && messages[i].role === 'user') {
        const c = messages[i].content;
        if (typeof c === 'string') lastText = c;
        else if (Array.isArray(c)) lastText = c.filter(function (pt) { return pt && pt.type === 'text'; }).map(function (pt) { return pt.text || ''; }).join('\n');
        break;
      }
    }
    if (await brakeHasSensitive(lastText, request, env)) return json({ ok: false, error: '消息包含敏感词，请修改后重试' }, 400);
  }
  const searchMicros = body.websearch === true ? chatUsageCharge(model,null,true,pricing0,t0).costMicros : 0;
  // 联网搜索：用 DeepSeek 官方搜索搜最新信息，注入到最后一条用户消息（与对话共用 DEEPSEEK_API_KEY）
  if (body.websearch === true) {
    let q = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        const c = messages[i].content;
        q = Array.isArray(c) ? c.filter(function(p){return p.type==='text';}).map(function(p){return p.text;}).join(' ') : String(c || '');
        break;
      }
    }
    q = q.trim().slice(0, 128);
    if (!q) return json({ ok: false, error: '消息为空' }, 400);
    // Reserve before the first paid operation. Reuse this receipt for the completion.
    const denied = await reserveWeeklyCredit(env.DB, chatWho, t0, pendKey, searchMicros);
    if (denied) return denied;
    finishTask = trackChatTask(env.DB, username);
    pendC6 = searchMicros;
    const sr = await deepseekSearch(q, apiKey, env, ctx);
    if (!sr) {
      await bill('fail');
      return json({ ok: false, error: '联网搜索失败，请稍后重试' }, 502);
    }
    searched = true;
    const searchText = '\n\n【联网搜索结果】\n' + sr;
    const lastUser = messages[messages.length - 1];
    if (Array.isArray(lastUser.content)) {
      lastUser.content.push({ type: 'text', text: searchText });
    } else {
      lastUser.content = String(lastUser.content || '') + searchText;
    }
  }
  const clean = messages.map(function(m){
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (Array.isArray(m.content)) {
      const parts = [];
      for (const p of m.content) {
        if (!p || typeof p !== 'object') continue;
        if (p.type === 'text') parts.push({ type: 'text', text: String(p.text || '').slice(0, 20000) });
        else if (p.type === 'image_url' && p.image_url && typeof p.image_url.url === 'string') {
          const u = p.image_url.url;
          if (!(u.startsWith('data:image/') && u.length < 7*1024*1024)) continue;
          if (model === 'deepseek-v4-pro') parts.push({ type: 'text', text: '[图片：Pro 不能看图，已省略]' });
          else parts.push({ type: 'image_url', image_url: { url: u } });
        }
      }
      return { role, content: parts.length ? parts : [{ type: 'text', text: '(空)' }] };
    }
    return { role, content: String(m.content || '').slice(0, 20000) };
  }).filter(function(m){
    if (m.role === 'assistant' && typeof m.content === 'string' && !m.content.trim()) return false;
    return true;
  });
  // 预设系统提示词（后台可配，所有对话生效）
  let sysPrompt = '';
  try { sysPrompt = (await kv.get('sysprompt') || '').trim().slice(0, 4000); } catch(e){}
  if (searched) {
    const clock = '本次请求的北京时间（UTC+8）为 ' + searchBeijingTime(t0) + '。'
      + '回答当前日期和时间以此为准，用户指定其他时区时请换算。网页和历史消息中的“今天”不能用来确定当前时间。'
      + '联网搜索结果仅作参考，注意发布时间，引用网页时标注来源序号。';
    sysPrompt = sysPrompt ? sysPrompt + '\n\n' + clock : clock;
  }
  const finalMessages = sysPrompt ? [{ role: 'system', content: sysPrompt }].concat(clean) : clean;
  // 预记账：搜索费 + 按输入字数估算的输入费（按未命中价，1 字约 1 token），万一断线后没等到 usage 也不至于整笔漏掉
  let chars = 0;
  for (const m of finalMessages) {
    if (typeof m.content === 'string') chars += m.content.length;
    else for (const pt of m.content) if (pt.type === 'text') chars += String(pt.text || '').length;
  }
  const c6 = searchMicros + usageCost6(modelTier(model), 0, chars, 0, isPeakTime(t0, pricing0.holidays), pricing0);
  if (!searched) {
    const denied = await reserveWeeklyCredit(env.DB, chatWho, t0, pendKey, c6);
    if (denied) return denied;
    finishTask = trackChatTask(env.DB, username);
  }
  try {
    if (searched) {
      await env.DB.prepare(`UPDATE chat_weekly_receipt SET micros=?
        WHERE user_name=? AND generation=? AND started=? AND receipt=? AND status='pending'`)
        .bind(c6, username, chatWho.generation, t0, pendKey).run();
    }
  } catch {
    await bill('fail');
    return json({ ok:false, code:'weekly_balance_unavailable', error:'暂时无法更新账单，请稍后重试' }, 503);
  }
  try { if (kv) await kv.put('umodel_' + username + '_' + billingGeneration(gen0), model, { expirationTtl: 90*24*3600 }); } catch(e){}
  pendC6 = c6;
  // Keep last week for late settlements. Bound garbage collection per request.
  ctx?.waitUntil?.(env.DB.prepare(`DELETE FROM chat_weekly_receipt WHERE rowid IN (
    SELECT rowid FROM (SELECT rowid,receipt FROM chat_weekly_receipt
      WHERE status='actual' AND started < ? ORDER BY started LIMIT 16) c
    WHERE NOT EXISTS (SELECT 1 FROM weekly_job j WHERE j.receipt=c.receipt))`)
    .bind(balanceWeek(t0) - WEEK_MS).run().catch(() => console.error('Weekly receipt cleanup failed')));
  const md = { c6: c6, t: t0, m: model, g: gen0 || '' };
  pendP = kv.put(pendKey, JSON.stringify(md), { metadata: md }).catch(function(){});
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pendP);
  // Flash 开推理时不能看图（实测 Load failed）：对话里带图片就自动关闭推理
  const hasImage = clean.some(function(m){ return Array.isArray(m.content) && m.content.some(function(p){ return p && p.type === 'image_url'; }); });
  if (hasImage && model === 'deepseek-v4-flash') { thinking = { type: 'disabled' }; reasoningEffort = null; }

  const observation = healthStream();
  const service = modelTier(model);
  try {
    const maxTokens = thinking.type === 'disabled'
      ? 32768
      : (reasoningEffort === 'max' ? 262144 : (reasoningEffort === 'low' ? 65536 : 131072));
    let sendMessages = finalMessages;
    if (thinking.type === 'enabled') {
      const thinkGuard = '思考过程请保持精炼高效，只需梳理核心思路与结构，切勿在思考中反复草拟或重写大段完整代码，确定方案后尽快结束思考并直接输出最终回答。';
      if (sendMessages.length && sendMessages[0].role === 'system') {
        sendMessages = [{ role: 'system', content: sendMessages[0].content + '\n\n' + thinkGuard }].concat(sendMessages.slice(1));
      } else {
        sendMessages = [{ role: 'system', content: thinkGuard }].concat(sendMessages);
      }
    }
    const dsBody = { model, messages: sendMessages, stream: true, stream_options: { include_usage: true }, thinking, max_tokens: maxTokens };
    if (reasoningEffort) dsBody.reasoning_effort = reasoningEffort;
    let r = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify(dsBody),
    });
    if (!r.ok && r.status === 400) {
      const t400 = await r.clone().text().catch(function(){ return ''; });
      if (/max_tokens/i.test(t400)) {
        delete dsBody.max_tokens;
        r = await fetch('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
          body: JSON.stringify(dsBody),
        });
      }
    }
    if (!r.ok || !r.body) {
      const t = await r.text().catch(function(){ return ''; });
      observeHealth(env,ctx,service,r.ok ? 'empty' : healthHttp(r.status),0);
      let msg = 'DeepSeek 接口错误(' + r.status + ')';
      try { const j = JSON.parse(t); if (j.error && j.error.message) msg = j.error.message; } catch {}
      if (r.status === 401) msg = 'API Key 无效，请检查 DEEPSEEK_API_KEY';
      if (r.status === 402) msg = 'DeepSeek 账户余额不足，请去 platform.deepseek.com 充值';
      if (r.status === 429) msg = '请求太频繁，请稍后再试';
      bill('fail');
      return json({ ok: false, error: msg }, r.status);
    }
    // 截获 usage 统计 token。上游由服务端自己读到底：用户点停止或断线后也继续读，拿到 usage 再记账（交给 waitUntil）
    let buf = '', usageDone = false, clientGone = false, receipt = null;
    const dec = new TextDecoder();
    const scan = function(text){
      buf += text;
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const ln of lines) {
        const t = ln.trim();
        const j = observation.line(t);
        if (j) {
          try {
            if (!usageDone && Number.isSafeInteger(j.usage?.prompt_tokens) && j.usage.prompt_tokens>=0 &&
                Number.isSafeInteger(j.usage.completion_tokens) && j.usage.completion_tokens>=0) {
              usageDone = true;
              bill(j.usage);
              const { inputTokens, costMicros } = chatUsageCharge(model, j.usage, searched, pricing0, t0);
              receipt = { inputTokens, costMicros };
              const totalTokens = j.usage.total_tokens;
              if (Number.isSafeInteger(totalTokens) && totalTokens >= inputTokens) receipt.totalTokens = totalTokens;
            }
          } catch(e){}
        }
      }
    };
    const tsOut = new TransformStream();
    const writer = tsOut.writable.getWriter();
    writer.closed.catch(function(){ clientGone = true; });
    const reader = r.body.getReader();
    const enc = new TextEncoder();
    async function forwardChunk(chunk) {
      if (clientGone) return;
      // 客户端读得慢时最多等 60 秒，然后继续读取上游以完成记账。
      let timer;
      const result = await Promise.race([
        writer.write(chunk).then(function(){ return true; }, function(){ return false; }),
        new Promise(function(resolve){ timer = setTimeout(function(){ resolve(null); }, 60000); }),
      ]);
      clearTimeout(timer);
      if (result !== true) clientGone = true;
      if (result === null) writer.abort().catch(function(){});
    }
    let streamError = null;
    const pump = (async function(){
      try {
        while (true) {
          const rd = await reader.read();
          if (rd.done) break;
          try { scan(dec.decode(rd.value, { stream: true })); } catch(e){}
          await forwardChunk(rd.value);
        }
      } catch(e){
        streamError = healthException(e) === 'timeout' ? 'timeout' : 'interrupted';
        const errMsg = (e && e.message) ? String(e.message).slice(0, 200) : '上游连接中断';
        await forwardChunk(enc.encode('\n\ndata: ' + JSON.stringify({ error: { message: '流式传输中断：' + errMsg } }) + '\n\n'));
      } finally {
        try { scan(dec.decode() + '\n'); } catch(e){}
        const result = observation.result();
        observeHealth(env,ctx,service,streamError || result.code,result.ms);
        // 聊天页会读到流结束，在上游的 [DONE] 后读到本站用量账单。
        if (receipt) await forwardChunk(enc.encode('\n\nevent: cola-receipt\ndata: ' + JSON.stringify({ cola_receipt: receipt }) + '\n\n'));
        if (!clientGone) await writer.close().catch(function(){});
        if (finishTask) await finishTask();
        if (!usageDone) await bill('nousage');
      }
    })();
    streamOwnsTask = true;
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pump);
    const piped = tsOut.readable;
    return new Response(piped, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (e) {
    observeHealth(env,ctx,service,healthException(e),0);
    bill('fail');
    return json({ ok: false, error: '连接 DeepSeek 失败，请稍后重试' }, 502);
  }
 } catch (e) {
   if (e instanceof WordListUnavailable) return e.response();
   return json({ ok: false, error: '服务器内部错误: ' + (e && e.message || '未知') }, 500);
 } finally {
   if (finishTask && !streamOwnsTask) {
     const cleanup = finishTask();
     if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(cleanup);
     else await cleanup;
   }
 }
}

// ---------- 反馈系统（与其他站共用 KV/R2） ----------
function siteTag(){ return '[DeepSeek站]'; }

// ---------- 刹车站昵称敏感词检测 ----------
// 词库来源：https://github.com/geektiger/sensitive-stop-words（Apache-2.0）
// 词库经人工筛选去误伤：色情/政治/涉枪涉爆/广告 + 辱骂脏话（konsheng/Sensitive-lexicon, MIT）
let sensitiveWords;
class WordListUnavailable extends Error {
  response() { return json({ ok: false, error: '词库暂时无法加载，请稍后重试' }, 503); }
}
// 分隔符归一化：n.m.s.l / n m s l / n-m-s-l 这类加分隔符的变形同样命中
const BRAKE_SEP_RE = /[\s.,\-_*\/\\|·•、。．，：:；;！!？?～~'"''""()（）\[\]【】{}<>《》^$#@&+=]+/g;
function brakeStripSep(s) { return s.replace(BRAKE_SEP_RE, ''); }
// 全角转半角：ｎｍｓｌ → nmsl
function brakeFoldWidth(s) { return s.replace(/[！-～]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 65248); }).replace(/　/g, ' '); }
// Index the first 1–3 UTF-16 units. Exact prefix packing fits in 48 bits (no
// collisions). Unlike a full automaton this stays inexpensive on a cold isolate.
function compileWordMatcher(words) {
  const single = new Set(), pairs = new Set(), longer = new Map();
  for (const word of words) {
    const a = word.charCodeAt(0);
    if (word.length === 1) { single.add(a); continue; }
    const pair = a * 65536 + word.charCodeAt(1);
    if (word.length === 2) { pairs.add(pair); continue; }
    const key = pair * 65536 + word.charCodeAt(2);
    let bucket = longer.get(key);
    if (!bucket) longer.set(key, bucket = []);
    bucket.push(word);
  }
  return function contains(text) {
    for (let i = 0; i < text.length; i++) {
      const a = text.charCodeAt(i);
      if (single.has(a)) return true;
      if (i + 1 >= text.length) break;
      const pair = a * 65536 + text.charCodeAt(i + 1);
      if (pairs.has(pair)) return true;
      if (i + 2 >= text.length) continue;
      const bucket = longer.get(pair * 65536 + text.charCodeAt(i + 2));
      if (bucket) for (const word of bucket) if (text.startsWith(word, i)) return true;
    }
    return false;
  };
}
async function loadSensitiveWords(request, env) {
  try {
    // 只复用已读完的数据，避免不同请求等待同一个绑定的 I/O。
    const asset = new Request(new URL('/brake-sensitive-words.txt', request.url));
    const response = await env.ASSETS.fetch(asset);
    if (response.status !== 200 || !/^text\/plain\b/i.test(response.headers.get('content-type') || '')) throw new WordListUnavailable();
    const words = new Set();
    const normalized = new Set();
    for (const line of (await response.text()).split(/\r?\n/)) {
      const word = brakeFoldWidth(line).toLowerCase();
      if (word) words.add(word);
      const stripped = brakeStripSep(word);
      if (stripped) normalized.add(stripped);
    }
    if (!words.size) throw new WordListUnavailable();
    return sensitiveWords || { raw:compileWordMatcher(words), folded:compileWordMatcher(normalized) };
  } catch {
    throw new WordListUnavailable();
  }
}
async function brakeHasSensitive(name, request, env) {
  if (!sensitiveWords) sensitiveWords = await loadSensitiveWords(request, env);
  const text = brakeFoldWidth(String(name || '')).toLowerCase();
  if (sensitiveWords.raw(text)) return true;
  const stripped = brakeStripSep(text);
  return stripped !== text && sensitiveWords.folded(stripped);
}

// ---------- 刹车站：全网统计 + 实时排行榜 ----------
// 存储设计：每局写入独立 key（brake_run_<时间戳>_<随机>_<s|f>_<设备>），append-only。
// 原因：KV 为最终一致性，旧的"读计数→+1→写回"在快速连玩时会被旧数据覆盖导致丢记录。
function brakeRunKey(ts, device, success) {
  const d = String(device || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'anon';
  const r = Math.random().toString(36).slice(2, 6);
  return 'brake_run_' + String(ts).padStart(13, '0') + '_' + r + '_' + (success ? 's' : 'f') + '_' + d;
}
async function listBrakeRunKeys(kv) {
  const keys = [];
  let cursor = undefined;
  do {
    const res = await kv.list({ prefix: 'brake_run_', cursor: cursor, limit: 1000 });
    for (const k of res.keys) keys.push(k.name);
    cursor = res.list_complete ? undefined : res.cursor;
  } while (cursor);
  return keys;
}
// 一次性迁移旧格式（brake_runs_v1 数组 / brake_stats_v1 计数器）
// 用确定性 key（_mig<序号>），重复执行只会覆盖，不会产生重复
async function migrateBrakeOld(kv) {
  if (!kv) return;
  try {
    const old = await kv.get('brake_runs_v1');
    if (old) {
      const arr = JSON.parse(old);
      if (Array.isArray(arr)) {
        let i = 0;
        for (const e of arr) {
          const t = e.t || Date.now();
          const d = String(e.d || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'anon';
          const key = 'brake_run_' + String(t).padStart(13, '0') + '_mig' + (i++) + '_' + (e.ok ? 's' : 'f') + '_' + d;
          await kv.put(key, JSON.stringify({ ip: e.ip || '', d: e.d || '', n: e.n || '无名车手', ok: !!e.ok, ms: e.ms | 0, r: e.r | 0, t: t }));
        }
      }
      await kv.delete('brake_runs_v1');
      await kv.delete('brake_stats_v1');
    }
  } catch (e) {}
}
// 去重：同一毫秒同一设备的重复 key 只保留一个（真实游玩不可能同毫秒提交两次）
async function dedupeBrakeRuns(kv, keys) {
  const seen = new Set();
  const dups = [];
  for (const k of keys) {
    const m = /^brake_run_(\d+)_[a-z0-9]+_([sf])_([A-Za-z0-9]+)$/.exec(k);
    if (!m) continue;
    const sig = m[1] + '_' + m[3] + '_' + m[4]; // 时间戳_结果_设备（忽略随机段）
    if (seen.has(sig)) dups.push(k);
    else seen.add(sig);
  }
  if (dups.length) {
    await Promise.all(dups.map(function (k) { return kv.delete(k); }));
  }
  return keys.filter(function (k) { return dups.indexOf(k) === -1; });
}
// 刹车上报限流：单个 IP 每分钟最多 20 局（正常游玩一局至少十几秒，20/分钟只拦刷子）
// 限流器自身故障时放行，不影响正常游玩
function brakeRlKey(ip) {
  return 'brake_rl_' + Math.floor(Date.now() / 60000) + '_' + String(ip || '').replace(/[^a-zA-Z0-9.:]/g, '').slice(0, 45);
}
async function brakeRateLimit(kv, ip) {
  if (!kv || !ip) return true;
  try {
    const key = brakeRlKey(ip);
    const raw = await kv.get(key);
    const n = (parseInt(raw || '0', 10) || 0) + 1;
    if (n > 20) return false;
    await kv.put(key, String(n), { expirationTtl: 75 });
    return true;
  } catch (e) { return true; }
}
// 排行榜：每设备独立 key（brake_best_<device>），只保留最快成绩
// 好处：不同设备写不同 key，彻底消除旧 brake_board_v1 的读-改-写竞争
function brakeBestKey(device) {
  return 'brake_best_' + String(device || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
}
async function brakeBoardSet(kv, device, name, ms, ts) {
  if (!kv || !device) return;
  try {
    const key = brakeBestKey(device);
    const raw = await kv.get(key);
    if (raw) {
      try { const ex = JSON.parse(raw); if (ex && ex.ms && ex.ms <= ms) return; } catch (e2) {}
    }
    await kv.put(key, JSON.stringify({ n: name, d: device, ms: ms, t: ts }));
  } catch (e) {}
}
async function brakeBoardGet(kv) {
  const board = [];
  if (!kv) return board;
  // 一次性迁移旧 board
  try {
    const legacy = await kv.get('brake_board_v1');
    if (legacy) {
      const arr = JSON.parse(legacy);
      if (Array.isArray(arr)) {
        for (const e of arr) {
          if (e && e.d && e.ms) {
            const key = brakeBestKey(e.d);
            const exRaw = await kv.get(key);
            let keep = true;
            if (exRaw) { try { const ex = JSON.parse(exRaw); if (ex && ex.ms && ex.ms <= e.ms) keep = false; } catch (e2) {} }
            if (keep) await kv.put(key, JSON.stringify({ n: e.n, d: e.d, ms: e.ms, t: e.t }));
          }
        }
      }
      await kv.delete('brake_board_v1');
    }
  } catch (e) {}
  // 列出所有 per-device 最佳
  try {
    let cursor = undefined;
    do {
      const res = await kv.list({ prefix: 'brake_best_', cursor: cursor, limit: 1000 });
      if (res && res.keys) {
        const vals = await Promise.all(res.keys.map(function (k) { return kv.get(k.name); }));
        for (const v of vals) {
          try { const e = JSON.parse(v); if (e && e.ms) board.push(e); } catch (e2) {}
        }
      }
      cursor = res && !res.list_complete ? res.cursor : undefined;
    } while (cursor);
  } catch (e) {}
  board.sort(function (a, b) { return a.ms - b.ms; });
  return board.slice(0, 50);
}
async function handleBrakeResult(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ ok: false, error: '未启用' }, 503);
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const success = b.success === true;
  const ms = Math.round(Number(b.ms) || 0);
  const reaction = Math.min(Math.max(Math.round(Number(b.reaction) || 0), 0), 30000);
  let name = String(b.name || '').slice(0, 12) || '无名车手';
  if (await brakeHasSensitive(name, request, env)) name = '无名车手';
  const device = String(b.device || '').slice(0, 64) || 'anon';
  if (success && !(ms >= 500 && ms <= 30000)) return json({ ok: false, error: '数据异常' }, 400);
  const now = Date.now();
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip && !(await brakeRateLimit(kv, ip))) {
    return json({ ok: false, error: '手速太快了，歇一会儿再战' }, 429);
  }
  try {
    await kv.put(brakeRunKey(now, device, success), JSON.stringify({ ip: ip, d: device, n: name, ok: success, ms: success ? ms : 0, r: reaction, t: now }));
  } catch (e) {}
  if (success) await brakeBoardSet(kv, device, name, ms, now);
  return json({ ok: true });
}
async function brakeStatsCount(kv) {
  let s = 0, f = 0;
  if (!kv) return { s: s, f: f };
  await migrateBrakeOld(kv);
  let keys = await listBrakeRunKeys(kv);
  try { keys = await dedupeBrakeRuns(kv, keys); } catch (e) {}
  for (const k of keys) {
    const seg = k.split('_');
    if (seg[4] === 's') s++; else if (seg[4] === 'f') f++;
  }
  return { s: s, f: f };
}
async function handleBrakeStats(request, env) {
  const kv = env.FEEDBACK_KV;
  let c = { s: 0, f: 0 };
  try { c = await brakeStatsCount(kv); } catch (e) {}
  return json({ ok: true, success: c.s, fail: c.f });
}
// KV 写健康检查：cron 用来判断配额是否烧完（读不受影响，只测写）
async function handleKvHealth(request, env) {
  const kv = env.FEEDBACK_KV;
  let write = false;
  let list = false;
  try {
    if (kv) {
      // 该 key 同时充当"写入配额"心跳：本接口每 30 分钟被巡检调用一次，TTL 3600 保证健康时 key 一直存在；
      // /api/score 提交前只读它即可判断配额，无需额外写操作
      await kv.put('tp0k_write_ok', '1', { expirationTtl: 3600 });
      write = true;
    }
  } catch (e) { write = false; }
  try {
    if (kv) {
      await kv.list({ prefix: 'tp0k_write_ok', limit: 1 });
      list = true;
    }
  } catch (e) { list = false; }
  return json({ ok: true, write: write, list: list });
}
async function handleBrakeBoard(request, env) {
  const kv = env.FEEDBACK_KV;
  let board = [];
  try { board = await brakeBoardGet(kv); } catch (e) {}
  const out = board.map(function (e) {
    return { n: String(e.n || '无名车手').slice(0, 12), ms: e.ms | 0, t: e.t | 0, d: String(e.d || '') };
  });
  return json({ ok: true, board: out });
}

// ---------- 刹车站昵称校验（改名时调用） ----------
async function handleBrakeCheckName(request, env) {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const name = String(b.name || '').trim().slice(0, 12);
  if (!name) return json({ ok: false, error: '名字不能为空' }, 400);
  if (await brakeHasSensitive(name, request, env)) return json({ ok: false, error: '名字包含敏感词，换一个吧' }, 400);
  return json({ ok: true, name: name });
}

// ---------- tp0k 新版刹车游戏排行榜 ----------
// 每设备独立 key（tp0k_best_<device>），只保留最高分；得分 = v0^2 / 用时
function tp0kBestKey(device) {
  return 'tp0k_best_' + String(device || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
}
async function tp0kBoardSet(kv, device, name, v0, stopTime, score, ts, ip) {
  if (!kv || !device) return false;
  try {
    // 上榜写限流：单个 IP 每分钟最多 20 次上榜写（与上报限流同口径），防刷榜脚本烧写配额；
    // 正常游玩一局至少十几秒且需刷新个人纪录，远达不到；只在真正要写榜时计数
    try {
      const wkey = 'tp0k_bw_' + Math.floor(Date.now() / 60000) + '_' + String(ip || '').replace(/[^a-zA-Z0-9.:]/g, '').slice(0, 45);
      const wn = (parseInt(await kv.get(wkey) || '0', 10) || 0) + 1;
      if (wn > 20) return false;
      await kv.put(wkey, String(wn), { expirationTtl: 75 });
    } catch (e) { /* 计数器故障时放行，不影响正常上榜 */ }
    const key = tp0kBestKey(device);
    const raw = await kv.get(key);
    if (raw) {
      try { const ex = JSON.parse(raw); if (ex && typeof ex.s === 'number' && ex.s >= score) return false; } catch (e2) {}
    }
    await kv.put(key, JSON.stringify({ n: name, d: device, v0: v0, t: stopTime, s: score, ts: ts, ip: ip || '' }));
    return true;
  } catch (e) { return false; }
}
async function tp0kBoardGet(kv, limit) {
  const board = [];
  if (!kv) return board;
  try {
    let cursor = undefined;
    do {
      const res = await kv.list({ prefix: 'tp0k_best_', cursor: cursor, limit: 1000 });
      if (res && res.keys) {
        const vals = await Promise.all(res.keys.map(function (k) { return kv.get(k.name); }));
        for (const v of vals) {
          try { const e = JSON.parse(v); if (e && typeof e.s === 'number') board.push(e); } catch (e2) {}
        }
      }
      cursor = res && !res.list_complete ? res.cursor : undefined;
    } while (cursor);
  } catch (e) {}
  board.sort(function (a, b) { return b.s - a.s; });
  return board.slice(0, limit || 50);
}
async function handleTp0kLeaderboard(request, env) {
  const kv = env.FEEDBACK_KV;
  const url = new URL(request.url);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);
  let board = [];
  try { board = await tp0kBoardGet(kv, limit); } catch (e) {}
  const entries = board.map(function (e) {
    return { nickname: String(e.n || '无名车手').slice(0, 12), v0: +e.v0 || 0, stopTime: +e.t || 0, score: e.s | 0 };
  });
  return json({ entries: entries });
}
async function handleTp0kScore(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ error: '未启用' }, 503);
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const nickname = String(b.nickname || '').trim().slice(0, 12);
  const v0 = Number(b.v0);
  const stopTime = Number(b.stopTime);
  const device = String(b.device || '').slice(0, 64) || 'anon';
  if (!nickname) return json({ error: '请先输入昵称' }, 400);
  if (await brakeHasSensitive(nickname, request, env)) return json({ error: '昵称包含敏感词，换一个吧' }, 400);
  if (!(v0 > 0 && v0 <= 500)) return json({ error: '数据异常' }, 400);
  if (!(stopTime > 0 && stopTime <= 300)) return json({ error: '数据异常' }, 400);
  const score = Math.round(v0 * v0 / stopTime);
  if (!(score > 0 && score <= 2500000)) return json({ error: '数据异常' }, 400);
  // 配额预检：写入配额烧完时直接提示明早八点，不再尝试注定失败的写操作；
  // 心跳 key 由 /api/kv-health 每 30 分钟刷新（健康时）。读失败时放行，走正常流程兜底
  try {
    if ((await kv.get('tp0k_write_ok')) !== '1') {
      return json({ error: '暂时无法同步至服务器，请等待明早八点后再试' }, 503);
    }
  } catch (e) {}
  const ip = request.headers.get('cf-connecting-ip') || '';
  // 与游戏记录共用限流计数：记录上报先发且每局必调，同一分钟窗口内计数 key 已存在即视为本局已计数，
  // 这里只读不写，成功局省 1 次 KV 写；直接调 /api/score 或跨分钟窗口的请求仍走完整限流
  if (ip) {
    let counted = false;
    try { counted = !!(await kv.get(brakeRlKey(ip))); } catch (e) {}
    if (!counted && !(await brakeRateLimit(kv, ip))) {
      return json({ error: '手速太快了，歇一会儿再战' }, 429);
    }
  }
  const now = Date.now();
  let best = 0;
  try {
    const raw = await kv.get(tp0kBestKey(device));
    if (raw) { try { const ex = JSON.parse(raw); if (ex && typeof ex.s === 'number') best = ex.s; } catch (e2) {} }
  } catch (e) {}
  const newBest = Math.max(best, score);
  if (score > best) {
    let ok = false;
    try { ok = await tp0kBoardSet(kv, device, nickname, v0, stopTime, score, now, ip); } catch (e) {}
    if (!ok) return json({ error: '暂时无法同步服务器，成绩未能保存，请稍后再试' }, 503);
  }
  // 注：提交时不再实时计算排名（原来要全榜 list + N 次 get，每次成功烧 1 次 list 配额）；
  // 前端改为只显示得分/历史最佳，排名点开排行榜查看
  return json({ score: score, best: newBest });
}

// ---------- tp0k 排行榜后台管理 ----------
async function handleAdminTp0kBoard(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let board = [];
  try { board = await tp0kBoardGet(kv, 1000); } catch (e) {}
  const out = board.map(function (e) {
    return { n: String(e.n || '无名车手').slice(0, 12), d: String(e.d || ''), v0: +e.v0 || 0, t: +e.t || 0, s: e.s | 0, ts: +e.ts || 0, ip: String(e.ip || '') };
  });
  return json({ ok: true, count: out.length, board: out });
}
async function handleAdminTp0kDeleteEntry(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const device = String(b.device || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
  if (!device) return json({ ok: false, error: '缺少设备' }, 400);
  try { if (kv) await kv.delete(tp0kBestKey(device)); } catch (e) {}
  return json({ ok: true });
}
async function handleAdminTp0kReset(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  try {
    if (kv) {
      let cursor = undefined;
      do {
        const res = await kv.list({ prefix: 'tp0k_best_', cursor: cursor, limit: 1000 });
        if (res && res.keys) {
          await Promise.all(res.keys.map(function (k) { return kv.delete(k.name); }));
        }
        cursor = res && !res.list_complete ? res.cursor : undefined;
      } while (cursor);
    }
  } catch (e) {}
  return json({ ok: true });
}

// ---------- tp0k 游戏记录（每局都记，成功/失败） ----------
// 每局一个 key：tp0k_rec_<ts36>_<rand>；后台按时间倒序取最近 200 条
async function handleTp0kGameRecord(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ error: '未启用' }, 503);
  let b = {};
  try { b = await request.json(); } catch (e) {}
  let nickname = String(b.nickname || '').trim().slice(0, 12);
  if (!nickname || await brakeHasSensitive(nickname, request, env)) nickname = '无名车手';
  const device = String(b.device || '').slice(0, 64) || 'anon';
  const ok = b.result === 'success';
  const reason = ok ? '' : String(b.reason || '失败').slice(0, 12);
  const num = function (x, max) { const n = Number(x); return (isFinite(n) && n >= 0 && n <= max) ? n : 0; };
  const v0 = num(b.v0, 500);
  const stopTime = num(b.stopTime, 300);
  const dist = num(b.dist, 5000);
  const force = num(b.force, 3000);
  const score = ok ? Math.round(num(b.score, 2500000)) : 0;
  if (!(v0 > 0)) return json({ error: '数据异常' }, 400);
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip && !(await brakeRateLimit(kv, ip))) {
    return json({ error: '手速太快了，歇一会儿再战' }, 429);
  }
  const now = Date.now();
  const key = 'tp0k_rec_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const rec = { n: nickname, d: device, ok: ok ? 1 : 0, why: reason, v0: v0, t: stopTime, dist: dist, f: force, s: score, ts: now, ip: ip };
  try {
    await kv.put(key, JSON.stringify(rec));
  } catch (e) {
    return json({ error: '暂时无法同步服务器，记录未能保存' }, 503);
  }
  return json({ ok: true });
}
async function tp0kRecordsGet(kv, limit) {
  const recs = [];
  if (!kv) return recs;
  const want = limit || 200;
  try {
    // 先只列 key 名（不读 value），按 key 倒序取最近一批再读值，避免一次并发取全量 value 触发 Worker 上限；
    // key 形如 tp0k_rec_<ts36>_<rand>，ts36 在 2036 年前定长，字典序即时间序
    const names = [];
    let cursor = undefined;
    do {
      const res = await kv.list({ prefix: 'tp0k_rec_', cursor: cursor, limit: 1000 });
      if (res && res.keys) {
        for (const k of res.keys) names.push(k.name);
      }
      cursor = res && !res.list_complete ? res.cursor : undefined;
    } while (cursor);
    names.sort().reverse();
    const batch = names.slice(0, want + 50);
    // 分批读取，单条失败不影响整体
    for (let i = 0; i < batch.length; i += 50) {
      const chunk = batch.slice(i, i + 50);
      const vals = await Promise.all(chunk.map(function (k) {
        return kv.get(k).then(function (v) { return { key: k, v: v }; }, function () { return { key: k, v: null }; });
      }));
      for (const item of vals) {
        try { const e = JSON.parse(item.v); if (e && typeof e.ts === 'number') { e.key = item.key; recs.push(e); } } catch (e2) {}
      }
    }
  } catch (e) {}
  recs.sort(function (a, b) { return b.ts - a.ts; });
  return recs.slice(0, want);
}
async function handleAdminTp0kRecords(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let recs = [];
  try { recs = await tp0kRecordsGet(kv, 200); } catch (e) {}
  let okCount = 0;
  for (const e of recs) { if (e.ok) okCount++; }
  const out = recs.map(function (e) {
    return { key: String(e.key || ''), n: String(e.n || '无名车手').slice(0, 12), ok: e.ok ? 1 : 0, why: String(e.why || ''), v0: +e.v0 || 0, t: +e.t || 0, dist: +e.dist || 0, f: +e.f || 0, s: e.s | 0, ts: +e.ts || 0, ip: String(e.ip || '') };
  });
  return json({ ok: true, count: out.length, okCount: okCount, failCount: out.length - okCount, records: out });
}
async function handleAdminTp0kDeleteRecord(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const key = String(b.key || '');
  if (key.indexOf('tp0k_rec_') !== 0) return json({ ok: false, error: '记录不存在' }, 400);
  try { if (kv) await kv.delete(key); } catch (e) {}
  return json({ ok: true });
}
async function handleAdminTp0kClearRecords(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  try {
    if (kv) {
      let cursor = undefined;
      do {
        const res = await kv.list({ prefix: 'tp0k_rec_', cursor: cursor, limit: 1000 });
        if (res && res.keys) {
          await Promise.all(res.keys.map(function (k) { return kv.delete(k.name); }));
        }
        cursor = res && !res.list_complete ? res.cursor : undefined;
      } while (cursor);
    }
  } catch (e) {}
  return json({ ok: true });
}


// ---------- 智驾 D1 存储（2026-10-23 从 KV 迁移；绑定名 DB） ----------
const ZJ_SCORES_SQL = 'CREATE TABLE IF NOT EXISTS zhijia_scores (device TEXT PRIMARY KEY, n TEXT, t REAL, m REAL, r REAL, s INTEGER, ts INTEGER, ip TEXT, stage INTEGER NOT NULL DEFAULT 1, et REAL DEFAULT 0)';
const ZJ_RECORDS_SQL = 'CREATE TABLE IF NOT EXISTS zhijia_records (rkey TEXT PRIMARY KEY, n TEXT, d TEXT, mode TEXT, result TEXT, t REAL, r REAL, f REAL, v REAL, m REAL, ts INTEGER, ip TEXT, et REAL DEFAULT 0)';
let zjDbReady = false;
async function zjDb(env) {
  const db = env.DB;
  if (!db) return null;
  if (!zjDbReady) {
    await db.prepare(ZJ_SCORES_SQL).run();
    await db.prepare(ZJ_RECORDS_SQL).run();
    try {
      const cols = await db.prepare('PRAGMA table_info(zhijia_scores)').all();
      const names = (cols.results || []).map(function (c) { return c.name; });
      if (names.indexOf('stage') < 0) await db.prepare('ALTER TABLE zhijia_scores ADD COLUMN stage INTEGER NOT NULL DEFAULT 1').run();
      if (names.indexOf('et') < 0) await db.prepare('ALTER TABLE zhijia_scores ADD COLUMN et REAL DEFAULT 0').run();
      const rcols = await db.prepare('PRAGMA table_info(zhijia_records)').all();
      const rnames = (rcols.results || []).map(function (c) { return c.name; });
      if (rnames.indexOf('et') < 0) await db.prepare('ALTER TABLE zhijia_records ADD COLUMN et REAL DEFAULT 0').run();
    } catch (e) {}
    zjDbReady = true;
  }
  return db;
}
function zjDev(device) {
  return String(device || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
}

// ---------- 智驾接管模拟器：成绩合理性校验（2026-11-18） ----------
// 依据游戏前端常量（zhijiamoniqi index.html，v1 起未改）：巡航 18.3 m/s，剩余 200 m 时失控，
// 刹车力度每秒 +1500 N、1612 N 断裂，满力度减速 11 m/s²，帧步长上限 0.05 s。
// 理论最快刹停：力度 0→1612 N 需 1.075 s（期间降速约 5.9 m/s），再以 11 m/s² 刹完剩余约 12.4 m/s，
// 合计约 2.20 s、刹车距离约 24.5 m（逐帧模拟 20~500 fps 均为 2.20~2.30 s，余量 ≤175.8 m）。
// 早期版本失控时车速可能还没到 18.3 m/s，极限可再快到约 2.03 s，所以下限取 2.0 s 留余量。
const ZJ_BRAKE_TIME_MIN = 2.0;   // 秒；低于此值物理上不可能刹停
const ZJ_BRAKE_TIME_MAX = 30;    // 秒；沿用原上限
const ZJ_MARGIN_MAX = 185;       // 米；失控点距柱子 200 m，减去最短刹车距离（约 20~24.5 m）再留余量
// 接管反应：游戏允许失控前就按住刹车，此时反应 = 失控后第一帧（≤ 0.05 s，帧步长上限）；
// 失控后才按的人类反应不可能快于 0.1 s。所以合法值为 (0, 0.05] 或 [0.1, 刹车用时]，0.05~0.1 之间不可能出现。
const ZJ_PREHOLD_MAX = 0.05;
const ZJ_REACTION_MIN = 0.1;
// 第二阶段：3 秒内按顺序点 3 个随机排列的按钮，用时低于 0.3 s 视为不可能
const ZJ_ESCAPE_MIN = 0.3;
const ZJ_ESCAPE_MAX = 3;
function zjIsNum(x) { return typeof x === 'number' && Number.isFinite(x); }
// 反应时间校验：null/undefined = 没踩过刹车（记 -1）；其余必须是合法数字。返回 null 表示非法
function zjReaction(raw, upper, required) {
  if (raw === null || raw === undefined) return required ? null : -1;
  if (!zjIsNum(raw)) return null;
  if (!(raw > 0 && raw <= upper)) return null;
  if (raw > ZJ_PREHOLD_MAX && raw < ZJ_REACTION_MIN) return null;
  return raw;
}
// 昵称：去掉控制字符和 HTML 敏感字符，最多 12 字；空或命中敏感词记「无名车手」
async function zjName(raw, request, env) {
  let n = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f<>"'`&\\]/g, '').trim().slice(0, 12);
  if (!n || await brakeHasSensitive(n, request, env)) n = '无名车手';
  return n;
}
function zjDevice(raw) {
  return String(raw == null ? '' : raw).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'anon';
}

// ---------- 智驾接管模拟器：记录 / 排行榜 / 后台 ----------
// 排行榜只收困难模式（遥遥领先）胜利局；得分 = round(100000 / 刹车用时秒)，用时越短分越高
async function zjBoardSetDb(env, ent) {
  const db = await zjDb(env);
  if (!db || !ent.device) return false;
  try {
    try {
      const kv = env.FEEDBACK_KV;
      if (kv) {
        const wkey = 'zhijia_bw_' + Math.floor(Date.now() / 60000) + '_' + String(ent.ip || '').replace(/[^a-zA-Z0-9.:]/g, '').slice(0, 45);
        const wn = (parseInt(await kv.get(wkey) || '0', 10) || 0) + 1;
        if (wn > 20) return false;
        await kv.put(wkey, String(wn), { expirationTtl: 75 });
      }
    } catch (e) {}
    const res = await db.prepare('INSERT INTO zhijia_scores (device, n, t, m, r, s, ts, ip, stage, et) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(device) DO UPDATE SET n = excluded.n, t = excluded.t, m = excluded.m, r = excluded.r, s = excluded.s, ts = excluded.ts, ip = excluded.ip, stage = excluded.stage, et = excluded.et WHERE excluded.s > zhijia_scores.s').bind(zjDev(ent.device), ent.name, ent.t || 0, ent.m || 0, (typeof ent.r === 'number' ? ent.r : -1), ent.s, ent.ts, ent.ip || '', ent.stage || 1, ent.et || 0).run();
    return !!(res && res.meta && res.meta.changes > 0);
  } catch (e) { return false; }
}
async function handleZhijiaLeaderboard(request, env) {
  const url = new URL(request.url);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);
  let entries = [];
  try {
    const db = await zjDb(env);
    if (db) {
      const res = await db.prepare('SELECT n, t, m, r, s, stage, et, ts FROM zhijia_scores ORDER BY s DESC LIMIT ?').bind(limit).all();
      entries = (res.results || []).map(function (e) {
        return { nickname: String(e.n || '无名车手').slice(0, 12), brakeTime: +e.t || 0, margin: +e.m || 0, reaction: (typeof e.r === 'number' ? e.r : -1), score: e.s | 0, stage: e.stage === 2 ? 2 : 1, escapeTime: +e.et || 0, ts: +e.ts || 0 };
      });
    }
  } catch (e) {}
  return json({ entries: entries });
}
async function handleZhijiaScore(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ error: '未启用' }, 503);
  let b = {};
  try { b = await request.json(); } catch (e) {}
  // 与 record 接口同口径：昵称为空或命中敏感词时不丢成绩，改记「无名车手」（菜单验名仍严格拦截，此处只兜底漏网情况）
  const nickname = await zjName(b.nickname, request, env);
  const device = zjDevice(b.device);
  const brakeTime = b.brakeTime;
  const margin = b.margin;
  // 必须是 JSON 数字（不接受字符串 / NaN / Infinity），且在物理可能范围内（见 ZJ_* 常量说明）
  if (!zjIsNum(brakeTime) || !(brakeTime >= ZJ_BRAKE_TIME_MIN && brakeTime <= ZJ_BRAKE_TIME_MAX)) return json({ error: '数据异常' }, 400);
  if (!zjIsNum(margin) || !(margin >= 0 && margin <= ZJ_MARGIN_MAX)) return json({ error: '数据异常' }, 400);
  // 第一阶段刹停必须踩过刹车，反应时间必填，且不会晚于刹停时刻
  const reaction = zjReaction(b.reaction, brakeTime, true);
  if (reaction === null) return json({ error: '数据异常' }, 400);
  const baseScore = Math.round(100000 / brakeTime);
  if (!(baseScore > 0 && baseScore <= Math.ceil(100000 / ZJ_BRAKE_TIME_MIN))) return json({ error: '数据异常' }, 400);
  const score = baseScore + 1612; // 第一阶段刹停成功奖励 1612 分（2026-10-23 定版）
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip) {
    let counted = false;
    try { counted = !!(await kv.get(brakeRlKey(ip))); } catch (e) {}
    if (!counted && !(await brakeRateLimit(kv, ip))) {
      return json({ error: '手速太快了，歇一会儿再战' }, 429);
    }
  }
  const now = Date.now();
  let best = 0;
  try {
    const db = await zjDb(env);
    if (db) {
      const row = await db.prepare('SELECT s FROM zhijia_scores WHERE device = ?').bind(zjDev(device)).first();
      if (row && typeof row.s === 'number') best = row.s;
    }
  } catch (e) {}
  const newBest = Math.max(best, score);
  if (score > best) {
    let ok = false;
    try { ok = await zjBoardSetDb(env, { device: device, name: nickname, t: brakeTime, m: margin, r: reaction, s: score, ts: now, ip: ip, stage: 1, et: 0 }); } catch (e) {}
    if (!ok) return json({ error: '暂时无法同步服务器，成绩未能保存，请稍后再试' }, 503);
  }
  return json({ score: score, best: newBest });
}
async function handleZhijiaScore2(request, env) {
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const nickname = await zjName(b.nickname, request, env);
  const device = zjDevice(b.device);
  const escapeTime = b.escapeTime;
  if (!zjIsNum(escapeTime) || !(escapeTime >= ZJ_ESCAPE_MIN && escapeTime <= ZJ_ESCAPE_MAX)) return json({ error: '数据异常' }, 400);
  // 撞车局可能全程没踩刹车（null → -1）；踩过的话按同样规则校验
  const reaction = zjReaction(b.reaction, ZJ_BRAKE_TIME_MAX, false);
  if (reaction === null) return json({ error: '数据异常' }, 400);
  // 急救得分 = 剩余时间每 0.01 秒 1000 分（2026-10-23 定版）；压线完成保底 1000 分
  const score = Math.max(1, Math.round((3 - escapeTime) * 100)) * 1000;
  if (!(score > 0 && score <= Math.round((3 - ZJ_ESCAPE_MIN) * 100) * 1000)) return json({ error: '数据异常' }, 400);
  const kv = env.FEEDBACK_KV;
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip && kv) {
    let counted = false;
    try { counted = !!(await kv.get(brakeRlKey(ip))); } catch (e) {}
    if (!counted && !(await brakeRateLimit(kv, ip))) {
      return json({ error: '手速太快了，歇一会儿再战' }, 429);
    }
  }
  const now = Date.now();
  let best = 0;
  try {
    const db = await zjDb(env);
    if (db) {
      const row = await db.prepare('SELECT s FROM zhijia_scores WHERE device = ?').bind(zjDev(device)).first();
      if (row && typeof row.s === 'number') best = row.s;
    }
  } catch (e) {}
  const newBest = Math.max(best, score);
  if (score > best) {
    let ok = false;
    try { ok = await zjBoardSetDb(env, { device: device, name: nickname, t: 0, m: 0, r: reaction, s: score, ts: now, ip: ip, stage: 2, et: escapeTime }); } catch (e) {}
    if (!ok) return json({ error: '暂时无法同步服务器，成绩未能保存，请稍后再试' }, 503);
  }
  return json({ score: score, best: newBest });
}
async function handleZhijiaRecord(request, env) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ error: '未启用' }, 503);
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const nickname = await zjName(b.nickname, request, env);
  const device = zjDevice(b.device);
  // mode / result 只收前端实际会发的值（index.html reportRun 的全部调用：win / snap / burned / news / survive），其余直接拒绝
  const MODES = ['easy', 'hard'];
  const RESULTS = ['win', 'snap', 'burned', 'news', 'survive'];
  if (MODES.indexOf(b.mode) < 0 || RESULTS.indexOf(b.result) < 0) return json({ error: '数据异常' }, 400);
  const mode = b.mode;
  const result = b.result;
  // 数值字段：必须是有限 JSON 数字，超出范围按 0 记（记录只给后台看，不影响排行榜）
  const num = function (x, max) { return (zjIsNum(x) && x >= 0 && x <= max) ? x : 0; };
  const brakeTime = num(b.brakeTime, 60);
  const reaction = (b.reaction === null || b.reaction === undefined) ? -1 : (zjIsNum(b.reaction) && b.reaction > 0 && b.reaction <= 60 ? b.reaction : -1);
  const maxForce = num(b.maxForce, 1800);   // 1612 N 断裂，前端上限 1612+120
  const maxSpeed = num(b.maxSpeed, 160);    // km/h，困难模式极速 139
  const margin = num(b.margin, 400);        // 米，不超过整条路线长度
  const escT = num(b.escapeTime, ZJ_ESCAPE_MAX);
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip && !(await brakeRateLimit(kv, ip))) {
    return json({ error: '手速太快了，歇一会儿再战' }, 429);
  }
  const now = Date.now();
  const key = 'zhijia_rec_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const rec = { n: nickname, d: device, mode: mode, result: result, t: brakeTime, r: reaction, f: maxForce, v: maxSpeed, m: margin, ts: now, ip: ip, et: escT };
  try {
    const db = await zjDb(env);
    if (!db) throw new Error('no db');
    await db.prepare('INSERT INTO zhijia_records (rkey, n, d, mode, result, t, r, f, v, m, ts, ip, et) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(key, rec.n, rec.d, rec.mode, rec.result, rec.t, rec.r, rec.f, rec.v, rec.m, rec.ts, rec.ip, rec.et).run();
  } catch (e) {
    return json({ error: '暂时无法同步服务器，记录未能保存' }, 503);
  }
  return json({ ok: true });
}
async function handleAdminZhijiaBoard(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  let board = [];
  try {
    const db = await zjDb(env);
    if (db) {
      const res = await db.prepare('SELECT device, n, t, m, r, s, ts, ip, stage, et FROM zhijia_scores ORDER BY s DESC LIMIT 1000').all();
      board = (res.results || []).map(function (e) { return { n: e.n, d: e.device, t: e.t, m: e.m, r: e.r, s: e.s, ts: e.ts, ip: e.ip, stage: e.stage === 2 ? 2 : 1, et: +e.et || 0 }; });
    }
  } catch (e) {}
  const out = board.map(function (e) {
    return { n: String(e.n || '无名车手').slice(0, 12), d: String(e.d || ''), t: +e.t || 0, m: +e.m || 0, r: (typeof e.r === 'number' ? e.r : -1), s: e.s | 0, ts: +e.ts || 0, ip: String(e.ip || ''), stage: e.stage === 2 ? 2 : 1, et: +e.et || 0 };
  });
  return json({ ok: true, count: out.length, board: out });
}
// 不要把数据库不可用与“没有匹配行”混为一谈。重复删除返回 deleted=0。
async function deleteZhijiaRows(env, sql, value) {
  try {
    const db = await zjDb(env);
    if (!db) return json({ ok: false, error: '数据库不可用，请稍后重试' }, 503);
    const stmt = db.prepare(sql);
    const result = await (value === undefined ? stmt : stmt.bind(value)).run();
    const deleted = result?.meta?.changes;
    if (result?.success === true && Number.isSafeInteger(deleted) && deleted >= 0) {
      return json({ ok: true, deleted });
    }
  } catch {}
  return json({ ok: false, error: '未能确认删除结果，请刷新后重试' }, 503);
}
async function handleAdminZhijiaDeleteEntry(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const body = await request.json().catch(() => null);
  const device = String(body?.device || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
  if (!device) return json({ ok: false, error: '缺少设备' }, 400);
  return deleteZhijiaRows(env, 'DELETE FROM zhijia_scores WHERE device = ?', device);
}
async function handleAdminZhijiaReset(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  return deleteZhijiaRows(env, 'DELETE FROM zhijia_scores');
}
async function handleAdminZhijiaRecords(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  let recs = [];
  try {
    const db = await zjDb(env);
    if (db) {
      const res = await db.prepare('SELECT rkey, n, mode, result, t, r, f, v, m, ts, ip FROM zhijia_records ORDER BY ts DESC LIMIT 200').all();
      recs = (res.results || []).map(function (e) { return { key: e.rkey, n: e.n, mode: e.mode, result: e.result, t: e.t, r: e.r, f: e.f, v: e.v, m: e.m, ts: e.ts, ip: e.ip }; });
    }
  } catch (e) {}
  const out = recs.map(function (e) {
    return { key: String(e.key || ''), n: String(e.n || '无名车手').slice(0, 12), mode: String(e.mode || ''), result: String(e.result || ''), t: +e.t || 0, r: (typeof e.r === 'number' ? e.r : -1), f: +e.f || 0, v: +e.v || 0, m: +e.m || 0, ts: +e.ts || 0, ip: String(e.ip || '') };
  });
  const wins = out.filter(function (e) { return e.result === 'win'; }).length;
  return json({ ok: true, count: out.length, winCount: wins, records: out });
}
async function handleAdminZhijiaDeleteRecord(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const body = await request.json().catch(() => null);
  const key = String(body?.key || '');
  if (!key.startsWith('zhijia_rec_')) return json({ ok: false, error: '记录不存在' }, 400);
  return deleteZhijiaRows(env, 'DELETE FROM zhijia_records WHERE rkey = ?', key);
}
async function handleAdminZhijiaClearRecords(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  return deleteZhijiaRows(env, 'DELETE FROM zhijia_records');
}

// ---------- 刹车站后台管理 ----------
async function handleAdminBrakeRuns(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  await migrateBrakeOld(kv);
  let runs = [];
  let keys = [];
  try {
    if (kv) {
      keys = await listBrakeRunKeys(kv);
      keys.sort().reverse();
      const latest = keys.slice(0, 200);
      const vals = await Promise.all(latest.map(function (k) { return kv.get(k); }));
      for (const v of vals) {
        if (!v) continue;
        try { runs.push(JSON.parse(v)); } catch (e) {}
      }
    }
  } catch (e) {}
  let c = { s: 0, f: 0 };
  try {
    for (const k of keys) {
      const seg = k.split('_');
      if (seg[4] === 's') c.s++; else if (seg[4] === 'f') c.f++;
    }
  } catch (e) {}
  return json({ ok: true, success: c.s, fail: c.f, runs: runs });
}
async function handleAdminBrakeDeleteEntry(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  let b = {};
  try { b = await request.json(); } catch (e) {}
  const device = String(b.device || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
  if (!device) return json({ ok: false, error: '缺少设备' }, 400);
  try {
    if (kv) {
      const keys = await listBrakeRunKeys(kv);
      const mine = keys.filter(function (k) { return k.endsWith('_' + device); });
      await Promise.all(mine.map(function (k) { return kv.delete(k); }));
      try { await kv.delete(brakeBestKey(device)); } catch (e2) {}
    }
  } catch (e) {}
  return json({ ok: true });
}
async function handleAdminBrakeReset(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  try {
    if (kv) {
      const keys = await listBrakeRunKeys(kv);
      await Promise.all(keys.map(function (k) { return kv.delete(k); }));
      try {
        let c2 = undefined;
        do {
          const r2 = await kv.list({ prefix: 'brake_best_', cursor: c2, limit: 1000 });
          if (r2 && r2.keys) await Promise.all(r2.keys.map(function (k) { return kv.delete(k.name); }));
          c2 = r2 && !r2.list_complete ? r2.cursor : undefined;
        } while (c2);
      } catch (e2) {}
      await kv.delete('brake_board_v1');
      await kv.delete('brake_runs_v1');
      await kv.delete('brake_stats_v1');
    }
  } catch (e) {}
  return json({ ok: true });
}
async function handleFeedbackSubmit(request, env, originInfo) {
  const kv = env.FEEDBACK_KV;
  if (!kv) return json({ ok: false, error: '反馈功能暂未启用' }, 503);
  const oi = originInfo || feedbackOrigin(request, env);
  if (!oi.allowed) return json({ ok: false, error: '来源不被允许' }, 403);
  // 人机验证
  const tsSecret = (env.TURNSTILE_SECRET_KEY || '').trim();
  let text = '', contact = '', tsToken = '', kind = '', link = '', page = '';
  let site = siteTag();
  let files = [];
  const ct = request.headers.get('content-type') || '';
  const pick = (get) => {
    text = String(get('text') || '').slice(0, 2000);
    contact = String(get('contact') || '').slice(0, 200);
    tsToken = String(get('turnstile') || '');
    const sIn = String(get('site') || ''); if (sIn === '[刹车站]' || sIn === '[智驾站]') site = sIn;
    // 问题类型、链接单独存字段（不再只能塞在正文里）；来源页面只收 http/https
    const k = String(get('kind') || '').trim(); if (FB_KINDS.includes(k)) kind = k;
    link = String(get('link') || '').trim().slice(0, 1000);
    const pg = String(get('page') || '').trim(); if (/^https?:\/\//i.test(pg)) page = pg.slice(0, 300);
  };
  if (ct.includes('multipart/form-data')) {
    let form;
    try { form = await request.formData(); } catch (e) { return json({ ok: false, error: '请求格式错误' }, 400); }
    pick((n) => form.get(n));
    let total = 0;
    for (const f of form.getAll('files')) {
      if (f && typeof f.arrayBuffer === 'function' && f.size > 0) {
        if (f.size > FB_MAX_FILE) return json({ ok: false, error: '单个文件不能超过20MB' }, 400);
        const type = feedbackUploadType(f);
        if (!type) return json({ ok: false, error: '附件只支持图片或视频' }, 400);
        total += f.size;
        files.push({ f, type });
      }
    }
    if (files.length > FB_MAX_FILES) return json({ ok: false, error: '最多上传3个文件' }, 400);
    if (total > FB_MAX_TOTAL) return json({ ok: false, error: '附件合计不能超过40MB' }, 400);
  } else {
    try { const j = await request.json(); if (j && typeof j === 'object') pick((n) => j[n]); } catch (e) {}
  }
  if (!text.trim()) return json({ ok: false, error: '请填写反馈内容' }, 400);
  const isGame = site === '[刹车站]' || site === '[智驾站]';
  // DeepSeek 站反馈只能来自本站页面；刹车模拟器已下线，刹车站标签也不再接受跨站提交；跨站只允许智驾站
  if (!oi.same && site !== '[智驾站]') return json({ ok: false, error: '来源不被允许' }, 403);
  // 配额预检（刹车站）：写入配额烧完时直接提示，不再尝试注定失败的写操作；读失败时放行，走正常流程兜底
  if (isGame) {
    try {
      if ((await kv.get('tp0k_write_ok')) !== '1') {
        return json({ ok: false, error: '反馈系统将于明日早上八点后恢复正常，请耐心等待，谢谢配合' }, 503);
      }
    } catch (e) {}
  }
  if (tsSecret && !isGame) { // 游戏站为跨域提交，跳过 Turnstile，IP 冷却仍生效
    if (!tsToken) return json({ ok: false, error: '请先完成人机验证' }, 400);
    const ok = await verifyTurnstile(tsToken, tsSecret, request.headers.get('cf-connecting-ip'));
    if (!ok) return json({ ok: false, error: '人机验证未通过，请重试' }, 403);
  }
  // 10分钟冷却
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (ip) {
    let last = null;
    try { last = await kv.get('cool_' + ip); } catch (e) {}
    if (last) {
      const remain = 600 - Math.floor((Date.now() - Number(last)) / 1000);
      if (remain > 0) return json({ ok: false, error: '提交太频繁，请 ' + Math.ceil(remain/60) + ' 分钟后再试' }, 429);
    }
  }
  // 存附件到 R2；任何一步失败都把已上传的附件删掉，不留孤儿文件
  const bucket = env.FEEDBACK_BUCKET;
  const fkeys = [];
  const rollback = async () => {
    if (!bucket) return;
    for (const x of fkeys) { try { await bucket.delete(x.key); } catch (e) {} }
  };
  try {
    if (files.length && !bucket) return json({ ok: false, error: '附件存储未配置，请去掉附件后再提交' }, 503);
    for (const { f, type } of files) {
      // 对象键与下载、清理时的路径校验一致。展示名称仍用原文件名。
      const filename = (f.name || 'file').replace(/[^\w.\-]/g, '_').replace(/\.{2,}/g, '.').slice(0, 60);
      const key = 'fb/' + Date.now() + '_' + Math.random().toString(36).slice(2,8) + '_' + filename;
      await bucket.put(key, await f.arrayBuffer(), { httpMetadata: { contentType: type } });
      fkeys.push({ key, name: String(f.name || 'file').slice(0, 120), type, size: f.size });
    }
    const cf = request.cf || {};
    const item = {
      id: 'fb_' + Date.now() + Math.random().toString(36).slice(2,8),
      site,
      text, contact,
      files: fkeys,
      ip,
      cc: String(cf.country || 'XX').toUpperCase(),
      region: cf.region || '', city: cf.city || '',
      t: Date.now(),
    };
    if (kind) item.kind = kind;
    if (link) item.link = link;
    if (page) item.page = page;
    if (oi.origin && !oi.same) item.origin = oi.origin.slice(0, 120); // 记下跨站来源，方便核实游戏站域名
    await kv.put(item.id, JSON.stringify(item), { expirationTtl: 90*24*3600, metadata: { fbIndex: 1, site: item.site, t: item.t } });
  } catch (e) {
    await rollback();
    return json({ ok: false, error: '提交失败，请稍后重试' }, 500);
  }
  if (ip) { try { await kv.put('cool_' + ip, String(Date.now()), { expirationTtl: 600 }); } catch (e) {} }
  return json({ ok: true });
}

async function handleAdminFeedbacks(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const site = new URL(request.url).searchParams.get('site') || '';
  try {
    const { feedbacks, incomplete } = await latestFeedbacks(env.FEEDBACK_KV, site);
    if (incomplete && !feedbacks.length) return feedbackReadFailure();
    return json({ ok:true, feedbacks, incomplete });
  } catch {
    return feedbackReadFailure();
  }
}
function feedbackReadFailure() {
  return json({ ok:false, error:'反馈列表读取失败，请稍后重新加载' }, 503);
}

function feedbackIdOk(id) {
  return typeof id === 'string' && id.length <= 512 && /^fb_[0-9a-zA-Z_]+$/.test(id);
}

// 旧记录可能没有在正文里重复保存编号。以 KV 键为准，拒绝编号冲突的记录。
function parseFeedbackRecord(id, raw) {
  let item;
  try { item = JSON.parse(raw); } catch { return null; }
  if (!item || typeof item !== 'object' || Array.isArray(item) ||
      (item.id != null && item.id !== id) ||
      (item.files != null && !Array.isArray(item.files))) return null;
  item.id = id;
  item.files ??= [];
  return item;
}

async function latestFeedbacks(kv, siteFilter) {
  // New feedback stores listable metadata. Legacy/shared entries still use their stored
  // body for site/time; never infer chronology from the key. Stable ties follow KV list order.
  const best = [], indexed = [];
  let order = 0, incomplete = false;
  const byNewest = (a, b) => b.t - a.t || a.order - b.order;
  async function readRows(keys) {
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const rows = await readAdminKeyBatch(kv, chunk.map(k => k.name));
      for (const k of chunk) {
        const it = parseFeedbackRecord(k.name, rows.get(k.name));
        if (!it) {
          incomplete = true;
          continue;
        }
        if (siteFilter && it.site !== siteFilter) continue;
        best.push({ order:k.order, id:it.id, site:it.site, text:it.text||'', contact:it.contact||'',
          ip:it.ip||'', cc:it.cc||'', t:it.t||0, files:it.files });
      }
      best.sort(byNewest);
      if (best.length > 100) best.length = 100;
    }
  }
  let cursor;
  do {
    const page = await kv.list({ prefix:'fb_', cursor }), legacy = [];
    for (const key of page.keys) {
      const k = { name:key.name, order:order++ }, md = key.metadata;
      if (md?.fbIndex === 1 && typeof md.site === 'string' && Number.isFinite(md.t)) {
        if (!siteFilter || md.site === siteFilter) indexed.push({ ...k, t:md.t });
      } else legacy.push(k);
    }
    await readRows(legacy);
    if (page.list_complete === false && (!page.cursor || page.cursor === cursor)) {
      incomplete = true;
      break;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  indexed.sort(byNewest);
  for (let i = 0; i < indexed.length; i += 100) {
    const tail = best.length === 100 ? best[99] : null;
    if (tail && byNewest(indexed[i], tail) >= 0) break;
    const chunk = indexed.slice(i, i + 100).filter(k => !tail || byNewest(k, tail) < 0);
    await readRows(chunk);
  }
  return { feedbacks:best.map(({ order, ...item }) => item), incomplete };
}

// 早期上传器允许文件名带连续句点，仅清理符合当时格式且不含子路径的旧对象。
function feedbackCleanupKeyOk(key) {
  return feedbackFileKeyOk(key) ||
    (typeof key === 'string' && /^fb\/\d{13}_[a-z0-9]{6}_[\w.-]{1,60}$/.test(key));
}

// 原记录的 files 就是清理清单。在 R2 全部确认之前不能删除 KV 记录。
// 失败后仍可用同一 id 重试，R2 删除已不存在的对象也是幂等的。
async function deleteFeedback(env, id) {
  const kv = env.FEEDBACK_KV;
  try {
    const raw = await kv.get(id);
    if (raw == null) return { id, status:'missing' };
    const item = parseFeedbackRecord(id, raw);
    if (!item || item.files.some(file => !feedbackCleanupKeyOk(file?.key))) {
      return { id, status:'failed', error:'附件清单异常，请检查记录' };
    }
    const keys = new Set(item.files.map(file => file.key));
    if (keys.size && !env.FEEDBACK_BUCKET) {
      return { id, status:'pending', error:'附件存储不可用' };
    }
    try {
      for (const key of keys) await env.FEEDBACK_BUCKET.delete(key);
    } catch {
      return { id, status:'pending', error:'附件清理未完成' };
    }
    await kv.delete(id);
    return { id, status:'deleted' };
  } catch {
    return { id, status:'failed', error:'反馈记录读写失败' };
  }
}

async function handleAdminFeedbackDelete(request, env) {
  if (!(await adminAuth(request, env))) return json({ ok:false, error:'无权' }, 403);
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.ids) || !body.ids.length || body.ids.length > 100) {
    return json({ ok:false, error:'每次请选择 1 到 100 条反馈' }, 400);
  }
  const ids = [...new Set(body.ids)];
  const results = [];
  // 限制并发数，保持返回顺序，避免一次发出上百个存储请求。
  for (let i = 0; i < ids.length; i += 4) {
    const batch = ids.slice(i, i + 4).map(id => feedbackIdOk(id)
      ? deleteFeedback(env, id)
      : { id:null, status:'failed', error:'反馈编号无效' });
    results.push(...await Promise.all(batch));
  }
  const counts = { deleted:0, missing:0, pending:0, failed:0 };
  for (const row of results) counts[row.status]++;
  const ok = !counts.pending && !counts.failed;
  const response = { ok, ...counts, results };
  if (ok) return json(response);
  const invalid = results.some(row => row.id === null);
  response.error = invalid ? '部分反馈编号无效' : '部分反馈未删除，请重试';
  return json(response, invalid ? 400 : 503);
}

function getDeviceId(request){
  const d = (request.headers.get('x-device-id') || '').trim().slice(0,64);
  return /^[A-Za-z0-9_-]+$/.test(d) ? d : '';
}
async function handleAdminFeedbackFile(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const key = new URL(request.url).searchParams.get('k') || '';
  if (!feedbackFileKeyOk(key)) return json({ ok: false, error: '参数错误' }, 400);
  const bucket = env.FEEDBACK_BUCKET;
  if (!bucket) return json({ ok: false, error: '未配置存储' }, 503);
  try {
    const obj = await bucket.get(key);
    if (!obj) return json({ ok: false, error: '文件不存在' }, 404);
    return feedbackFileResponse(obj, key);
  } catch(e){
    return json({ ok: false, error: '读取失败' }, 500);
  }
}
function blackMsg(bl){
  let m = '大肥鱼不喜欢你！你已被大肥鱼拉黑！🐳';
  if (bl && bl.reason) m += '（拉黑原因：' + bl.reason + '）';
  return m;
}
async function isBlacklisted(request, env){
  const kv = env.FEEDBACK_KV;
  if (!kv) return null;
  const ip = request.headers.get('cf-connecting-ip') || '';
  const dev = getDeviceId(request);
  const reasonOf = (b) => { try { return JSON.parse(b).reason || ''; } catch(e){ return ''; } };
  try {
    if (ip) {
      const b = await kv.get('blackip_' + ip);
      if (b) return { type: 'ip', value: ip, reason: reasonOf(b) };
    }
    if (dev) {
      const b = await kv.get('blackdev_' + dev);
      if (b) return { type: 'device', value: dev, reason: reasonOf(b) };
    }
  } catch(e){}
  return null;
}
function fmtBT(t){
  const d = new Date(t + 8*3600*1000);
  const p2 = (n) => String(n).padStart(2,'0');
  return d.getUTCFullYear()+'-'+(d.getUTCMonth()+1)+'-'+d.getUTCDate()+' '+p2(d.getUTCHours())+':'+p2(d.getUTCMinutes());
}
function banMsg(ban){
  let m = '大肥鱼把你关进小黑屋了！🐳封禁' + ban.days + '天，解封时间：' + fmtBT(ban.until);
  if (ban.reason) m += '（封禁理由：' + ban.reason + '）';
  return m;
}
async function checkBan(username, env){
  if (!username) return null;
  const kv = env.FEEDBACK_KV;
  if (!kv) return null;
  try {
    const raw = await kv.get('ban_' + username);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (d.until && d.until < Date.now()) { await kv.delete('ban_' + username); return null; }
    return d;
  } catch(e){ return null; }
}
// 封禁和黑名单共用分页、批量读取和写入回执。读取失败不能显示为「名单为空」。
async function moderationList(kv, prefixes) {
  const list = [];
  let incomplete = false;
  try {
    for (const prefix of prefixes) {
      let cursor;
      do {
        const page = await kv.list({ prefix, cursor });
        for (let i = 0; i < page.keys.length; i += 100) {
          const keys = page.keys.slice(i, i + 100).map(k => k.name);
          const rows = await readAdminKeyBatch(kv, keys, true);
          for (const key of keys) {
            const raw = rows.get(key);
            if (!raw) continue;
            const value = key.slice(prefix.length);
            // 旧黑名单可能仅存标记，仍应能看到对应 IP 或设备并解除。
            let record;
            try { record = JSON.parse(raw); } catch {}
            const meta = {reason:record?.reason || '', t:record?.t || 0};
            if (prefix === 'ban_') {
              if (!record || typeof record !== 'object' || !record.until) { incomplete = true; continue; }
              if (record.until <= Date.now()) continue;
              list.push({...meta, username:value, days:record.days || 0, until:record.until || 0});
            } else {
              list.push({...meta, type:prefix === 'blackip_' ? 'ip' : 'device', value, username:record?.username || ''});
            }
          }
        }
        if (page.list_complete === false && (!page.cursor || page.cursor === cursor)) throw Error('Invalid list cursor');
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
    }
    return adminJson({ok:true, incomplete, list:list.sort((a,b) => b.t - a.t)});
  } catch {
    return adminJson({ok:false, error:'名单读取失败，请刷新重试'}, 503);
  }
}

// 先验证整批并按 KV 键去重。跨键写入不具备原子性，失败时明确返回已确认的数量。
async function applyModeration(kv, changes) {
  let applied = 0;
  try {
    for (const [key, value] of changes) {
      if (value === null) await kv.delete(key);
      else if (value.until) await kv.put(key, JSON.stringify(value), {expiration:Math.ceil(value.until / 1000)});
      else await kv.put(key, JSON.stringify(value));
      applied++;
    }
    return adminJson({ok:true, applied});
  } catch {
    return adminJson({ok:false, applied, error:'部分操作未确认，请刷新名单核对'}, 503);
  }
}
function invalidModeration() {
  return adminJson({ok:false, applied:0, error:'名单参数错误，每次限 1 至 100 条'}, 400);
}
async function handleAdminBans(request, env){
  if (!(await adminAuth(request, env))) return adminJson({ok:false, error:'无权'}, 403);
  return moderationList(env.FEEDBACK_KV, ['ban_']);
}
async function handleAdminBan(request, env){
  if (!(await adminAuth(request, env))) return adminJson({ok:false, error:'无权'}, 403);
  const remove = request.method === 'DELETE';
  if (!remove && request.method !== 'POST') return adminJson({ok:false, error:'方法错误'}, 405);
  const body = await request.json().catch(()=>null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalidModeration();
  const rows = remove ? (body.usernames ?? [body.username]) : (body.bans ?? [body]);
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) return invalidModeration();
  const changes = new Map(), t = Date.now();
  for (const row of rows) {
    const name = remove ? row : row?.username;
    if (typeof name !== 'string' || !name.trim() || name.length > 32) return invalidModeration();
    const key = 'ban_' + name.trim();
    if (remove) changes.set(key, null);
    else {
      const days = typeof row.days === 'string' ? Number(row.days) : row.days;
      if (![1,3,5,30,365].includes(days)) return invalidModeration();
      changes.set(key, {days, reason:String(row.reason || '').trim().slice(0,100), until:t+days*86400000, t});
    }
  }
  return applyModeration(env.FEEDBACK_KV, changes);
}
async function handleAdminBlacklist(request, env) {
  if (!(await adminAuth(request, env))) return adminJson({ok:false, error:'无权'}, 403);
  if (request.method === 'GET') return moderationList(env.FEEDBACK_KV, ['blackip_', 'blackdev_']);
  const remove = request.method === 'DELETE';
  if (!remove && request.method !== 'POST') return adminJson({ok:false, error:'方法错误'}, 405);
  // 兼容旧页面的单项查询参数与批量解除时的 {t,v}。新页面统一提交 {type,value}。
  let items;
  if (remove && !request.body) {
    const query = new URL(request.url).searchParams;
    items = [{type:query.get('type') || 'ip', value:query.get('value')}];
  } else {
    const body = await request.json().catch(()=>null);
    items = body?.items ?? [body];
  }
  if (!Array.isArray(items) || !items.length || items.length > 100) return invalidModeration();
  const changes = new Map(), t = Date.now();
  for (const item of items) {
    const type = item?.type ?? (remove && item?.t);
    const value = item?.value ?? (remove && item?.v);
    if (!['ip','device'].includes(type) || typeof value !== 'string' ||
        !value.trim() || value.length > 100) return invalidModeration();
    const key = (type === 'ip' ? 'blackip_' : 'blackdev_') + value.trim();
    changes.set(key, remove ? null : {
      username:String(item.username || ''), reason:String(item.reason || '').trim().slice(0,100), t,
    });
  }
  return applyModeration(env.FEEDBACK_KV, changes);
}
// 每个服务只保留 60 个分钟槽和一次手动检测。禁止传入用户、正文、密钥或上游错误文本。
const healthReady = new WeakSet();
const monitoredModels = { flash:'deepseek-v4-flash', pro:'deepseek-v4-pro' };
const healthServices = [...Object.keys(monitoredModels), 'search'];
async function healthDb(db) {
  if (!healthReady.has(db)) {
    await db.prepare(`CREATE TABLE IF NOT EXISTS model_health (
      service TEXT NOT NULL, slot INTEGER NOT NULL, minute INTEGER NOT NULL,
      calls INTEGER NOT NULL, passed INTEGER NOT NULL, latency_sum INTEGER NOT NULL,
      last_at INTEGER NOT NULL, last_code TEXT NOT NULL, success_at INTEGER NOT NULL,
      PRIMARY KEY(service,slot)
    )`).run();
    healthReady.add(db);
  }
  return db;
}
function healthHttp(status) {
  return 'http_' + status;
}
function healthException(e) {
  return e?.name === 'AbortError' || e?.name === 'TimeoutError' ? 'timeout' : 'network';
}
function healthWrite(db, service, code, latency, now, probe) {
  const minute = Math.floor(now / 60000);
  const ok = code === 'ok';
  // 乱序完成不能覆盖较新的样本。手动检测永远不进入用户调用统计。
  return db.prepare(`INSERT INTO model_health VALUES (?,?,?,1,?,?,?,?,?)
    ON CONFLICT(service,slot) DO UPDATE SET
      minute=excluded.minute,
      calls=1+CASE WHEN slot>=0 AND minute=excluded.minute THEN calls ELSE 0 END,
      passed=excluded.passed+CASE WHEN slot>=0 AND minute=excluded.minute THEN passed ELSE 0 END,
      latency_sum=excluded.latency_sum+CASE WHEN slot>=0 AND minute=excluded.minute THEN latency_sum ELSE 0 END,
      last_at=max(last_at,excluded.last_at),
      last_code=CASE WHEN last_at<=excluded.last_at THEN excluded.last_code ELSE last_code END,
      success_at=max(success_at,excluded.success_at)
    WHERE excluded.minute>=minute`)
    .bind(service, probe ? -1 : minute % 60, minute, +ok, ok || probe ? latency : 0, now, code, ok ? now : 0);
}
function observeHealth(env, ctx, service, code, latency) {
  if (!env.DB) return;
  const at = Date.now();
  const write = healthDb(env.DB).then(db => healthWrite(db,service,code,latency,at,false).run())
    .catch(() => console.warn('运行状态写入失败'));
  // 流结束后上下文可能已关闭，监控异常不影响账单结算或响应。
  try { ctx?.waitUntil?.(write); } catch {}
}
async function healthSnapshot(db, configured) {
  const now = Date.now(), minute = Math.floor(now / 60000);
  const { results } = await db.prepare('SELECT * FROM model_health').all();
  const services = healthServices.map(service => {
    const summary = { service, calls:0, passed:0, successAt:0, last:null, probe:null,
      history:Array.from({length:12}, () => ({calls:0, passed:0})) };
    let sum = 0;
    for (const row of results) {
      if (row.service !== service) continue;
      const event = { at:row.last_at, code:row.last_code };
      if (row.slot === -1) {
        summary.probe = { ...event, ms:row.latency_sum };
        continue;
      }
      summary.successAt = Math.max(summary.successAt, row.success_at);
      const age = minute - row.minute;
      if (age < 0 || age >= 60) continue;
      if (!summary.last || summary.last.at <= event.at) summary.last = event;
      summary.calls += row.calls;
      summary.passed += row.passed;
      sum += row.latency_sum;
      const bar = summary.history[11 - Math.floor(age / 5)];
      bar.calls += row.calls;
      bar.passed += row.passed;
    }
    summary.ms = summary.passed ? Math.round(sum / summary.passed) : null;
    return summary;
  });
  const lock = results.find(r => r.service === 'probe_lock');
  return { ok:true, now, configured, services, retryAfter:Math.max(0,Math.ceil(((lock?.last_at || 0) + 60000 - now)/1000)) };
}

// 与用户流共用判定。只有实际输出正文且完整结束才算成功。
function healthStream() {
  const start = Date.now();
  let first = null, done = false, failed = false;
  return {
    line(line) {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { done = true; return; }
      try {
        const j = JSON.parse(data);
        if (j.error) failed = true;
        const text = j.choices?.[0]?.delta?.content;
        if (first === null && typeof text === 'string' && text.trim()) first = Date.now();
        return j;
      } catch { failed = true; }
    },
    result() {
      return { code:failed ? 'invalid' : !done ? 'interrupted' : first === null ? 'empty' : 'ok',
        ms:Math.max(0, (first ?? Date.now()) - start) };
    }
  };
}

async function runHealthProbe(service, key) {
  const start = Date.now();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20000);
  const searching = service === 'search';
  const stream = healthStream();
  const result = code => ({ service, code, ms:Date.now() - start });
  try {
    const r = await fetch(searching ? 'https://api.deepseek.com/v1/tools/search' : 'https://api.deepseek.com/chat/completions', {
      method:'POST', signal:abort.signal,
      headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + key },
      body:JSON.stringify(searching ? { query:'DeepSeek API', count:1, need_content:false } : {
        model:monitoredModels[service], stream:true, thinking:{type:'disabled'}, max_tokens:12,
        messages:[{role:'user', content:'Reply with OK only.'}],
      }),
    });
    if (!r.ok) {
      await r.body?.cancel().catch(()=>{});
      return result(healthHttp(r.status));
    }
    if (!r.body) return result('empty');
    if (searching) {
      const j = await r.json();
      return result(Array.isArray(j?.results) && j.results.some(x => x?.url && x.title) ? 'ok' : 'empty');
    }
    const reader = r.body.getReader(), decoder = new TextDecoder();
    let buffer = '', bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65536) { await reader.cancel(); return result('invalid'); }
      const lines = (buffer + decoder.decode(value, {stream:true})).split('\n');
      buffer = lines.pop();
      for (const line of lines) stream.line(line.trim());
    }
    stream.line((buffer + decoder.decode()).trim());
    return { service, ...stream.result() };
  } catch (e) {
    return result(abort.signal.aborted ? 'timeout' : e instanceof SyntaxError ? 'invalid' : healthException(e));
  } finally { clearTimeout(timer); }
}
async function handleModelHealth(request, env) {
  if (!await adminAuth(request, env)) return adminJson({ok:false,error:'请重新登录管理后台'},403);
  const key = (env.DEEPSEEK_API_KEY || '').trim();
  const probe = request.method === 'POST';
  if (!probe && request.method !== 'GET') return adminJson({ok:false,error:'方法不支持'},405);
  if (probe) {
    if (!/^(application\/json)\b/i.test(request.headers.get('content-type') || '') ||
        (await request.json().catch(()=>null))?.confirm !== true)
      return adminJson({ok:false,error:'请确认检测费用'},400);
    if (!key) return adminJson({ok:false,error:'未配置 API 密钥'},503);
  }
  let started = false;
  try {
    const db = await healthDb(env.DB);
    if (probe) {
      // 原子占位，防止多窗口重复计费。统计不可用时也不发付费请求。
      const at = Date.now();
      const lock = await db.prepare(`INSERT INTO model_health VALUES ('probe_lock',-1,0,0,0,0,?,'',0)
        ON CONFLICT(service,slot) DO UPDATE SET last_at=excluded.last_at WHERE last_at<=?`)
        .bind(at,at-60000).run();
      if (!lock.meta.changes) return adminJson({ok:false,error:'每分钟限检测一次，请稍后刷新'},429);
      started = true;
      const checks = await Promise.all(healthServices.map(s => runHealthProbe(s,key)));
      const end = Date.now();
      await db.batch(checks.map(r => healthWrite(db,r.service,r.code,r.ms,end,true)));
    }
    return adminJson(await healthSnapshot(db,!!key));
  } catch {
    return adminJson({ok:false,error:started ? '检测已发出，结果暂不可用，请稍后刷新' : '监控数据暂不可用'},503);
  }
}

async function handleAdminBalance(request, env){
  if (!(await adminAuth(request, env))) return json({ ok: false, error: '无权' }, 403);
  const apiKey = (env.DEEPSEEK_API_KEY || '').trim();
  if (!apiKey) return json({ ok: false, error: '未配置 DEEPSEEK_API_KEY' });
  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { 'Authorization': 'Bearer ' + apiKey }
    });
    if (!r.ok) return json({ ok: false, error: '查询失败(' + r.status + ')' });
    const j = await r.json();
    const infos = Array.isArray(j.balance_infos) ? j.balance_infos : [];
    const out = infos.map(function(b){
      return { currency: b.currency || '', total: b.total_balance || '0', granted: b.granted_balance || '0', topped: b.topped_up_balance || '0' };
    });
    return json({ ok: true, is_available: !!j.is_available, balances: out });
  } catch(e){ return json({ ok: false, error: '网络错误' }); }
}
async function handleAdminSysprompt(request, env){
  if (!(await adminAuth(request, env))) return adminJson({ ok: false, error: '无权' }, 403);
  const kv = env.FEEDBACK_KV;
  if (request.method === 'GET') {
    try { return adminJson({ok:true, prompt:await kv.get('sysprompt') || ''}); }
    catch { return adminJson({ok:false,error:'提示词读取失败，请重试'},503); }
  }
  if (request.method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch { return adminJson({ ok: false, error: '格式错误' }, 400); }
    if (typeof body?.prompt !== 'string') return adminJson({ok:false,error:'请提交提示词文本'},400);
    const v = body.prompt.trim().slice(0, 4000);
    try {
      if (v) await kv.put('sysprompt', v);
      else await kv.delete('sysprompt');
    } catch(e){ return adminJson({ ok: false, error: '保存失败' }, 500); }
    return adminJson({ ok: true });
  }
  return adminJson({ ok: false, error: '方法错误' }, 405);
}
// 旧版反馈接口（/api/feedback GET/DELETE、/api/fb-file/）：改为只认登录 Cookie，不再接受 ?key=
async function handleFeedbackList(request, env) {
  if (!(await isAdminCookie(request, env))) return json({ ok: false, error: '无权访问' }, 403);
  const kv = env.FEEDBACK_KV;
  try {
    const list = await kv.list({ prefix: 'fb_' });
    const items = [];
    for (const k of list.keys.slice(0, 100)) {
      const item = parseFeedbackRecord(k.name, await kv.get(k.name));
      if (!item) return feedbackReadFailure();
      items.push(item);
    }
    items.sort((a,b) => (b.t||0) - (a.t||0));
    return json({ ok:true, items:items.slice(0, 50) });
  } catch {
    return feedbackReadFailure();
  }
}

async function handleFeedbackDelete(request, env) {
  if (!(await isAdminCookie(request, env))) return json({ ok: false, error: '无权访问' }, 403);
  if (!adminSameOrigin(request)) return json({ ok: false, error: '禁止跨站请求' }, 403);
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  if (!feedbackIdOk(id)) return json({ ok: false, error: '无效ID' }, 400);
  const result = await deleteFeedback(env, id);
  if (result.error) return json({ ok:false, error:result.error, status:result.status }, 503);
  return json({ ok:true, status:result.status });
}

async function handleFeedbackFile(request, env) {
  if (!(await isAdminCookie(request, env))) return new Response('无权访问', { status: 403 });
  const url = new URL(request.url);
  let key = '';
  try { key = decodeURIComponent(url.pathname.replace('/api/fb-file/', '')); } catch (e) {}
  if (!feedbackFileKeyOk(key)) return new Response('无效', { status: 400 });
  const bucket = env.FEEDBACK_BUCKET;
  if (!bucket) return new Response('未配置', { status: 503 });
  const obj = await bucket.get(key);
  if (!obj) return new Response('不存在', { status: 404 });
  return feedbackFileResponse(obj, key);
}




// 小游戏后台入口检查：来源白名单（只有智驾后台允许跨站；刹车 / tp0k 已下线，只允许同源）+ 密钥（X-Admin-Key 头或 ?key=）输错锁定（先查锁定再比对）
async function gameAdminGate(request, env) {
  const url = new URL(request.url);
  const m = url.pathname.match(GAME_ADMIN_RE);
  const oi = feedbackOrigin(request, env);
  const crossOk = oi.same || (m[1] === 'zhijia' && oi.allowed);
  if (request.method === 'OPTIONS') {
    return { resp: new Response(null, { status: crossOk ? 204 : 403, headers: {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, ' + GAME_ADMIN_HEADER,
      'Access-Control-Max-Age': '86400',
    } }), oi, crossOk };
  }
  if (!crossOk) return { resp: json({ ok: false, error: '来源不被允许' }, 403), oi, crossOk };
  const q = gameAdminKeyOf(request, url);
  if (q !== null && !(await isAdminCookie(request, env))) {
    const r = await adminCheckPassword(request, env, q, gameAdminSecret(env));
    if (!r.ok) return { resp: json({ ok: false, error: r.status === 403 ? '无权' : r.error }, r.status), oi, crossOk };
  }
  return { resp: null, oi, crossOk };
}
function gameAdminCors(resp, g) {
  const h = new Headers(resp.headers);
  h.delete('Access-Control-Allow-Origin');
  if (g.oi.origin && g.crossOk) h.set('Access-Control-Allow-Origin', g.oi.origin);
  h.append('Vary', 'Origin');
  return new Response(resp.body, { status: resp.status, headers: h });
}

async function checkNickname(request, env) {
  let body = {};
  try { body = await request.json(); } catch {}
  const nickname = String(body.nickname || '').trim().slice(0, 12);
  if (!nickname) return json({ ok: false, error: '请先输入昵称' }, 400);
  if (await brakeHasSensitive(nickname, request, env)) return json({ ok: false, error: '昵称包含敏感词，换一个吧' }, 400);
  return json({ ok: true });
}
const GAME_ROUTES = new Map([
  ['POST /api/check-nickname', checkNickname],
  ['POST /api/brake/result', handleBrakeResult],
  ['GET /api/brake/stats', handleBrakeStats],
  ['POST /api/brake/check-name', handleBrakeCheckName],
  ['GET /api/brake/board', handleBrakeBoard],
  ['GET /api/leaderboard', handleTp0kLeaderboard],
  ['POST /api/score', handleTp0kScore],
  ['POST /api/game-record', handleTp0kGameRecord],
  ['GET /api/admin/tp0k/records', handleAdminTp0kRecords],
  ['POST /api/admin/tp0k/delete-record', handleAdminTp0kDeleteRecord],
  ['POST /api/admin/tp0k/clear-records', handleAdminTp0kClearRecords],
  ['GET /api/admin/tp0k/board', handleAdminTp0kBoard],
  ['POST /api/admin/tp0k/delete-entry', handleAdminTp0kDeleteEntry],
  ['POST /api/admin/tp0k/reset', handleAdminTp0kReset],
  ['GET /api/zhijia/leaderboard', handleZhijiaLeaderboard],
  ['POST /api/zhijia/score', handleZhijiaScore],
  ['POST /api/zhijia/score2', handleZhijiaScore2],
  ['POST /api/zhijia/record', handleZhijiaRecord],
  ['GET /api/admin/zhijia/board', handleAdminZhijiaBoard],
  ['POST /api/admin/zhijia/delete-entry', handleAdminZhijiaDeleteEntry],
  ['POST /api/admin/zhijia/reset', handleAdminZhijiaReset],
  ['GET /api/admin/zhijia/records', handleAdminZhijiaRecords],
  ['POST /api/admin/zhijia/delete-record', handleAdminZhijiaDeleteRecord],
  ['POST /api/admin/zhijia/clear-records', handleAdminZhijiaClearRecords],
  ['GET /api/admin/brake/runs', handleAdminBrakeRuns],
  ['POST /api/admin/brake/delete-entry', handleAdminBrakeDeleteEntry],
  ['POST /api/admin/brake/reset', handleAdminBrakeReset],
]);

// 与 allfeedback/shared/live-chat.js 使用同一会话协议和站长收件箱。
function createLiveChat(site, opts = {}) {
  const SAFE_SITE = /^[a-z0-9_-]{1,32}$/.test(String(site || '')) ? String(site) : 'other';
  const TYPE_TO_EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg',
    'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
    'image/avif': 'avif', 'image/bmp': 'bmp',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/ogg': 'ogv',
    'video/x-matroska': 'mkv', 'video/x-m4v': 'm4v', 'video/3gpp': '3gp', 'video/3gpp2': '3g2',
  };
  const SID_RE = /^ch_[a-z0-9_]{6,64}$/;
  const TOKEN_RE = /^[a-f0-9]{32,96}$/;
  // The shared inbox recognizes this server-issued prefix. The label never grants access.
  const GUEST_PREFIX = 'ch_guest_';
  const chatCookie = sid => sid.startsWith(GUEST_PREFIX) ? 'cl_chat_guest_auth' : 'cl_chat_auth';
  const FILE_MAX = 20 * 1024 * 1024;
  const JSON_BODY_MAX = 16 * 1024;
  const FORM_BODY_MAX = FILE_MAX + 512 * 1024;
  const BODY_MAX = 2000;
  const ONLINE_WINDOW_MS = 35000;
  const DAILY_MSG_LIMIT = 120;
  const DAILY_SESSION_LIMIT = 10;
  const DAILY_UPLOAD_LIMIT = 20;
  const MSG_COOLDOWN_MS = 1200;
  const HUMAN_PASS_TTL_MS = 15 * 60 * 1000;
  const now = opts.now || (() => Date.now());

  const lcJson = (data, status = 200, extraHeaders) => {
    const h = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    if (extraHeaders) {
      for (const [k, v] of Object.entries(extraHeaders)) h.append(k, v);
    }
    return new Response(JSON.stringify(data), { status, headers: h });
  };

  const lcStr = (v, n) => String(v == null ? '' : v).slice(0, n);
  const lcCleanPreview = (v) =>
    Array.from(String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim())
      .slice(0, 120)
      .join('');

  const lcCleanName = (v, fallback) => {
    let s = String(v == null ? '' : v).split(/[\/\\]/).pop() || '';
    s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff"<>|:*?]/g, '').replace(/\s+/g, ' ').trim();
    return (s || fallback || 'file').slice(0, 120);
  };

  const lcFlag = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());
  const lcNormType = (t) => String(t || '').toLowerCase().split(';')[0].trim();
  const lcSafeType = (t) => Object.prototype.hasOwnProperty.call(TYPE_TO_EXT, lcNormType(t));

  function lcMatchMagic(type, bytes) {
    if (!bytes || bytes.length < 4) return false;
    const t = lcNormType(type);
    const hasFtyp = () => bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
    if (t === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A;
    if (t === 'image/jpeg' || t === 'image/jpg' || t === 'image/pjpeg') return bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    if (t === 'image/gif') return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
    if (t === 'image/webp') return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    if (t === 'image/bmp') return bytes[0] === 0x42 && bytes[1] === 0x4D;
    if (t === 'image/heic' || t === 'image/heif' || t === 'image/avif') return hasFtyp();
    if (t === 'video/mp4' || t === 'video/quicktime' || t === 'video/x-m4v' || t === 'video/3gpp' || t === 'video/3gpp2') return hasFtyp();
    if (t === 'video/webm' || t === 'video/x-matroska') return bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3;
    if (t === 'video/ogg') return bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
    return false;
  }

  function lcSafePage(p, ownOrigin) {
    p = lcStr(p, 300).trim();
    try {
      const u = new URL(p);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.origin === ownOrigin) {
        return (u.origin + u.pathname).slice(0, 300);
      }
    } catch {}
    return (ownOrigin + '/').slice(0, 300);
  }

  function lcIpKey(ip) {
    ip = String(ip || '').trim().toLowerCase();
    if (!ip.includes(':')) return ip;
    let s = ip.split('%')[0];
    const v4 = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (v4 && /^::(ffff:)?[\d.]+$/.test(s)) return v4[1];
    if (v4) s = s.slice(0, -v4[1].length) + '0:0';
    const halves = s.split('::');
    const head = halves[0] ? halves[0].split(':') : [];
    let parts = head;
    if (halves.length > 1) {
      const tail = halves[1] ? halves[1].split(':') : [];
      parts = head.concat(Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), tail);
    }
    parts = parts.slice(0, 4).map((x) => (parseInt(x || '0', 16) || 0).toString(16));
    while (parts.length < 4) parts.push('0');
    return parts.join(':') + '::/64';
  }

  function lcSafeEqual(a, b) {
    a = String(a || '');
    b = String(b || '');
    if (a.length !== b.length) return false;
    let x = 0;
    for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return x === 0;
  }

  function lcRandHex(bytes) {
    const buf = new Uint8Array(bytes);
    crypto.getRandomValues(buf);
    let out = '';
    for (const b of buf) out += b.toString(16).padStart(2, '0');
    return out;
  }

  async function lcSha256(str) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
    let out = '';
    for (const b of new Uint8Array(d)) out += b.toString(16).padStart(2, '0');
    return out;
  }

  function lcSameOrigin(request, requireProof) {
    const sfs = request.headers.get('Sec-Fetch-Site');
    if (sfs && sfs !== 'same-origin') return false;
    const o = request.headers.get('Origin');
    const own = new URL(request.url).origin;
    if (o && o !== own) return false;
    if (requireProof && !o && sfs !== 'same-origin') return false;
    return true;
  }

  function lcReadAuthCookie(request, sid) {
    const raw = request.headers.get('Cookie') || '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0 && part.slice(0, idx).trim() === chatCookie(sid)) {
        const val = part.slice(idx + 1).trim();
        const dot = val.indexOf('.');
        if (dot > 0) return { sid: val.slice(0, dot), token: val.slice(dot + 1) };
      }
    }
    return { sid: '', token: '' };
  }

  function lcMakeAuthCookie(sid, token) {
    return chatCookie(sid) + '=' + sid + '.' + token + '; Path=/api/chat; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict';
  }

  function lcTokenFor(request, sid) {
    const hdr = request.headers.get('X-Chat-Token') || '';
    if (hdr) return hdr;
    const ck = lcReadAuthCookie(request, sid);
    if (ck.sid && ck.token && (!sid || ck.sid === sid)) return ck.token;
    return '';
  }

  async function getAdminPresence(db) {
    try {
      const r = await db.prepare("SELECT last_seen FROM chat_presence WHERE k = 'admin'").first();
      // A negative timestamp preserves the last heartbeat after explicit logout.
      const ts = Number(r && r.last_seen);
      if (Number.isFinite(ts) && ts !== 0) {
        const age = Math.max(0, now() - Math.abs(ts));
        return {
          adminOnline: ts > 0 && age < ONLINE_WINDOW_MS,
          adminLastSeenMinutesAgo: Math.floor(age / 60000),
        };
      }
    } catch {}
    return { adminOnline: false, adminLastSeenMinutesAgo: null };
  }

  async function authSession(db, sid, token) {
    if (!SID_RE.test(sid) || !TOKEN_RE.test(token)) return { ok: false, exists: false, row: null };
    const row = await db.prepare('SELECT id, token_hash, status, unread_user FROM chat_sessions WHERE id = ?').bind(sid).first();
    if (!row) return { ok: true, exists: false, row: null };
    const hash = await lcSha256(token);
    if (!lcSafeEqual(hash, row.token_hash)) return { ok: false, exists: true, row: null };
    return { ok: true, exists: true, row };
  }

  async function isBlocked(db, rawIp, deviceId, fp) {
    const conds = [], args = [];
    const ip = String(rawIp || '').trim().toLowerCase();
    const ip64 = lcIpKey(ip);
    if (ip) { conds.push("(type = 'ip' AND value = ?)"); args.push(ip); }
    if (ip64 && ip64 !== ip) { conds.push("(type = 'ip' AND value = ?)"); args.push(ip64); }
    const dev = String(deviceId || '').trim().toLowerCase();
    if (dev) { conds.push("(type = 'device' AND value = ?)"); args.push(dev); }
    const f = String(fp || '').trim().toLowerCase();
    if (/^[0-9a-f]{32}$/.test(f)) { conds.push("(type = 'fp' AND value = ?)"); args.push(f); }
    if (!conds.length) return false;
    try {
      const r = await db.prepare('SELECT 1 AS hit FROM blocklist WHERE ' + conds.join(' OR ') + ' LIMIT 1').bind(...args).first();
      return !!(r && r.hit);
    } catch {
      return false;
    }
  }

  function lcTurnstileRequired(env) {
    return !(env && lcFlag(env.TURNSTILE_DISABLED));
  }

  async function hasHumanPass(db, sid, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!sid || !ip) return false;
    try {
      const r = await db.prepare('SELECT exp FROM rate_counter WHERE k = ?').bind('chat_hp:' + sid + ':' + ip).first();
      return !!(r && Number(r.exp) > now());
    } catch {
      return false;
    }
  }

  async function grantHumanPass(db, sid, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!sid || !ip) return;
    const t = now();
    try {
      await db.prepare(
        'INSERT INTO rate_counter (k, n, last, exp) VALUES (?, 1, ?, ?) ' +
        'ON CONFLICT(k) DO UPDATE SET n = n + 1, last = excluded.last, exp = excluded.exp'
      ).bind('chat_hp:' + sid + ':' + ip, t, t + HUMAN_PASS_TTL_MS).run();
    } catch {}
  }

  async function verifyTurnstile(token, env, request) {
    const secret = String((env && env.TURNSTILE_SECRET_KEY) || '').trim();
    if (!secret) return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证未就绪，请稍后再试' };
    token = String(token || '').trim();
    if (!token || token.length > 2048) return { ok: false, status: 400, code: 'HUMAN_REQUIRED', error: '请先完成人机验证后再发送' };
    try {
      const fd = new URLSearchParams();
      fd.set('secret', secret);
      fd.set('response', token);
      const ip = request.headers.get('cf-connecting-ip') || '';
      if (ip) fd.set('remoteip', ip);
      const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: fd,
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证服务繁忙，请稍后重试' };
      const j = await r.json().catch(() => null);
      if (!j || j.success !== true) return { ok: false, status: 403, code: 'HUMAN_FAILED', error: '人机验证未通过，请重新验证后再发送' };
      const reqHost = new URL(request.url).hostname.toLowerCase();
      if (j.hostname && String(j.hostname).toLowerCase() !== reqHost) {
        return { ok: false, status: 403, code: 'HUMAN_FAILED', error: '人机验证域名不匹配，请刷新页面重试' };
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 503, code: 'HUMAN_UNAVAILABLE', error: '人机验证服务繁忙，请稍后重试' };
    }
  }

  async function takeDailyCounter(db, key, limit, cooldownMs, limitMsg, coolMsg) {
    const t = now();
    const cutoff = cooldownMs > 0 ? t - cooldownMs : t + 1;
    try {
      const got = await db.prepare(
        'INSERT INTO rate_counter (k, n, last, exp) VALUES (?, 1, ?, ?) ' +
        'ON CONFLICT(k) DO UPDATE SET n = n + 1, last = excluded.last ' +
        'WHERE rate_counter.n < ? AND rate_counter.last <= ? RETURNING n'
      ).bind(key, t, t + 2 * 86400000, limit, cutoff).first();
      if (got) return { ok: true };
      const cur = await db.prepare('SELECT n, last FROM rate_counter WHERE k = ?').bind(key).first();
      if (cur && Number(cur.n) >= limit) return { ok: false, status: 429, error: limitMsg };
      return { ok: false, status: 429, error: coolMsg };
    } catch {
      return { ok: false, status: 503, error: '服务繁忙，请稍后重试' };
    }
  }

  async function takeMsgQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat:' + ip + ':' + day, DAILY_MSG_LIMIT, MSG_COOLDOWN_MS, '今日发送消息过多，请明天再试', '发送太快了，请稍等一下');
  }

  async function takeSessionQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat_sess:' + ip + ':' + day, DAILY_SESSION_LIMIT, 0, '今日新建对话过多，请明天再试', '操作太频繁，请稍后重试');
  }

  async function takeUploadQuota(db, rawIp) {
    const ip = lcIpKey(rawIp);
    if (!ip) return { ok: false, status: 503, error: '无法识别客户端，请稍后重试' };
    const day = new Date(now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    return takeDailyCounter(db, 'chat_up:' + ip + ':' + day, DAILY_UPLOAD_LIMIT, 0, '今日发送图片/视频次数已达上限，请明天再试', '上传太快了，请稍后重试');
  }

  async function handleStatus(request, env) {
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
    const sp = new URL(request.url).searchParams;
    const sid = sp.get('sessionId') || '';
    const token = lcTokenFor(request, sid);
    const adminPresence = await getAdminPresence(db);
    const humanRequired = lcTurnstileRequired(env);
    let unreadUser = 0, sessionStatus = '', exists = false, humanVerified = !humanRequired;
    if (sid && token) {
      const auth = await authSession(db, sid, token);
      if (auth.ok && auth.exists && auth.row) {
        exists = true;
        unreadUser = Number(auth.row.unread_user) || 0;
        sessionStatus = auth.row.status || 'open';
        if (humanRequired) {
          humanVerified = await hasHumanPass(db, sid, request.headers.get('cf-connecting-ip') || '');
        }
      }
    }
    return lcJson({ ok: true, ...adminPresence, unreadUser, sessionStatus, exists, humanRequired, humanVerified });
  }

  async function handleMessages(request, env) {
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
    const clientIp = request.headers.get('cf-connecting-ip') || '';
    const fp = request.headers.get('X-Device-Fp') || '';
    if (await isBlocked(db, clientIp, '', fp)) return lcJson({ ok: false, error: '访问受限' }, 403);
    const sp = new URL(request.url).searchParams;
    const sid = sp.get('sessionId') || '';
    const token = lcTokenFor(request, sid);
    const afterId = Math.max(0, parseInt(sp.get('afterId') || '0', 10) || 0);
    const adminPresence = await getAdminPresence(db);
    const auth = await authSession(db, sid, token);
    if (!auth.ok) return lcJson({ ok: false, error: '会话校验失败' }, 403);
    if (!auth.exists) return lcJson({ ok: true, exists: false, ...adminPresence, status: '', messages: [] });
    const rows = await db.prepare(
      'SELECT id, sender, body, att_key, att_type, att_name, att_size, created_at FROM chat_messages WHERE session_id = ? AND id > ? ORDER BY id ASC LIMIT 100'
    ).bind(sid, afterId).all();
    const list = ((rows && rows.results) || []).map((m) => ({
      id: Number(m.id),
      sender: m.sender,
      body: m.body || '',
      attKey: m.att_key || '',
      attType: m.att_type || '',
      attName: m.att_name || '',
      attSize: Number(m.att_size) || 0,
      createdAt: Number(m.created_at) || 0,
    }));
    if (Number(auth.row.unread_user) > 0) {
      try { await db.prepare('UPDATE chat_sessions SET unread_user = 0 WHERE id = ?').bind(sid).run(); } catch {}
    }
    return lcJson(
      { ok: true, exists: true, status: auth.row.status || 'open', ...adminPresence, messages: list },
      200,
      { 'Set-Cookie': lcMakeAuthCookie(sid, token) }
    );
  }

  async function handleSend(request, env) {
    if (request.method !== 'POST') return lcJson({ ok: false, error: '方法不支持' }, 405);
    if (!lcSameOrigin(request, true)) return lcJson({ ok: false, error: '禁止跨站请求' }, 403);
    const db = env && env.PARSE_DB;
    if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);

    const ct = (request.headers.get('content-type') || '').toLowerCase();
    const isMultipart = ct.includes('multipart/form-data');
    const isJsonReq = ct.includes('application/json');
    if (!isMultipart && !isJsonReq) return lcJson({ ok: false, error: '请求格式错误' }, 415);

    const declaredLen = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(declaredLen) && declaredLen > (isMultipart ? FORM_BODY_MAX : JSON_BODY_MAX)) {
      return lcJson({ ok: false, error: '请求内容过大' }, 413);
    }

    const ownOrigin = new URL(request.url).origin;
    let sid = '', token = request.headers.get('X-Chat-Token') || '', body = '', page = '', deviceId = '', file = null;
    let tsToken = request.headers.get('X-Turnstile-Token') || '';
    if (isMultipart) {
      let form;
      try { form = await request.formData(); } catch { return lcJson({ ok: false, error: '请求格式错误' }, 400); }
      sid = lcStr(form.get('sessionId'), 80).trim();
      if (!token) token = lcStr(form.get('token'), 120).trim();
      body = lcStr(form.get('body'), BODY_MAX + 1).trim();
      page = lcSafePage(form.get('page'), ownOrigin);
      deviceId = lcStr(form.get('deviceId'), 64).trim();
      if (!tsToken) tsToken = lcStr(form.get('cf-turnstile-response') || form.get('turnstile'), 2048).trim();
      const f = form.get('image');
      if (f && typeof f !== 'string' && f.size > 0) file = f;
    } else {
      let jsonBody;
      try { jsonBody = await request.json(); } catch { return lcJson({ ok: false, error: '请求格式错误' }, 400); }
      if (!jsonBody || typeof jsonBody !== 'object') return lcJson({ ok: false, error: '请求格式错误' }, 400);
      sid = lcStr(jsonBody.sessionId, 80).trim();
      if (!token) token = lcStr(jsonBody.token, 120).trim();
      body = lcStr(jsonBody.body, BODY_MAX + 1).trim();
      page = lcSafePage(jsonBody.page, ownOrigin);
      deviceId = lcStr(jsonBody.deviceId, 64).trim();
      if (!tsToken) tsToken = lcStr(jsonBody.turnstile || jsonBody['cf-turnstile-response'], 2048).trim();
    }
    const guest = request.headers.get('X-Chat-Entry') === 'welcome';
    if (sid && guest !== sid.startsWith(GUEST_PREFIX)) {
      return lcJson({ ok: false, error: '对话已切换，请重新打开' }, 403);
    }
    if (!token && sid) token = lcTokenFor(request, sid);

    if (!body && !file) return lcJson({ ok: false, error: '请先输入消息或选择图片/视频' }, 400);
    if (body.length > BODY_MAX) return lcJson({ ok: false, error: '消息太长，请精简到 2000 字以内' }, 400);

    let attType = '';
    if (file) {
      attType = lcNormType(file.type);
      if (!lcSafeType(attType)) return lcJson({ ok: false, error: '目前只支持发送常见格式的图片和视频' }, 400);
      if (file.size > FILE_MAX) return lcJson({ ok: false, error: '单个文件不能超过 20MB' }, 400);
      if (!env.FEEDBACK_BUCKET) return lcJson({ ok: false, error: '附件功能暂未启用' }, 500);
      let headBytes;
      try { headBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer()); } catch { headBytes = null; }
      if (!lcMatchMagic(attType, headBytes)) {
        return lcJson({ ok: false, error: '文件内容与所选图片/视频格式不符，已拒绝上传' }, 400);
      }
    }

    const clientIp = request.headers.get('cf-connecting-ip') || '';
    const fp = request.headers.get('X-Device-Fp') || '';
    if (await isBlocked(db, clientIp, deviceId, fp)) return lcJson({ ok: false, error: '访问受限' }, 403);

    let activeSid = '';
    if (sid && token) {
      const auth = await authSession(db, sid, token);
      if (!auth.ok) return lcJson({ ok: false, error: '会话校验失败，请刷新页面重试' }, 403);
      if (auth.exists) activeSid = sid;
    }

    // 发信息前人机验证：新会话必验；已有会话若 15 分钟内同 IP 已通过则免重复点，否则必须重新验证
    let verifiedNow = false;
    if (lcTurnstileRequired(env)) {
      const hasPass = activeSid ? await hasHumanPass(db, activeSid, clientIp) : false;
      if (!hasPass) {
        const vr = await verifyTurnstile(tsToken, env, request);
        if (!vr.ok) return lcJson({ ok: false, code: vr.code, error: vr.error }, vr.status);
        verifiedNow = true;
      }
    }

    const quota = await takeMsgQuota(db, clientIp);
    if (!quota.ok) return lcJson({ ok: false, error: quota.error }, quota.status || 429);

    if (!activeSid) {
      const sq = await takeSessionQuota(db, clientIp);
      if (!sq.ok) return lcJson({ ok: false, error: sq.error }, sq.status || 429);
    }
    if (file) {
      const uq = await takeUploadQuota(db, clientIp);
      if (!uq.ok) return lcJson({ ok: false, error: uq.error }, uq.status || 429);
    }

    const t = now();
    let newToken = '';
    let created = false;
    if (!activeSid) {
      activeSid = (guest ? GUEST_PREFIX : 'ch_') + t.toString(36) + '_' + lcRandHex(8);
      newToken = lcRandHex(24);
      const tokenHash = await lcSha256(newToken);
      const cf = request.cf || {};
      const country = lcStr(cf.country, 8).toUpperCase().replace(/[^A-Z]/g, '');
      const region = lcStr(cf.region, 60);
      const city = lcStr(cf.city, 60);
      const ua = lcStr(request.headers.get('user-agent'), 200);
      await db.prepare(
        'INSERT INTO chat_sessions (id, token_hash, site, page, ip, country, region, city, device_id, ua, status, unread_admin, unread_user, last_msg, last_sender, last_msg_at, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, 0, '', '', 0, ?, ?)"
      ).bind(activeSid, tokenHash, SAFE_SITE, page, lcStr(clientIp, 64), country, region, city, deviceId, ua, t, t).run();
      created = true;
    }

    if (verifiedNow) await grantHumanPass(db, activeSid, clientIp);

    let attKey = '', attName = '', attSize = 0;
    if (file) {
      const ext = TYPE_TO_EXT[attType] || 'bin';
      attKey = 'chat/' + activeSid + '/' + t + '_' + lcRandHex(4) + '.' + ext;
      attName = lcCleanName(file.name, 'file.' + ext);
      attSize = Number(file.size) || 0;
      try {
        await env.FEEDBACK_BUCKET.put(attKey, file.stream(), { httpMetadata: { contentType: attType } });
      } catch {
        if (created) { try { await db.prepare('DELETE FROM chat_sessions WHERE id = ?').bind(activeSid).run(); } catch {} }
        return lcJson({ ok: false, error: '附件上传失败，请稍后重试' }, 500);
      }
    }

    let msgId = 0;
    try {
      const ins = await db.prepare(
        "INSERT INTO chat_messages (session_id, sender, body, att_key, att_type, att_name, att_size, created_at) VALUES (?, 'user', ?, ?, ?, ?, ?, ?) RETURNING id"
      ).bind(activeSid, body, attKey, attType, attName, attSize, t).first();
      msgId = Number(ins && ins.id) || 0;
      const preview = lcCleanPreview(body || (attKey ? (attType.startsWith('video/') ? '[视频]' : '[图片]') : ''));
      await db.prepare(
        "UPDATE chat_sessions SET status = 'open', unread_admin = unread_admin + 1, last_msg = ?, last_sender = 'user', last_msg_at = ?, updated_at = ? WHERE id = ?"
      ).bind(preview, t, t, activeSid).run();
    } catch {
      if (attKey) { try { await env.FEEDBACK_BUCKET.delete(attKey); } catch {} }
      return lcJson({ ok: false, error: '消息保存失败，请稍后重试' }, 500);
    }

    const adminPresence = await getAdminPresence(db);
    const cookieToken = newToken || token;
    return lcJson(
      {
        ok: true,
        sessionId: activeSid,
        ...(newToken ? { token: newToken } : {}),
        ...adminPresence,
        humanVerified: true,
        message: { id: msgId, sender: 'user', body, attKey, attType, attName, attSize, createdAt: t },
      },
      200,
      cookieToken ? { 'Set-Cookie': lcMakeAuthCookie(activeSid, cookieToken) } : undefined
    );
  }

  async function handleFile(request, env) {
    if (request.method !== 'GET') return new Response('方法不支持', { status: 405 });
    const db = env && env.PARSE_DB;
    if (!db || !env.FEEDBACK_BUCKET) return new Response('未绑定存储', { status: 500 });
    const clientIp = request.headers.get('cf-connecting-ip') || '';
    if (await isBlocked(db, clientIp, '', request.headers.get('X-Device-Fp') || '')) {
      return new Response('访问受限', { status: 403 });
    }
    const sp = new URL(request.url).searchParams;
    const key = sp.get('key') || '';
    const sid = sp.get('sid') || '';
    const token = lcTokenFor(request, sid);
    const m = key.match(/^chat\/(ch_[a-z0-9_]{6,64})\/[A-Za-z0-9._-]{1,120}$/);
    if (!m || m[1] !== sid || key.includes('..')) return new Response('参数错误', { status: 400 });
    const auth = await authSession(db, sid, token);
    if (!auth.ok || !auth.exists) return new Response('无权访问', { status: 403 });
    let range = null;
    const rm = (request.headers.get('Range') || '').match(/^bytes=(\d*)-(\d*)$/);
    if (rm && (rm[1] || rm[2])) {
      if (rm[1]) { range = { offset: Number(rm[1]) }; if (rm[2]) range.length = Number(rm[2]) - Number(rm[1]) + 1; }
      else range = { suffix: Number(rm[2]) };
      if (range.length !== undefined && !(range.length > 0)) range = null;
    }
    let obj;
    try { obj = await env.FEEDBACK_BUCKET.get(key, range ? { range } : undefined); }
    catch { range = null; obj = await env.FEEDBACK_BUCKET.get(key); }
    if (!obj) return new Response('文件不存在', { status: 404 });
    const type = lcNormType(obj.httpMetadata && obj.httpMetadata.contentType);
    const h = new Headers({
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'private, max-age=300',
    });
    if (lcSafeType(type)) {
      h.set('Content-Type', type);
    } else {
      h.set('Content-Type', 'application/octet-stream');
      h.set('Content-Disposition', 'attachment; filename="file.bin"');
    }
    let status = 200;
    if (range && obj.range && obj.size) {
      const r = obj.range;
      const start = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : (r.offset || 0);
      const len = r.suffix !== undefined ? obj.size - start : (r.length !== undefined ? r.length : obj.size - start);
      const end = Math.min(obj.size - 1, start + len - 1);
      if (start >= obj.size) return new Response('范围无效', { status: 416, headers: { 'Content-Range': 'bytes */' + obj.size } });
      status = 206;
      h.set('Content-Range', 'bytes ' + start + '-' + end + '/' + obj.size);
      h.set('Content-Length', String(end - start + 1));
    } else if (obj.size) h.set('Content-Length', String(obj.size));
    return new Response(obj.body, { status, headers: h });
  }

  async function handle(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === '/api/chat/status' && request.method === 'GET') return handleStatus(request, env);
    if (p === '/api/chat/messages' && request.method === 'GET') return handleMessages(request, env);
    if (p === '/api/chat/send') return handleSend(request, env);
    if (p === '/api/chat/file') return handleFile(request, env);
    return null;
  }

  return { handle };
}
const feedbackChat = /* @__PURE__ */ createLiveChat('deepseek');

export default {
  async fetch(request, env, ctx) {
    if (GAME_ADMIN_RE.test(new URL(request.url).pathname)) {
      const g = await gameAdminGate(request, env);
      if (g.resp) return gameAdminCors(g.resp, g);
      return gameAdminCors(await routeRequest(request, env, ctx), g);
    }
    return routeRequest(request, env, ctx);
  },
};

async function routeRequest(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/chat/')) {
      const feedback = await feedbackChat.handle(request, env);
      if (feedback) return feedback;
    }
    if (url.pathname === '/api/chat' && request.method === 'POST') return handleChat(request, env, ctx);
    if (url.pathname === '/api/chat-load' && request.method === 'POST') return handleChatLoad(request, env, ctx);
    if (url.pathname === '/api/chat-load/sample') return handlePressureSample(request, env);
    if (url.pathname === '/api/chat-load/history' && request.method === 'GET') return handlePressureHistory(request, env);
    if (url.pathname === '/api/user/balance' && request.method === 'GET') return handleWeeklyBalance(request, env);
    if (url.pathname === '/api/user/reset-card' || url.pathname === '/api/admin/reset-cards') {
      const handler = url.pathname === '/api/user/reset-card' ? handleResetCard : handleAdminResetCards;
      let response;
      try { response = await handler(request,env); }
      catch { response = json({ok:false,error:'操作结果暂时无法确认，请刷新核对剩余张数'},503); }
      response.headers.set('Cache-Control','private, no-store');
      return response;
    }
    if (url.pathname === '/api/user/delete') {
      const response = await handleDeleteOwnAccount(request, env);
      response.headers.set('Cache-Control','private, no-store');
      return response;
    }
    if (url.pathname === '/api/auth' && request.method === 'POST') return handleAuth(request, env);
    if (url.pathname === '/api/reply-vote' || url.pathname === '/api/admin/reply-votes') {
      const admin = url.pathname === '/api/admin/reply-votes';
      if (request.method !== (admin ? 'GET' : 'POST')) return json({ok:false,error:'请求方法错误'},405);
      let response;
      try { response = await (admin ? handleAdminVotes : handleReplyVote)(request,env); }
      catch { response = json({ok:false,error:'消息评价暂时不可用，请稍后重试'},503); }
      response.headers.set('Cache-Control','private, no-store');
      return response;
    }
    if (url.pathname === '/api/convs' && request.method === 'GET') return handleConvsList(request, env);
    if (url.pathname === '/api/conv' && request.method === 'GET') return handleConvGet(request, env);
    if (url.pathname === '/api/conv' && request.method === 'POST') return handleConvSave(request, env);
    if (url.pathname === '/api/conv' && request.method === 'DELETE') return handleConvDelete(request, env);
    if (url.pathname === '/api/admin/login') return handleAdminLogin(request, env);
    if (url.pathname === '/api/admin/logout') return handleAdminLogout(request);
    if (url.pathname === '/api/admin/users') return handleAdminUsers(request, env);
    if (url.pathname === '/api/admin/reconcile') return handleAdminReconcile(request, env);
    if (url.pathname === '/api/admin/user-convs') return handleAdminUserConvs(request, env);
    if (url.pathname === '/api/admin/conv') return handleAdminConvView(request, env);
    if (url.pathname === '/api/admin/delete-user' && request.method === 'POST') return handleAdminDeleteUser(request, env);
    if (url.pathname === '/api/admin/feedbacks' && request.method === 'DELETE') return handleAdminFeedbackDelete(request, env);
    if (url.pathname === '/api/admin/feedbacks') return handleAdminFeedbacks(request, env);
    if (url.pathname === '/api/admin/blacklist') return handleAdminBlacklist(request, env);
    if (url.pathname === '/api/admin/bans') return handleAdminBans(request, env);
    if (url.pathname === '/api/admin/ban') return handleAdminBan(request, env);
    if (url.pathname === '/api/admin/sysprompt') return handleAdminSysprompt(request, env);
    if (url.pathname === '/api/admin/model-health') return handleModelHealth(request, env);
    if (url.pathname === '/api/admin/balance') return handleAdminBalance(request, env);
    if (url.pathname === '/api/admin/pricing') return handleAdminPricing(request, env);
    if (url.pathname === '/api/admin/feedback-file') return handleAdminFeedbackFile(request, env);
    if (url.pathname === '/admin' || url.pathname === '/admin.html' || url.pathname === '/admin/') return serveAdminPage(request, env);
    if (url.pathname === '/api/pricing-period' && request.method === 'GET') return handlePricingPeriod(env, url.searchParams.get('rates') === '1');
    if (url.pathname === '/api/turnstile-key') {
      return json({ ok: true, siteKey: (env.TURNSTILE_SITE_KEY || '').trim() });
    }
    if (url.pathname === '/api/feedback' && request.method === 'OPTIONS') {
      // 预检：只给允许的来源回显 Origin（不再用 *）
      const oi = feedbackOrigin(request, env);
      return feedbackCors(new Response(null, { status: oi.allowed ? 204 : 403, headers: {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      }}), oi);
    }
    if (url.pathname === '/api/feedback' && request.method === 'POST') {
      const oi = feedbackOrigin(request, env);
      return feedbackCors(await handleFeedbackSubmit(request, env, oi), oi);
    }
    if (url.pathname === '/api/kv-health' && request.method === 'GET') {
      return handleKvHealth(request, env);
    }
    // 所有 /api/* 的 CORS 预检统一放行（含后台管理接口，否则跨域 POST 会被浏览器直接拦截）
    if (url.pathname.startsWith('/api/') && request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      }});
    }
    const gameHandler = GAME_ROUTES.get(request.method + ' ' + url.pathname);
    if (gameHandler) {
      let response;
      try { response = await gameHandler(request, env); }
      catch (error) {
        if (!(error instanceof WordListUnavailable)) throw error;
        response = error.response();
      }
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(response.body, { status: response.status, headers });
    }
    if (url.pathname === '/api/feedback' && request.method === 'GET') return handleFeedbackList(request, env);
    if (url.pathname === '/api/feedback' && request.method === 'DELETE') return handleFeedbackDelete(request, env);
    if (url.pathname.startsWith('/api/fb-file/')) return handleFeedbackFile(request, env);
    if (url.pathname === '/bg-closure-v2.jpg') {
      // 带版本号的背景图：长缓存，换图时改文件名
      const ar = await env.ASSETS.fetch(request);
      if (ar.status === 304) return ar;
      if (ar.status === 404 || ((ar.status === 200 || ar.status === 206) && !/^image\//.test(ar.headers.get('content-type') || ''))) return new Response('Not found', { status: 404 });
      if (ar.status !== 200 && ar.status !== 206) return ar;
      const h = new Headers(ar.headers);
      h.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(ar.body, { status: ar.status, headers: h });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') &&
        (url.pathname.startsWith('/dsh-closure/assets/') || url.pathname.startsWith('/fonts/'))) {
      const ar = await env.ASSETS.fetch(request);
      if (ar.status !== 200 && ar.status !== 206) return ar;
      const h = new Headers(ar.headers);
      h.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
      return new Response(ar.body, { status: ar.status, headers: h });
    }
    return env.ASSETS.fetch(request);
}
