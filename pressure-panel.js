// 首次打开压力面板时加载。数据只在面板可见时请求，选日期和切换范围都在本地完成。
const el = id => document.getElementById(id);
const panel = el('siteLoadPanel');
const grip = el('pressureGrip');
const span = el('pressureSpan');
const graph = el('pressureGraph');
const empty = el('pressureEmpty');
const hint = el('pressureHistoryHint');
const slider = el('pressureDays');
const line = el('pressureCurve');
const area = el('pressureArea');
const points = el('pressurePoints');
const guide = el('pressureGuide');
const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
let request;
let records = [];
let days = [];
let length = 30;
let ceiling = 100;

const pct = (n, max) => n * 100 / max + '%';
const xOf = index => pct(index, days.length - 1);
const yOf = day => pct(ceiling - day.average, ceiling);
function hasData(day) {
  return Number.isFinite(day.average) && day.average >= 0 && day.average <= 100 && day.samples > 0;
}
function dateLabel(day, short = false) {
  const [, month, date] = day.day.split('-').map(Number);
  return short ? month+'/'+date : month+'月'+date+'日';
}

// 相邻斜率异号时切线取零，同号时取调和平均。曲线不超出真实峰谷，缺测处另起一段。
function drawTrace() {
  const dx = 300 / (days.length - 1);
  const ys = days.map(day => hasData(day) ? 90 * (1 - day.average / ceiling) : null);
  const slope = i => {
    if (ys[i-1] == null || ys[i+1] == null) return 0;
    const a = ys[i] - ys[i-1], b = ys[i+1] - ys[i];
    return a*b <= 0 ? 0 : 2*a*b/(a+b);
  };
  const dots = document.createDocumentFragment();
  let stroke = '', wash = '', segment = '', start = 0;
  for (let i = 0; i < days.length; i++) {
    const y = ys[i], x = i*dx;
    if (y === null) continue;
    if (ys[i-1] == null) {
      start = x;
      segment = 'M'+x+' '+y;
    } else {
      segment += ' C'+(x-2*dx/3)+' '+(ys[i-1]+slope(i-1)/3)+' '+(x-dx/3)+' '+(y-slope(i)/3)+' '+x+' '+y;
    }
    if (length === 7 || (ys[i-1] == null && ys[i+1] == null)) {
      const dot = document.createElement('i');
      dot.style.left = xOf(i);
      dot.style.top = yOf(days[i]);
      dots.append(dot);
    }
    if (ys[i+1] == null) {
      stroke += segment;
      wash += segment+' L'+x+' 90 H'+start+' Z';
    }
  }
  const changed = line.getAttribute('d') !== stroke || graph.hidden;
  line.setAttribute('d', stroke);
  area.setAttribute('d', wash);
  points.replaceChildren(dots);
  if (changed && !reduce.matches && !navigator.connection?.saveData) {
    el('pressureTrace').animate?.([{clipPath:'inset(-8px 100% -8px -8px)'},{clipPath:'inset(-8px)'}],
      {duration:460,easing:'cubic-bezier(.22,.78,.22,1)'});
  }
}

