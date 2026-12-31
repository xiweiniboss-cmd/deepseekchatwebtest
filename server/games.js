import { json } from './shared.js';

// 与其它站点共用的游戏接口。入口沿用主站的鉴权、词库和跨站来源检查。
export function createGameRoutes({adminAuth, hasSensitiveWords}) {
  // ---------- 刹车站：全网统计 + 实时排行榜 ----------
  // 存储设计：每局写入独立 key（brake_run_<时间戳>_<随机>_<s|f>_<设备>），append-only。
  // 原因：KV 为最终一致性，旧的"读计数→+1→写回"在快速连玩时会被旧数据覆盖导致丢记录。
  function brakeRunKey(ts, device, success) {
    const d = String(device || 'anon').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20) || 'anon';
    const r = Math.random().toString(36).slice(2, 6);
    return 'brake_run_' + String(ts).padStart(13, '0') + '_' + r + '_' + (success ? 's' : 'f') + '_' + d;
  }
  // 只接受对应前缀的键。游标异常时终止，避免重复操作或漏报清理失败。
  async function* keyPages(kv, prefix) {
    let cursor;
    do {
      const page = await kv.list({prefix, cursor, limit:1000});
      if (!page.list_complete && (!page.cursor || page.cursor === cursor)) throw Error('Invalid KV cursor');
      const names = page.keys.map(key => key.name);
      if (names.some(name => !name.startsWith(prefix))) throw Error('Invalid KV prefix');
      yield names;
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  }
  async function listKeys(kv, prefix) {
    const keys = [];
    for await (const names of keyPages(kv, prefix)) keys.push(...names);
    return keys;
  }
  async function readBoard(kv, prefix, valid) {
    const board = [];
    try {
      for await (const names of keyPages(kv, prefix)) {
        const values = await Promise.all(names.map(name => kv.get(name)));
        for (const value of values) {
          try {
            const row = JSON.parse(value);
            if (row && valid(row)) board.push(row);
          } catch { /* 跳过单条损坏的记录。 */ }
        }
      }
    } catch { /* 和旧排行榜一样，读取异常时保留已读到的数据。 */ }
    return board;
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
    const dups = new Set();
    for (const k of keys) {
      const m = /^brake_run_(\d+)_[a-z0-9]+_([sf])_([A-Za-z0-9]+)$/.exec(k);
      if (!m) continue;
      const sig = m[1] + '_' + m[3] + '_' + m[4]; // 时间戳_结果_设备（忽略随机段）
      if (seen.has(sig)) dups.add(k);
      else seen.add(sig);
    }
    if (!dups.size) return keys;
    await Promise.all(Array.from(dups, key => kv.delete(key)));
    return keys.filter(key => !dups.has(key));
  }
  // 刹车上报限流：单个 IP 每分钟最多 20 局（正常游玩一局至少十几秒，20/分钟只拦刷子）
  // 限流器自身故障时放行，不影响正常游玩
  function gameRateKey(prefix, ip) {
    const address = String(ip || '').replace(/[^a-zA-Z0-9.:]/g, '').slice(0, 45);
    return prefix + Math.floor(Date.now() / 60000) + '_' + address;
  }
  async function countGameWrite(kv, prefix, ip) {
    if (!kv) return true;
    try {
      const key = gameRateKey(prefix, ip);
      const n = (parseInt(await kv.get(key), 10) || 0) + 1;
      if (n > 20) return false;
      await kv.put(key, String(n), { expirationTtl: 75 });
    } catch { /* 沿用原策略，计数器不可用时不拦截正常成绩。 */ }
    return true;
  }
  function brakeRateLimit(kv, ip) {
    return !ip || countGameWrite(kv, 'brake_rl_', ip);
  }
  // 记录上报和成绩上报共用分钟计数。当本局已计数时不重复写入。
  async function admitScore(kv, ip) {
    if (!ip || !kv) return true;
    try {
      if (await kv.get(gameRateKey('brake_rl_', ip))) return true;
    } catch {}
    return brakeRateLimit(kv, ip);
  }
  function scoreRateError() {
    return json({ error: '手速太快了，歇一会儿再战' }, 429);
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
    if (!kv) return [];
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
    const board = await readBoard(kv, 'brake_best_', row => row.ms);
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
    if (await hasSensitiveWords(name, request, env)) name = '无名车手';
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
    let keys = await listKeys(kv, 'brake_run_');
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
    if (await hasSensitiveWords(name, request, env)) return json({ ok: false, error: '名字包含敏感词，换一个吧' }, 400);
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
      if (!await countGameWrite(kv, 'tp0k_bw_', ip)) return false;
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
    if (!kv) return [];
    const board = await readBoard(kv, 'tp0k_best_', row => typeof row.s === 'number');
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
    if (await hasSensitiveWords(nickname, request, env)) return json({ error: '昵称包含敏感词，换一个吧' }, 400);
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
    if (!await admitScore(kv, ip)) return scoreRateError();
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
  // 清理范围由路由指定。所有清理都要先鉴权，任何一步写失败都不能返回成功。
  function adminCleanup(remove) {
    return async (request, env) => {
      if (!(await adminAuth(request, env))) return json({ok:false, error:'无权'}, 403);
      if (!env.FEEDBACK_KV) return json({ok:false, error:'未启用'}, 503);
      try {
        const error = await remove(env.FEEDBACK_KV, request);
        return error ? json({ok:false, error}, 400) : json({ok:true});
      } catch {
        return json({ok:false, error:'清理未完成，请刷新核对后重试'}, 503);
      }
    };
  }
  async function clearPrefix(kv, prefix, filter) {
    for await (const names of keyPages(kv, prefix)) {
      const selected = filter ? names.filter(filter) : names;
      await Promise.all(selected.map(name => kv.delete(name)));
    }
  }
  function deleteEntry(bestKey, includeRuns = false) {
    return adminCleanup(async (kv, request) => {
      const body = await request.json().catch(() => null);
      const device = String(body?.device || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 20);
      if (!device) return '缺少设备';
      if (includeRuns) await clearPrefix(kv, 'brake_run_', key => key.endsWith('_' + device));
      await kv.delete(bestKey(device));
    });
  }

  // ---------- tp0k 游戏记录（每局都记，成功/失败） ----------
  // 每局一个 key：tp0k_rec_<ts36>_<rand>；后台按时间倒序取最近 200 条
  async function handleTp0kGameRecord(request, env) {
    const kv = env.FEEDBACK_KV;
    if (!kv) return json({ error: '未启用' }, 503);
    let b = {};
    try { b = await request.json(); } catch (e) {}
    let nickname = String(b.nickname || '').trim().slice(0, 12);
    if (!nickname || await hasSensitiveWords(nickname, request, env)) nickname = '无名车手';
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
      const names = await listKeys(kv, 'tp0k_rec_');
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
  async function deleteTp0kRecord(kv, request) {
    const body = await request.json().catch(() => null);
    const key = String(body?.key || '');
    if (!key.startsWith('tp0k_rec_')) return '记录不存在';
    await kv.delete(key);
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
    if (!n || await hasSensitiveWords(n, request, env)) n = '无名车手';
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
      if (!await countGameWrite(env.FEEDBACK_KV, 'zhijia_bw_', ent.ip)) return false;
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
    return saveZhijiaScore(request, env, {device, name:nickname, t:brakeTime, m:margin, r:reaction, s:score, stage:1, et:0});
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
    return saveZhijiaScore(request, env, {device, name:nickname, t:0, m:0, r:reaction, s:score, stage:2, et:escapeTime});
  }
  async function saveZhijiaScore(request, env, entry) {
    const ip = request.headers.get('cf-connecting-ip') || '';
    if (!await admitScore(env.FEEDBACK_KV, ip)) return scoreRateError();
    const ts = Date.now();
    let best = 0;
    try {
      const db = await zjDb(env);
      if (db) {
        const row = await db.prepare('SELECT s FROM zhijia_scores WHERE device = ?').bind(zjDev(entry.device)).first();
        if (typeof row?.s === 'number') best = row.s;
      }
    } catch {}
    if (entry.s > best) {
      const saved = await zjBoardSetDb(env, {...entry, ip, ts}).catch(() => false);
      if (!saved) return json({ error: '暂时无法同步服务器，成绩未能保存，请稍后再试' }, 503);
    }
    return json({ score:entry.s, best:Math.max(best, entry.s) });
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
        keys = await listKeys(kv, 'brake_run_');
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
  async function resetBrake(kv) {
    await clearPrefix(kv, 'brake_run_');
    await clearPrefix(kv, 'brake_best_');
    for (const key of ['brake_board_v1', 'brake_runs_v1', 'brake_stats_v1']) await kv.delete(key);
  }

  async function checkNickname(request, env) {
    let body = {};
    try { body = await request.json(); } catch {}
    const nickname = String(body.nickname || '').trim().slice(0, 12);
    if (!nickname) return json({ ok: false, error: '请先输入昵称' }, 400);
    if (await hasSensitiveWords(nickname, request, env)) return json({ ok: false, error: '昵称包含敏感词，换一个吧' }, 400);
    return json({ ok: true });
  }
  return new Map([
    ['POST /api/check-nickname', checkNickname],
    ['POST /api/brake/result', handleBrakeResult],
    ['GET /api/brake/stats', handleBrakeStats],
    ['POST /api/brake/check-name', handleBrakeCheckName],
    ['GET /api/brake/board', handleBrakeBoard],
    ['GET /api/leaderboard', handleTp0kLeaderboard],
    ['POST /api/score', handleTp0kScore],
    ['POST /api/game-record', handleTp0kGameRecord],
    ['GET /api/admin/tp0k/records', handleAdminTp0kRecords],
    ['POST /api/admin/tp0k/delete-record', adminCleanup(deleteTp0kRecord)],
    ['POST /api/admin/tp0k/clear-records', adminCleanup(kv => clearPrefix(kv, 'tp0k_rec_'))],
    ['GET /api/admin/tp0k/board', handleAdminTp0kBoard],
    ['POST /api/admin/tp0k/delete-entry', deleteEntry(tp0kBestKey)],
    ['POST /api/admin/tp0k/reset', adminCleanup(kv => clearPrefix(kv, 'tp0k_best_'))],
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
    ['POST /api/admin/brake/delete-entry', deleteEntry(brakeBestKey, true)],
    ['POST /api/admin/brake/reset', adminCleanup(resetBrake)],
  ]);
}
