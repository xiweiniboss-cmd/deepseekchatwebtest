import { ipLimitKey, safeEqual, sha256 } from './shared.js';

// 与 allfeedback/shared/live-chat.js 使用同一会话协议和站长收件箱。
const SITE = 'deepseek';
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
// Reading an archive must not rotate the cookie used by the current thread's media.
const chatCookie = (sid, history) =>
  (sid.startsWith(GUEST_PREFIX) ? 'cl_chat_guest_auth' : 'cl_chat_auth') + (history ? '_history' : '');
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

function lcRandHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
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

function lcReadAuthCookie(request, sid, history) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === chatCookie(sid, history)) {
      const val = part.slice(idx + 1).trim();
      const dot = val.indexOf('.');
      if (dot > 0) return { sid: val.slice(0, dot), token: val.slice(dot + 1) };
    }
  }
  return { sid: '', token: '' };
}

function lcMakeAuthCookie(sid, token, history) {
  const scope = history ? '/api/chat/file/' + sid + '; Max-Age=3600' : '/api/chat; Max-Age=2592000';
  return chatCookie(sid, history) + '=' + sid + '.' + token + '; Path=' + scope + '; HttpOnly; Secure; SameSite=Strict';
}

function lcTokenFor(request, sid, history = false) {
  const hdr = request.headers.get('X-Chat-Token') || '';
  if (hdr) return hdr;
  const ck = lcReadAuthCookie(request, sid, history);
  if (ck.sid && ck.token && (!sid || ck.sid === sid)) return ck.token;
  return '';
}

