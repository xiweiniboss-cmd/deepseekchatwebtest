// Only short, single-location forecast requests use this path. History,
// comparisons and broader questions stay on the normal retrieval path.
const CONDITIONS = {
  0:'晴',1:'大致晴朗',2:'局部多云',3:'阴',45:'雾',48:'雾凇',
  51:'微弱毛毛雨',53:'毛毛雨',55:'较强毛毛雨',56:'冻毛毛雨',57:'强冻毛毛雨',
  61:'小雨',63:'中雨',65:'大雨',66:'冻雨',67:'强冻雨',
  71:'小雪',73:'中雪',75:'大雪',77:'雪粒',80:'小阵雨',81:'阵雨',82:'强阵雨',
  85:'阵雪',86:'强阵雪',95:'雷暴',96:'雷暴伴冰雹',99:'强雷暴伴冰雹',
};
const DAY = 86400000;
const localDate = now => new Date(now + 8*3600000).toISOString().slice(0,10);

export function weatherPlan(query, now) {
  if (query.length > 64 || !/天气|气温|温度|多少度|下雨|下雪|有雨|有雪|带伞/.test(query)) return null;
  if (/历史|往年|去年|昨天|昨日|上周|过去|一周|未来|台风|预警|空气质量|对比|比较|新闻|为什么|原理|如何预测|怎么预测|软件|原因|气候|、|\d+年\d+月(?!\d)|\d+天/.test(query)) return null;
  if (/(?:和|以及|与)(?!气温|温度|天气|穿衣|降水|风力|湿度|浩特|田)/.test(query)) return null;
  const dates = query.match(/今天|今日|今晚|今早|明天|明日|明晚|后天|后日|(?:\d{4}[-年])?\d{1,2}[-月]\d{1,2}[日号]?/g) || [];
  if (dates.length > 1) return null;
  const day = dates[0] || '';
  let offset = day.startsWith('明') ? 1 : day.startsWith('后') ? 2 : 0;
  if (/^\d/.test(day)) {
    const nums = day.match(/\d+/g).map(Number);
    offset = [0,1,2].find(n=>localDate(now+n*DAY).split('-').slice(-nums.length)
      .every((v,i)=>Number(v)===nums[i]));
    if (offset === undefined) return null;
  }
  const stripped = query.replace(day,'').replace(/[\s，。！？,!?：:]/g,'')
    .replace(/^(?:你好|请问|麻烦|请|帮我|给我|告诉我|我想知道|我想问|我想看|查一下|查查|查询|看一下|看看|播报|一下|联网搜索|搜索|中国|在|是几号)+/u,'')
    .replace(/现在|当前|实时|最新|此刻|当地|白天|晚上|早上|上午|下午|夜间|这会儿/g,'');
  const place = stripped.replace(/^天气预报(?!的)(?=[\u3400-\u9fff]{2,8}$)/u,'')
    .replace(/的?(?:天气预报|天气|气温|温度|多少度|会不会下雨|会不会下雪|会下雨|会下雪|下雨|下雪|有雨|有雪|需要带伞|要带伞|带伞).*$/u,'');
  const match = /^(?:(江苏|浙江|安徽|山东|广东|河北|河南|福建|湖北|湖南|江西|四川|云南|陕西|山西|吉林|辽宁|贵州|甘肃|海南|青海|黑龙江)省?)?([\u3400-\u9fff]{2,8})$/u.exec(place);
  if (!match || /我这|这里|本地|附近|哪里|什么|全国|怎样|如何/.test(place)) return null;
  return {city:match[2], province:match[1] || '', date:localDate(now+offset*DAY), today:offset===0};
}

async function read(url, signal, ttl) {
  const response = await fetch(url.toString(),{signal,cf:{cacheTtl:ttl,cacheEverything:true}});
  if (!response.ok) throw Error('Weather service unavailable');
  return response.json();
}

export async function weatherSource(plan, now) {
  // The geocoder gets only the place name. The forecast API gets coordinates.
  const ctrl = new AbortController();
  const timeout = setTimeout(()=>ctrl.abort(),4500);
  try {
    const geo = new URL('https://geocoding-api.open-meteo.com/v1/search');
    geo.search = new URLSearchParams({name:plan.city,language:'zh',count:'10',countryCode:'CN'});
    const {results} = await read(geo,ctrl.signal,86400);
    const normalize = s => String(s||'').replace(/市$/,'');
    const candidates = (results || []).filter(v=>v.country_code==='CN' &&
      normalize(v.name)===normalize(plan.city) && (!plan.province || v.admin1?.startsWith(plan.province)) &&
      Number.isFinite(v.latitude) && Number.isFinite(v.longitude));
    const seats = candidates.filter(v=>/^PPL[AC]/.test(v.feature_code));
    const matches = seats.length ? seats : candidates;
    if (!matches.length || new Set(matches.map(v=>v.admin1)).size > 1) return null;
    const location = matches[0];
    const region = normalize(location.admin1)===normalize(location.name) ? '' : location.admin1;
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude:location.latitude,longitude:location.longitude,timezone:'Asia/Shanghai',
      current:'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
      daily:'temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max',
      wind_speed_unit:'ms',forecast_days:'3',
    });
    const {current,daily,utc_offset_seconds} = await read(url,ctrl.signal,300);
    if (utc_offset_seconds!==28800) return null;
    const stamp = Date.parse(current?.time+'+08:00');
    if (!Number.isFinite(stamp) || stamp>now+5*60000 || now-stamp>90*60000) return null;
    const i = daily?.time?.indexOf(plan.date) ?? -1;
    if (i<0) return null;
    const lines = [];
    const add = (label,n,unit) => { if (Number.isFinite(n)) lines.push(label+n+unit); };
    if (plan.today && current.time.startsWith(plan.date) && Number.isFinite(current.temperature_2m)) {
      lines.push(current.time.replace('T',' ')+' 北京时间，当前模型估算：'+(CONDITIONS[current.weather_code]||''));
      add('气温',current.temperature_2m,'℃');
      add('体感',current.apparent_temperature,'℃');
      add('湿度',current.relative_humidity_2m,'%');
      add('风速',current.wind_speed_10m,'米/秒');
    }
    const min = daily.temperature_2m_min?.[i], max = daily.temperature_2m_max?.[i];
    if (Number.isFinite(min) && Number.isFinite(max)) {
      lines.push(plan.date+' 全天预报：'+(CONDITIONS[daily.weather_code?.[i]]||'')+' '+min+'～'+max+'℃');
      add('最高降水概率',daily.precipitation_probability_max?.[i],'%');
    }
    if (!lines.length) return null;
    return {编号:1,标题:[region,location.name].filter(Boolean).join(' ')+'天气',
      摘要:lines.join('；'),数据源:'Open-Meteo',来源:url.href};
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
