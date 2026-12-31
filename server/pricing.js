import { json } from './shared.js';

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

export {
  DEFAULT_PRICING, PRICING_KEYS, getPricing, parseHolidaysEx, isPeakTime, handlePricingPeriod,
  modelTier, num0, calcCost, usageCost6, chatUsageCharge
};