async function getAdminPresence(db) {
  try {
    const r = await db.prepare("SELECT last_seen FROM chat_presence WHERE k = 'admin'").first();
    // A negative timestamp preserves the last heartbeat after explicit logout.
    const ts = Number(r && r.last_seen);
    if (Number.isFinite(ts) && ts !== 0) {
      const age = Math.max(0, Date.now() - Math.abs(ts));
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
  const row = await db.prepare('SELECT id, token_hash, status, unread_user, updated_at FROM chat_sessions WHERE id = ? AND site = ?').bind(sid, SITE).first();
  if (!row) return { ok: true, exists: false, row: null };
  const hash = await sha256(token);
  if (!safeEqual(hash, row.token_hash || '')) return { ok: false, exists: true, row: null };
  return { ok: true, exists: true, row };
}

async function isBlocked(db, rawIp, deviceId, fp) {
  const conds = [], args = [];
  const ip = String(rawIp || '').trim().toLowerCase();
  const ip64 = ipLimitKey(ip);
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
  const ip = ipLimitKey(rawIp);
  if (!sid || !ip) return false;
  try {
    const r = await db.prepare('SELECT exp FROM rate_counter WHERE k = ?').bind('chat_hp:' + sid + ':' + ip).first();
    return !!(r && Number(r.exp) > Date.now());
  } catch {
    return false;
  }
}

async function grantHumanPass(db, sid, rawIp) {
  const ip = ipLimitKey(rawIp);
  if (!sid || !ip) return;
  const t = Date.now();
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
  const t = Date.now();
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

const quotas = {
  message: ['chat', DAILY_MSG_LIMIT, MSG_COOLDOWN_MS, '今日发送消息过多，请明天再试', '发送太快了，请稍等一下'],
  session: ['chat_sess', DAILY_SESSION_LIMIT, 0, '今日新建对话过多，请明天再试', '操作太频繁，请稍后重试'],
  upload: ['chat_up', DAILY_UPLOAD_LIMIT, 0, '今日发送图片/视频次数已达上限，请明天再试', '上传太快了，请稍后重试'],
};
function takeQuota(db, rawIp, kind) {
  const ip = ipLimitKey(rawIp);
  if (!ip) return {ok:false, status:503, error:'无法识别客户端，请稍后重试'};
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const [prefix, limit, cooldown, limitMsg, coolMsg] = quotas[kind];
  return takeDailyCounter(db, prefix + ':' + ip + ':' + day, limit, cooldown, limitMsg, coolMsg);
}

async function handleStatus(request, env) {
  const db = env && env.PARSE_DB;
  if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
  const sp = new URL(request.url).searchParams;
  const sid = sp.get('sessionId') || '';
  const token = lcTokenFor(request, sid);
  const adminPresence = await getAdminPresence(db);
  const humanRequired = lcTurnstileRequired(env);
  let unreadUser = 0, endedAt = 0, sessionStatus = '', exists = false, humanVerified = !humanRequired;
  if (sid && token) {
    const auth = await authSession(db, sid, token);
    if (auth.ok && auth.exists && auth.row) {
      exists = true;
      unreadUser = Number(auth.row.unread_user) || 0;
      sessionStatus = auth.row.status || 'open';
      if (sessionStatus === 'closed') endedAt = Number(auth.row.updated_at);
      if (humanRequired) {
        humanVerified = await hasHumanPass(db, sid, request.headers.get('cf-connecting-ip') || '');
      }
    }
  }
  return lcJson({ ok: true, ...adminPresence, unreadUser, sessionStatus, endedAt, exists, humanRequired, humanVerified });
}

// Only the owner of a given site/session credential can end it. Never erase the
// transcript or acknowledge the operator's unread messages. A lost response is retryable.
async function handleEnd(request, env) {
  if (!lcSameOrigin(request, true)) return lcJson({ ok: false, error: '禁止跨站请求' }, 403);
  const db = env.PARSE_DB;
  const sid = new URL(request.url).searchParams.get('sessionId') || '';
  const guest = request.headers.get('X-Chat-Entry') === 'welcome';
  const token = request.headers.get('X-Chat-Token') || '';
  const auth = await authSession(db, sid, token);
  if (!auth.ok || !auth.exists || guest !== sid.startsWith(GUEST_PREFIX)) {
    return lcJson({ ok: false, error: '会话校验失败' }, 403);
  }
  const row = await db.prepare(
    "UPDATE chat_sessions SET updated_at=CASE WHEN status='closed' THEN updated_at ELSE ? END, status='closed' " +
    'WHERE id=? AND site=? RETURNING updated_at'
  ).bind(Date.now(), sid, SITE).first();
  if (!row) return lcJson({ ok: false, error: '对话已不存在' }, 404);
  return lcJson({ ok: true, status: 'closed', endedAt: Number(row.updated_at) });
}

// Fetch only the summaries for the visible page. The browser keeps credentials
// and end times, never message bodies. No device/IP-based conversation lookup.
async function handleHistory(request, env) {
  if (!lcSameOrigin(request, true)) return lcJson({ ok: false, error: '禁止跨站请求' }, 403);
  if (!request.headers.get('Content-Type')?.startsWith('application/json') ||
      Number(request.headers.get('Content-Length')) > JSON_BODY_MAX) {
    return lcJson({ ok: false, error: '请求格式错误' }, 400);
  }
  const db = env.PARSE_DB;
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (await isBlocked(db, ip, '', request.headers.get('X-Device-Fp'))) return lcJson({ ok: false, error: '访问受限' }, 403);
  const guest = request.headers.get('X-Chat-Entry') === 'welcome';
  const items = (await request.json().catch(() => null))?.sessions;
  if (!Array.isArray(items) || !items.length || items.length > 20 || items.some(item =>
    typeof item?.sessionId !== 'string' || !SID_RE.test(item.sessionId) ||
    guest !== item.sessionId.startsWith(GUEST_PREFIX) || typeof item.token !== 'string' || !TOKEN_RE.test(item.token))) {
    return lcJson({ ok: false, error: '无效的对话列表' }, 400);
  }
  const hashes = new Map(await Promise.all(items.map(async item => [item.sessionId, await sha256(item.token)])));
  const rows = await db.prepare(
    'SELECT id,token_hash,last_msg,last_sender,unread_user,' +
    " (SELECT CASE WHEN body<>'' THEN substr(body,1,120) WHEN att_type LIKE 'video/%' THEN '[视频]' ELSE '[图片]' END" +
    ' FROM chat_messages WHERE session_id=s.id ORDER BY id LIMIT 1) AS title' +
    ' FROM chat_sessions s WHERE site=? AND id IN (' + items.map(() => '?').join(',') + ')'
  ).bind(SITE, ...items.map(item => item.sessionId)).all();
  const summaries = [];
  for (const row of rows.results || []) {
    if (!safeEqual(hashes.get(row.id), row.token_hash || '')) continue;
    summaries.push({ sessionId: row.id, title: lcCleanPreview(row.title), lastMessage: lcCleanPreview(row.last_msg),
      fromAdmin: row.last_sender === 'admin', unread: Number(row.unread_user) > 0 });
  }
  return lcJson({ ok: true, summaries });
}

async function handleMessages(request, env) {
  const db = env && env.PARSE_DB;
  if (!db || typeof db.prepare !== 'function') return lcJson({ ok: false, error: '对话服务暂不可用' }, 503);
  const clientIp = request.headers.get('cf-connecting-ip') || '';
  const fp = request.headers.get('X-Device-Fp') || '';
  if (await isBlocked(db, clientIp, '', fp)) return lcJson({ ok: false, error: '访问受限' }, 403);
  const sp = new URL(request.url).searchParams;
  const sid = sp.get('sessionId') || '';
  const history = sp.get('history') === '1';
  const token = history ? request.headers.get('X-Chat-Token') || '' : lcTokenFor(request, sid);
  const beforeId = sp.has('beforeId') ? Number(sp.get('beforeId')) : Number.MAX_SAFE_INTEGER;
  if (history && (!Number.isSafeInteger(beforeId) || beforeId < 1)) return lcJson({ ok: false, error: '无效的消息位置' }, 400);
  const afterId = Math.max(0, parseInt(sp.get('afterId') || '0', 10) || 0);
  const adminPresence = await getAdminPresence(db);
  const auth = await authSession(db, sid, token);
  if (!auth.ok) return lcJson({ ok: false, error: '会话校验失败' }, 403);
  if (!auth.exists) return lcJson({ ok: true, exists: false, ...adminPresence, status: '', messages: [] });
  const rows = await db.prepare(
    'SELECT id, sender, body, att_key, att_type, att_name, att_size, created_at FROM chat_messages WHERE session_id = ? ' +
    (history ? 'AND id < ? ORDER BY id DESC LIMIT 101' : 'AND id > ? ORDER BY id ASC LIMIT 100')
  ).bind(sid, history ? beforeId : afterId).all();
  const messages = rows.results || [];
  const hasEarlier = history && messages.length > 100;
  const list = (history ? messages.slice(0, 100).reverse() : messages).map((m) => ({
    id: Number(m.id),
    sender: m.sender,
    body: m.body || '',
    attKey: m.att_key || '',
    attType: m.att_type || '',
    attName: m.att_name || '',
    attSize: Number(m.att_size) || 0,
    createdAt: Number(m.created_at) || 0,
  }));
  const readingLatest = history ? !sp.has('beforeId') : auth.row.status !== 'closed';
  if (readingLatest && Number(auth.row.unread_user) > 0) {
    try { await db.prepare('UPDATE chat_sessions SET unread_user = 0 WHERE id = ?').bind(sid).run(); } catch {}
  }
  return lcJson(
    { ok: true, exists: true, status: auth.row.status || 'open', ...adminPresence, messages: list,
      ...(auth.row.status === 'closed' ? { endedAt: Number(auth.row.updated_at) } : {}), ...(history ? {hasEarlier} : {}) },
    200,
    // One narrow media path per archived thread, including when two tabs open
    // different transcripts at once. Text-only pages need no additional cookie.
    !history || list.some(m => m.attKey) ? { 'Set-Cookie': lcMakeAuthCookie(sid, token, history) } : undefined
  );
}

const closedSession = () => lcJson({ ok: false, code: 'SESSION_CLOSED', error: '对话已结束，请在新对话中发送' }, 409);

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
    if (auth.row?.status === 'closed') return closedSession();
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

  const quota = await takeQuota(db, clientIp, 'message');
  if (!quota.ok) return lcJson({ ok: false, error: quota.error }, quota.status || 429);

  if (!activeSid) {
    const sq = await takeQuota(db, clientIp, 'session');
    if (!sq.ok) return lcJson({ ok: false, error: sq.error }, sq.status || 429);
  }
  if (file) {
    const uq = await takeQuota(db, clientIp, 'upload');
    if (!uq.ok) return lcJson({ ok: false, error: uq.error }, uq.status || 429);
  }

  const t = Date.now();
  let newToken = '';
  let created = false;
  if (!activeSid) {
    activeSid = (guest ? GUEST_PREFIX : 'ch_') + t.toString(36) + '_' + lcRandHex(8);
    newToken = lcRandHex(24);
    const tokenHash = await sha256(newToken);
    const cf = request.cf || {};
    const country = lcStr(cf.country, 8).toUpperCase().replace(/[^A-Z]/g, '');
    const region = lcStr(cf.region, 60);
    const city = lcStr(cf.city, 60);
    const ua = lcStr(request.headers.get('user-agent'), 200);
    await db.prepare(
      'INSERT INTO chat_sessions (id, token_hash, site, page, ip, country, region, city, device_id, ua, status, unread_admin, unread_user, last_msg, last_sender, last_msg_at, created_at, updated_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, 0, '', '', 0, ?, ?)"
    ).bind(activeSid, tokenHash, SITE, page, lcStr(clientIp, 64), country, region, city, deviceId, ua, t, t).run();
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
      "INSERT INTO chat_messages (session_id, sender, body, att_key, att_type, att_name, att_size, created_at) " +
      "SELECT ?, 'user', ?, ?, ?, ?, ?, ? WHERE EXISTS " +
      "(SELECT 1 FROM chat_sessions WHERE id=? AND site=? AND status='open') RETURNING id"
    ).bind(activeSid, body, attKey, attType, attName, attSize, t, activeSid, SITE).first();
    // A different tab can finish the conversation during an upload.
    if (!ins) {
      if (attKey) { try { await env.FEEDBACK_BUCKET.delete(attKey); } catch {} }
      return closedSession();
    }
    msgId = Number(ins && ins.id) || 0;
    const preview = lcCleanPreview(body || (attKey ? (attType.startsWith('video/') ? '[视频]' : '[图片]') : ''));
    await db.prepare(
      "UPDATE chat_sessions SET unread_admin = unread_admin + 1, last_msg = ?, last_sender = 'user', last_msg_at = ?, updated_at = ? WHERE id = ?"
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
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || '';
  const history = url.pathname.startsWith('/api/chat/file/');
  const sid = history ? url.pathname.slice('/api/chat/file/'.length) : url.searchParams.get('sid') || '';
  const token = lcTokenFor(request, sid, history);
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

export { handleStatus, handleMessages, handleSend, handleFile, handleEnd, handleHistory };
