// 管理台只读取聚合数据。仅用户确认后，才向同源后台请求一次付费检测。
(() => {
  const root = document.getElementById('modelHealth');
  const clock = document.getElementById('consoleClock');
  const names = { flash:'DeepSeek Flash', pro:'DeepSeek Pro', search:'联网搜索' };
  const codes = {
    ok:'正常', http_401:'密钥无效', http_402:'余额不足', http_403:'访问受限',
    http_429:'请求限流', http_400:'请求异常', http_404:'服务不存在', http_422:'参数异常',
    http_408:'请求超时', http_504:'服务超时', invalid:'响应异常', empty:'无有效内容',
    interrupted:'回复中断', timeout:'请求超时', network:'连接失败',
  };
  const fmt = ms => ms == null ? '—' : ms >= 1000 ? (ms/1000).toFixed(2) + ' s' : ms + ' ms';
  function time(ms, date = false) {
    if (!ms) return '—';
    return new Date(ms+28800000).toISOString().slice(date ? 5 : 11,19).replace('T',' ');
  }
  root.innerHTML = `
    <div class="monitor-top">
      <div><h2>模型运行状态</h2><span class="sm" id="healthStamp">等待读取</span></div>
      <div class="health-actions">
        <button class="bv" id="healthRefresh">刷新数据</button>
        <button id="healthProbe" class="primary" disabled>一键检测</button>
      </div>
    </div>
    <div id="healthMessage" role="status"></div>
    <div id="healthRows" class="health-list"></div>
    <div class="health-foot">
      <span>近 60 分钟 · 每格 5 分钟</span>
      <span class="legend"><i class="pass"></i>成功<i class="partial"></i>部分成功<i class="fail"></i>失败<i></i>无请求</span>
    </div>
    <p class="sm health-note">模型耗时从请求发出算到收到首个正文，搜索耗时算到结果返回。手动检测单独计费，不计入用户统计。</p>
    <dialog id="probeDialog" aria-labelledby="probeTitle">
      <form method="dialog">
        <h2 id="probeTitle">确认调用 DeepSeek？</h2>
        <p>将分别调用 Flash、Pro 和联网搜索各一次。两次短回复和一次搜索会消耗站点 API 余额，不扣用户额度。</p>
        <div class="health-actions"><button class="bv" value="cancel" autofocus>取消</button><button class="primary" value="run">确认检测</button></div>
      </form>
    </dialog>`;
  const el = id => document.getElementById(id);
  const refresh = el('healthRefresh'), probe = el('healthProbe'), dialog = el('probeDialog');
  const message = el('healthMessage'), rows = el('healthRows');
  let active = false, busy = false, configured = false, next = 0, lastRead = 0;
  function node(tag, cls, text) {
    const n = document.createElement(tag);
    n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function metric(label, value, style) {
    const n = node('div','metric ' + (style || ''));
    n.append(node('span','sm',label),node('strong','',value));
    return n;
  }
  function state(event, service) {
    if (!event) return '暂无请求';
    if (event.code === 'empty' && service === 'search') return '无搜索结果';
    return codes[event.code] || (event.code.startsWith('http_5') ? '上游故障' : '调用异常');
  }
  function render(data) {
    configured = data.configured;
    next = Date.now() + data.retryAfter*1000;
    el('healthStamp').textContent = '用户调用 · 北京时间 ' + time(data.now) + ' 更新';
    const items = data.services.map(s => {
      const row = node('article','health-row');
      const left = node('div','service');
      left.append(node('strong','',names[s.service]));
      const color = !s.last ? '' : s.last.code === 'ok' ? 'pass' : s.last.code === 'http_429' ? 'partial' : 'fail';
      left.append(node('span','state '+color, s.last ? '上次'+state(s.last,s.service)+' · '+time(s.last.at) : '暂无请求'));
      const chart = node('div','chart');
      chart.setAttribute('aria-label',names[s.service]+' 近一小时记录');
      s.history.forEach((b,i) => {
        const part = node('i',!b.calls ? '' : b.passed===b.calls ? 'pass' : b.passed ? 'partial' : 'fail');
        part.title = time(data.now-(59-5*i)*60000).slice(0,5)+' 起 · '+b.passed+'/'+b.calls+' 成功';
        chart.append(part);
      });
      const rate = s.calls ? (100*s.passed/s.calls).toFixed(s.passed===s.calls || !s.passed ? 0 : 1)+'%' : '—';
      const stats = metric('成功率 · '+s.passed+'/'+s.calls,rate,'success');
      stats.append(chart);
      const last = metric('最近成功',time(s.successAt, Math.floor((data.now+28800000)/86400000) !== Math.floor((s.successAt+28800000)/86400000)),'last');
      const check = metric('手动检测',s.probe ? state(s.probe,s.service) : '未检测','check');
      if (s.probe) {
        check.lastChild.className = s.probe.code==='ok' ? 'pass' : 'fail';
        check.append(node('small','sm',time(s.probe.at,true).slice(0,-3)+' · '+fmt(s.probe.ms)));
      }
      row.append(left,stats,metric('平均耗时',fmt(s.ms),'latency'),last,check);
      return row;
    });
    rows.replaceChildren(...items);
  }
  function tick() {
    if (document.hidden || !window.adminReady) return;
    const nowText = '北京时间  ' + time(Date.now());
    if (clock) clock.textContent = nowText;
    const mobileClock = el('consoleClockMobile');
    if (mobileClock) mobileClock.textContent = time(Date.now());
    if (!active) return;
    const left = Math.ceil((next-Date.now())/1000);
    probe.disabled = busy || !configured || left>0;
    if (!busy) probe.textContent = left>0 ? left+'s 后可检测' : '一键检测';
    if (!busy && Date.now()-lastRead>=60000 && !dialog.open) read(false);
  }
  async function read(paid) {
    if (busy) return;
    busy = refresh.disabled = probe.disabled = true;
    message.textContent = paid ? '正在检测三项服务，请稍候…' : '';
    if (paid) {
      probe.textContent = '检测中…';
      window.loadBalance();
    }
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), paid ? 30000 : 10000);
    try {
      const res = await fetch('/api/admin/model-health', {
        credentials:'same-origin', cache:'no-store', signal:controller.signal,
        ...(paid ? {method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'} : {}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !Array.isArray(data.services)) {
        throw new Error(data.error || '监控数据暂不可用');
      }
      render(data);
      message.textContent = !configured ? '未配置 API 密钥' : paid ? '检测完成 · '+data.services.map(s=>names[s.service]+' '+state(s.probe,s.service)).join('，') : '';
    } catch (e) {
      configured = false;
      rows.replaceChildren();
      el('healthStamp').textContent = '数据不可用';
      message.textContent = e.name==='AbortError' ? '请求超时，请刷新数据' :
        e.name==='Error' ? e.message : '读取失败，请刷新数据';
    } finally {
      clearTimeout(timer);
      lastRead = Date.now();
      busy = refresh.disabled = false;
      tick();
    }
  }
  refresh.onclick = () => read(false);
  probe.onclick = () => { dialog.returnValue = ''; dialog.showModal(); };
  dialog.onclose = () => { if (dialog.returnValue==='run' && !probe.disabled) read(true); };
  window.monitorPane = id => {
    active = id==='ov';
    tick();
  };
  document.addEventListener('visibilitychange',tick);
  setInterval(tick,1000);
})();