function showDay(index) {
  const day = days[index];
  if (!day) return;
  const valid = hasData(day);
  const label = (index === days.length-1 ? '今天' : dateLabel(day)) +
    (valid ? ' · '+day.average+' 分  ·  '+day.samples+' 次采样' : ' · 暂无采样');
  if (hint.textContent !== label) hint.textContent = label;
  slider.setAttribute('aria-valuetext', dateLabel(day)+(valid ? '，日均压力 '+day.average+' 分，'+day.samples+' 次采样' : '，暂无采样'));
  guide.style.left = xOf(index);
  guide.classList.toggle('no-sample', !valid);
  if (valid) guide.style.setProperty('--at',yOf(day));
}
function displayMessage(message, retry = false) {
  graph.hidden = true;
  hint.textContent = '';
  empty.hidden = false;
  empty.firstElementChild.textContent = message;
  el('pressureRetry').hidden = !retry;
}
function render(keepSelection) {
  if (!records.length) return;
  const previous = keepSelection && days[slider.valueAsNumber]?.day;
  days = records.slice(-length);
  const samples = days.filter(hasData);
  if (!samples.length) {
    displayMessage('这段时间还没有压力采样');
    return;
  }
  const peak = Math.max(...samples.map(day => day.average));
  ceiling = [10,20,40,60,80,100].find(n => peak <= n);
  el('pressureMax').textContent = ceiling;
  el('pressureMid').textContent = ceiling/2;
  const axis = graph.querySelector('.trend-dates');
  axis.children[0].textContent = dateLabel(days[0],true);
  axis.children[1].textContent = dateLabel(days[Math.floor(length/2)],true);
  const current = days.findIndex(day => day.day === previous);
  slider.max = length-1;
  slider.value = current < 0 ? length-1 : current;
  drawTrace();
  showDay(slider.valueAsNumber);
  empty.hidden = true;
  graph.hidden = false;
}
slider.addEventListener('input', () => showDay(slider.valueAsNumber));
slider.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || event.buttons || graph.hidden) return;
  const box = slider.parentElement.getBoundingClientRect();
  const ratio = Math.max(0,Math.min(1,(event.clientX-box.left)/box.width));
  const index = Math.round(ratio*(days.length-1));
  if (index !== slider.valueAsNumber) {
    slider.value = index;
    showDay(index);
  }
});
span.addEventListener('click', event => {
  const next = Number(event.target.dataset.days);
  if (length === next || (next !== 7 && next !== 30)) return;
  length = next;
  for (const button of span.children) button.setAttribute('aria-pressed',String(button === event.target));
  render(false);
});
el('pressureRetry').addEventListener('click', () => refresh());
export async function refresh() {
  if (!panel.open || request) return;
  const active = request = new AbortController();
  const timer = setTimeout(() => active.abort(),8000);
  if (!records.length) displayMessage('正在获取趋势…');
  try {
    const response = await fetch('/api/chat-load/history',{headers:authHeaders(),signal:active.signal});
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (active !== request || !panel.open) return;
    if (!data.ok || !Array.isArray(data.days) || data.days.length !== 30 ||
        data.days.some(d => !d || !/^\d{4}-\d\d-\d\d$/.test(d.day))) throw new Error();
    records = data.days;
    render(true);
  } catch {
    if (active === request && panel.open) {
      records = days = [];
      displayMessage('暂时无法加载趋势',true);
    }
  } finally {
    clearTimeout(timer);
    if (active === request) request = null;
  }
}

// 只在拖动标题区域时响应下拉，图表的横向检视和内容滚动互不抢手势。
let drag;
function resetGrip() {
  drag = null;
  panel.classList.remove('is-pulling');
  panel.style.removeProperty('--pull');
}
grip.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.pointerType === 'mouse' || e.target.closest('button') ||
      panel.classList.contains('is-closing') || panel.scrollTop > 0) return;
  grip.setPointerCapture(e.pointerId);
  drag = {id:e.pointerId, y:e.clientY, t:e.timeStamp};
});
grip.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id || reduce.matches) return;
  panel.classList.add('is-pulling');
  panel.style.setProperty('--pull', Math.max(0,e.clientY-drag.y)+'px');
});
grip.addEventListener('pointerup', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dy = e.clientY-drag.y;
  if (dy>84 || (dy>32 && dy/(e.timeStamp-drag.t)>.6)) dismissPressure();
  else resetGrip();
});
grip.addEventListener('lostpointercapture', () => {
  if (!panel.classList.contains('is-closing')) resetGrip();
});
export function close() {
  request?.abort();
  request = null;
  records = days = [];
  resetGrip();
  displayMessage('正在获取趋势…');
}
