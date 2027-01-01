// 登录验证、站点状态、余额和账号管理
function fbToast(m){ var t=$('fbToast'); t.textContent=m; t.style.display='block'; clearTimeout(t._t); t._t=setTimeout(function(){t.style.display='none'},2200); }
window.colaTurnstile = (function(){
  var keyPromise, scriptPromise;
  async function readSiteKey(){
    var controller = new AbortController();
    var timer = setTimeout(function(){ controller.abort(); }, 10000);
    try {
      var r = await fetch('/api/turnstile-key', {cache:'no-store', signal:controller.signal});
      if (!r.ok) throw new Error('无法读取人机验证配置');
      var data = await r.json();
      if (!data || !data.ok) throw new Error('人机验证配置无效');
      return String(data.siteKey || '').trim();
    } catch (err) {
      if (controller.signal.aborted) throw new Error('人机验证配置加载超时，请重试');
      throw err;
    } finally { clearTimeout(timer); }
  }
  function getSiteKey(){
    if (!keyPromise) keyPromise = readSiteKey().catch(function(error){ keyPromise = null; throw error; });
    return keyPromise;
  }
  function load(){
    if (window.turnstile && typeof window.turnstile.render === 'function') return Promise.resolve(window.turnstile);
    if (!scriptPromise) {
      scriptPromise = new Promise(function(resolve,reject){
        var sc = document.createElement('script');
        var timer;
        function fail(){
          clearTimeout(timer); sc.remove(); reject(new Error('人机验证组件未加载，请重试'));
        }
        sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        sc.async = true;
        sc.onload = function(){
          if (!window.turnstile || typeof window.turnstile.render !== 'function') { fail(); return; }
          clearTimeout(timer); resolve(window.turnstile);
        };
        sc.onerror = fail;
        timer = setTimeout(fail, 15000);
        document.head.appendChild(sc);
      }).catch(function(error){ scriptPromise = null; throw error; });
    }
    return scriptPromise;
  }
  return {getSiteKey:getSiteKey,load:load};
})();
var chatTsId = null, chatTsHasKey = false, chatTsReady = false, chatTsInit = null, chatTsResume = null;
function ensureChatTs(){
  if (chatTsReady) return Promise.resolve();
  if (!chatTsInit) chatTsInit = window.colaTurnstile.getSiteKey().then(function(key){
    var el = $('chatTs');
    if (!key) { setChatTsVisible(false); chatTsReady = true; return; }
    chatTsHasKey = true;
    return window.colaTurnstile.load().then(function(ts){
      function resetPending(){ if (chatTsResume && chatTsId !== null) ts.reset(chatTsId); }
      chatTsId = ts.render(el, {
        sitekey:key, theme:'dark',
        callback:function(){
          setChatTsVisible(false);
          var fn = chatTsResume; chatTsResume = null;
          if (fn && !sending) fn();
        },
        'expired-callback':resetPending,
        'error-callback':resetPending
      });
      chatTsReady = true;
    });
  }).finally(function(){ chatTsInit = null; });
  return chatTsInit;
}
// ---------- 账号与站点状态 ----------
var authToken = null, authUser = null;
try { authToken = localStorage.getItem('ds_token'); authUser = localStorage.getItem('ds_user'); } catch(e){}
function getDeviceId(){ try { var d = localStorage.getItem('ds_dev'); if(!d){ d = 'd'+Date.now().toString(36)+Math.random().toString(36).slice(2,9); localStorage.setItem('ds_dev', d); } return d; } catch(e){ return ''; } }
function authHeaders(){ return { 'Content-Type':'application/json', 'Authorization':'Bearer ' + (authToken||''), 'X-Device-Id': getDeviceId() }; }
var siteLoadTimer = null, siteLoadRequest = null;
var siteLoadToggle = $('siteLoadToggle'), siteLoadPanel = $('siteLoadPanel');
// 20 个任务和 1000 ms 是压力刻度的初始参考值，用于展示，不限制并发。
var SITE_PRESSURE_TASK_REFERENCE = 20;
var SITE_PRESSURE_STATS_BUDGET_MS = 1000;
function assessSitePressure(activeTasks, statsMs){
  if (!Number.isInteger(activeTasks) || activeTasks < 0 || !Number.isFinite(statsMs) || statsMs < 0) return null;
  // 任一信号达到阈值就升档，避免空闲的一项掩盖另一项的压力。
  var taskScore = 100 * activeTasks / SITE_PRESSURE_TASK_REFERENCE;
  var statsScore = 100 * statsMs / SITE_PRESSURE_STATS_BUDGET_MS;
  var score = Math.min(100, Math.floor(Math.max(taskScore, statsScore)));
  if (score >= 80) return { score:score, level:'high', label:'高' };
  if (score >= 50) return { score:score, level:'medium', label:'中' };
  return { score:score, level:'low', label:'低' };
}

function setSiteLoadOpen(open){
  if (open === siteLoadPanel.open) return;
  if (open && !authToken) return;
  siteLoadToggle.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('site-load-open', open);
  if (open) {
    $('webCostHint').hidden = true;
    if ($('thinkBox').classList.contains('open')) setEffortCard(false);
    siteLoadPanel.hidden = false;
    siteLoadPanel.showModal();
    siteLoadPanel.scrollTop = 0;
    loadPressureTrend();
  } else {
    if (pressureExit) { pressureExit.cancel(); pressureExit = null; }
    siteLoadPanel.classList.remove('is-closing');
    if (pressureView) pressureView.close();
    siteLoadPanel.close();
    siteLoadPanel.hidden = true;
  }
}
var pressureView, pressureExit;
// 只有用户主动收起面板时才播放退出动效。退出账号立即关闭并取消请求。
function dismissPressure(){
  if (!siteLoadPanel.open || pressureExit) return;
  if (!siteLoadPanel.animate || document.hidden || navigator.connection?.saveData ||
      matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches) {
    setSiteLoadOpen(false);
    return;
  }
  var pull = siteLoadPanel.classList.contains('is-pulling');
  siteLoadPanel.classList.add('is-closing');
  pressureExit = siteLoadPanel.animate(
    [{}, {opacity:0,transform:pull ? 'translateY(90px)' : 'translateY(16px) scale(.975)'}],
    {duration:155,easing:'cubic-bezier(.35,0,.68,.45)',fill:'forwards'}
  );
  pressureExit.onfinish = function(){ setSiteLoadOpen(false); };
}
function loadPressureTrend(){
  if (!siteLoadPanel.open) return;
  if (pressureView) { pressureView.refresh(); return; }
  import('/pressure-panel.js?v=1').then(function(view){
    pressureView = view;
    if (siteLoadPanel.open) view.refresh();
  }).catch(function(){
    $('pressureEmpty').firstElementChild.textContent = '趋势图暂不可用，请刷新页面';
  });
}
siteLoadToggle.addEventListener('click', function(){ setSiteLoadOpen(true); });
$('pressureClose').onclick = dismissPressure;
siteLoadPanel.oncancel = function(event){ event.preventDefault(); dismissPressure(); };
siteLoadPanel.onclick = function(event){ if (event.target === siteLoadPanel) dismissPressure(); };
function renderRegistrationCapacity(data){
  var limitText = $('registrationLimit');
  if (data && Number.isInteger(data.registerLimit) && data.registerLimit > 0) limitText.textContent = data.registerLimit;
  var limit = Number(limitText.textContent);
  var count = data && Number.isInteger(data.registered) && data.registered >= 0 ? data.registered : null;
  var full = count !== null && count >= limit;
  var box = $('registrationCapacity');
  box.dataset.state = full ? 'full' : count >= limit * 0.9 ? 'near' : 'normal';
  $('registrationCount').textContent = count === null ? '—' : count;
  $('registrationFull').hidden = !full;
}
var lastSiteLoadTime = '';
function siteLoadStatusText(data, status){
  if (data) {
    if (!Number.isFinite(data.updatedAt)) return '更新时间未知';
    var beijing = new Date(data.updatedAt + 8 * 3600000);
    if (!Number.isFinite(beijing.getTime())) return '更新时间未知';
    lastSiteLoadTime = beijing.toISOString().slice(0, 16).replace('T', ' ');
    return '更新于 ' + lastSiteLoadTime;
  }
  if (lastSiteLoadTime) return status === '更新中…' ? '更新于 ' + lastSiteLoadTime : status + ' · ' + lastSiteLoadTime;
  return status;
}
function renderSiteLoad(data, status){
  renderRegistrationCapacity(data);
  var reading = data && assessSitePressure(data.activeTasks, data.statsMs);
  siteLoadPanel.dataset.level = $('siteLoad').dataset.level = reading ? reading.level : 'unavailable';
  $('siteLoadToggleLevel').hidden = !reading;
  $('siteLoadToggleLevel').textContent = reading ? reading.label : '';
  siteLoadToggle.setAttribute('aria-label', reading ? '实时压力，' + reading.label + '压力' : '实时压力');
  $('sitePressureScore').textContent = reading ? reading.score : '—';
  $('sitePressureLevel').textContent = reading ? {low:'压力较低',medium:'中等压力',high:'压力较高'}[reading.level]
    : status === '更新中…' ? '等待采样' : '暂无评分';
  $('sitePressureScale').style.setProperty('--angle', ((reading ? reading.score : 0) * 2.2 - 110) + 'deg');
  $('loadActiveTasks').textContent = reading ? data.activeTasks.toLocaleString() : '—';
  $('loadOnline').textContent = data ? data.online.toLocaleString() : '—';
  if (data && siteLoadPanel.open) loadPressureTrend();
  var text = siteLoadStatusText(data, status);
  var statusNode = $('siteLoadStatus');
  statusNode.title = text;
  statusNode.setAttribute('aria-label', text);
  statusNode.textContent = data && lastSiteLoadTime && text === '更新于 ' + lastSiteLoadTime
    ? lastSiteLoadTime.slice(-5) + ' 更新' : status || text;
}
async function pollSiteLoad(){
  var request = new AbortController();
  siteLoadRequest = request;
  var timeout = setTimeout(function(){ request.abort(); }, 8000);
  var retry = true;
  try {
    var response = await fetch('/api/chat-load', { method:'POST', headers:authHeaders(), signal:request.signal });
    retry = response.status !== 401;
    if (!response.ok) throw new Error('统计请求失败');
    var data = await response.json();
    if (!data.ok || ![data.registered, data.online, data.working].every(Number.isFinite)) throw new Error('统计数据无效');
    if (siteLoadRequest === request) renderSiteLoad(data);
  } catch(e) {
    if (siteLoadRequest === request) renderSiteLoad(null, retry ? '暂不可用' : '请重新登录');
  } finally {
    clearTimeout(timeout);
    if (siteLoadRequest === request) {
      siteLoadRequest = null;
      if (retry) siteLoadTimer = setTimeout(pollSiteLoad, 60 * 1000);
    }
  }
}
function syncSiteLoad(){
  clearTimeout(siteLoadTimer);
  if (siteLoadRequest) siteLoadRequest.abort();
  siteLoadRequest = null;
  $('siteLoad').hidden = !authToken;
  if (!authToken) setSiteLoadOpen(false);
  renderSiteLoad(null, '更新中…');
  if (authToken && !document.hidden) pollSiteLoad();
}
document.addEventListener('visibilitychange', syncSiteLoad);
function showLogin(){
  if (authToken) { doLogout(); loginErr('登录状态已失效，请重新登录。'); return; }
  updateChatPause(null);
  closeUserModal();
  var w = $('loginWrap');
  w.classList.remove('hide');
  if (!w.open) w.showModal();
  if (!$('entryAuth').hidden) ensureLoginTs().catch(function(){});
}
function hideLogin(){
  var w = $('loginWrap');
  w.classList.add('hide');
  w.close();
  // 只在进入对话后加载增强交互。加载失败时仍能发送、搜索和选择图片。
  import('/chat-tools.js?v=2').catch(function(){});
  clearLoginError();
  if (noticePending) { noticePending = false; openNotice(); }
  offerFlashOnEntry();
}
function clearLoginError(){
  $('loginErr').style.display = 'none';
  for (const field of [$('loginUser'), $('loginPass')]) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  }
}
function loginErr(m, field){
  clearLoginError();
  var e = $('loginErr');
  e.textContent = m;
  e.style.color = '';
  e.style.display = 'block';
  if (field) {
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'loginErr');
    field.focus();
  }
}
var noticePending = false;
// One request owns both buttons, including validation and the response body.
var pendingAuth = null;
function setAuthBusy(action){
  var busy = !!action;
  $('loginBox').ariaBusy = String(busy);
  $('loginBtn').ariaBusy = String(action === 'login');
  $('regBtn').ariaBusy = String(action === 'register');
  $('loginUser').readOnly = $('loginPass').readOnly = busy;
  $('loginBtn').disabled = $('regBtn').disabled = busy;
  $('loginBtn').textContent = action === 'login' ? '登录中…' : '登录';
  $('regBtn').textContent = action === 'register' ? '注册中…' : '注册';
}
function finishAuth(request){
  if (pendingAuth !== request) return;
  pendingAuth = null;
  clearTimeout(request.timer);
  setAuthBusy(null);
  // A submitted Turnstile token cannot be used again, even after a lost response.
  if (request.widget !== null && request.widget === loginTsId) {
    try { window.turnstile.reset(request.widget); } catch {}
  }
}
function cancelAuth(){
  var request = pendingAuth;
  if (!request) return;
  finishAuth(request);
  request.controller.abort();
}
async function doAuth(action){
  if (pendingAuth) return;
  var u = $('loginUser').value.trim(), p = $('loginPass').value.trim();
  if (!/^[a-zA-Z]{1,8}$/.test(u)) { loginErr('用户名为1-8个字母', $('loginUser')); return; }
  if (!/^[0-9]{1,10}$/.test(p)) { loginErr('密码为1-10位数字', $('loginPass')); return; }
  clearLoginError();
  var epoch = loginEpoch;
  var request = pendingAuth = {controller:new AbortController(), widget:null};
  function current(){ return request === pendingAuth && epoch === loginEpoch; }
  setAuthBusy(action);
  try {
    var needsChallenge = await ensureLoginTs();
    if (!current()) return;
    var token = '';
    if (needsChallenge) {
      try { token = window.turnstile.getResponse(loginTsId); } catch {}
      if (!token) { loginErr('请先完成人机验证'); return; }
      request.widget = loginTsId;
    }
    request.timer = setTimeout(function(){
      if (!current()) return;
      cancelAuth();
      loginErr(action === 'register' ? '注册响应超时，账号可能已创建，请先尝试登录。' : '登录超时，请检查网络后重试。');
    }, 20000);
    var r = await fetch('/api/auth', {
      method:'POST', signal:request.controller.signal,
      headers:{'Content-Type':'application/json','X-Device-Id':getDeviceId()},
      body:JSON.stringify({action:action,username:u,password:p,turnstile:token})
    });
    var txt = await r.text();
    if (!current()) return;
    var j;
    try { j = JSON.parse(txt); } catch { loginErr('服务器返回异常，请稍后重试'); return; }
    if (!j.ok) { loginErr(j.error || '请求失败'); return; }
    if (authToken) doLogout();
    resetBalance();
    authToken=j.token; authUser=j.username;
    try{ localStorage.setItem('ds_token',authToken); localStorage.setItem('ds_user',authUser); }catch(e2){}
    hideLogin();
    ensureChatTs().catch(function(){});
    syncAccountBadge();
    syncSiteLoad();
    loadHistory();
  } catch (err) {
    if (current()) loginErr('网络错误，' + (err.message || '请稍后重试'));
  } finally {
    finishAuth(request);
  }
}
var balanceRequest = null, balanceTimer = null, balancePauseTimer = null, balanceNeedsCheck = false;
var balanceStamp = null, balanceSeq = 0, balanceEpoch = 0, balanceBoundary = null, loginEpoch = 0;
function startBalanceSample(){
  return { start:performance.now(), wall:Date.now(), seq:++balanceSeq, epoch:balanceEpoch };
}
function releaseChatPause(){
  clearTimeout(balancePauseTimer);
  balancePauseTimer = null;
  $('balanceNotice').textContent = '';
  $('sendBtn').disabled = false;
}
function resetBalance(){
  clearCardHold();
  setCardBalance(null);
  ++loginEpoch;
  ++balanceEpoch;
  balanceStamp = null;
  balanceNeedsCheck = false;
  clearTimeout(balanceBoundary);
  balanceBoundary = null;
  stopBalance();
  releaseChatPause();
}
function recheckBoundary(stamp){
  if (stamp !== balanceStamp || stamp.checked) return;
  releaseChatPause();
  clearTimeout(balanceTimer);
  if ($('userModal').open) {
    clearBalanceMeter();
    $('balanceStatus').textContent = '正在核对最新余额…';
  }
  if (document.hidden) balanceNeedsCheck = true;
  if (!document.hidden) {
    stamp.checked = true;
    // Reuse a newer GET already in flight, including one from a reopened panel.
    if (balanceRequest && balanceRequest.seq > stamp.seq) balanceRequest.verifying = true;
    else refreshUserBalance(false, true);
  }
}
// The server sampled its clock somewhere between request start and JSON decode.
// Use both ends of that interval. At the earliest possible rollover, drop the
// local block and verify once. Only the Worker can admit a request.
function updateChatPause(data, sample, verification, retry){
  if (!data) { resetBalance(); return ''; }
  if (!Number.isSafeInteger(data.serverTime) || !Number.isSafeInteger(data.resetsAt)
      || data.resetsAt <= data.serverTime || !Number.isSafeInteger(data.balanceMicros)) return '';
  if (document.hidden) { balanceNeedsCheck = true; return ''; }
  // The offer expires midweek. Revalidate then without moving the Monday reset.
  var boundary = data.christmasEndsAt > data.serverTime
    ? Math.min(data.resetsAt, data.christmasEndsAt) : data.resetsAt;
  var now = performance.now(), previous = balanceStamp;
  if (previous && (boundary < previous.reset || (boundary === previous.reset &&
      (data.serverTime < previous.time || (data.serverTime === previous.time && sample.seq < previous.seq))))) return '';
  var span = boundary - data.serverTime;
  var earliest = sample.start + span, latest = now + span;
  if (previous && previous.reset === boundary && previous.epoch === balanceEpoch) {
    // After the upper bound even the latest possible reset is past.
    if (now >= previous.latest) {
      recheckBoundary(previous);
      return '';
    }
    // Intersect consistent samples. A server clock jump invalidates the
    // offset estimate, but never the ordering by week and server timestamp.
    if (previous.latest >= earliest && previous.earliest <= latest) {
      latest = Math.min(latest, previous.latest);
      earliest = Math.max(earliest, previous.earliest);
    }
  }
  var uncertain = sample.epoch !== balanceEpoch ||
    Math.abs(Date.now() - sample.wall - (now - sample.start)) > 1000;
  if (uncertain || earliest <= now || latest <= now) {
    // A second ambiguous sample must not start a polling loop.
    if (verification || (previous && previous.reset === boundary && previous.checked)) {
      releaseChatPause();
      if ($('userModal').open) $('balanceStatus').textContent = '暂时无法确认重置时间，请稍后重新打开。';
      return '';
    }
    balanceStamp = {reset:boundary,time:data.serverTime,seq:sample.seq,epoch:sample.epoch,earliest,latest};
    recheckBoundary(balanceStamp);
    return '';
  }
  var stamp = balanceStamp = {reset:boundary,time:data.serverTime,seq:sample.seq,
    epoch:balanceEpoch,earliest,latest,wall:Date.now(),received:now};
  clearTimeout(balanceBoundary);
  clearTimeout(balanceTimer);
  releaseChatPause();
  var delay = Math.ceil(earliest - now);
  var notice = '';
  if (data.balanceMicros === 0) {
    notice = data.estimated ? '余额已预扣，结算后请重试。' : data.resetCards > 0
      ? '本周余额已用完，可在用户中心使用重置卡。' : '本周余额已用完，下周一 00:00（北京时间）恢复发送。';
    balancePauseTimer = setTimeout(releaseChatPause, data.estimated ? Math.min(2000,delay) : delay);
    $('balanceNotice').textContent = notice;
    $('sendBtn').disabled = !sending;
  }
  if ($('userModal').open || (balancePauseTimer && !data.estimated)) {
    balanceBoundary = setTimeout(function(){
      if (balanceStamp === stamp && ($('userModal').open || (notice && !data.estimated)))
        recheckBoundary(stamp);
    }, delay);
  }
  if ($('userModal').open && !deletion && Number.isSafeInteger(data.spentMicros)) {
    displayBalance(data, notice);
    if (data.estimated && retry !== false && delay > 2000)
      balanceTimer = setTimeout(function(){ refreshUserBalance(false); },2000);
  }
  return notice;
}
function stopBalance(keepHold){
  if (!keepHold) { cancelCardHold(); silenceCard(); }
  clearTimeout(balanceTimer);
  if (balanceRequest) balanceRequest.abort();
  balanceRequest = null;
  window.colaQuota?.busy(false);
}
function drawBalanceMeter(remaining, limit){
  var ratio = remaining / limit;
  var percent = Math.round(ratio * 1000) / 10 + '%';
  // Never round a positive balance down to empty or a partial one up to full.
  if (ratio > 0 && ratio < 0.001) percent = '<0.1%';
  if (ratio < 1 && ratio > 0.999) percent = '>99.9%';
  $('balancePanel').dataset.level = remaining === 0 ? 'empty' : ratio <= 0.2 ? 'low' : 'normal';
  if (remaining > 0 && remaining < limit) $('balancePanel').dataset.partial = '';
  else delete $('balancePanel').dataset.partial;
  $('balanceMeter').max = limit;
  $('balanceMeter').value = remaining;
  $('balanceFill').style.setProperty('--remaining', (ratio * 100) + '%');
  $('balancePercent').textContent = percent;
}
function setChristmasCredit(active){
  $('christmasCredit').hidden = !active;
  if (active) $('balancePanel').dataset.christmas = '';
  else delete $('balancePanel').dataset.christmas;
}
function clearBalanceMeter(){
  window.colaQuota?.clear();
  setCardBalance(null);
  setChristmasCredit(false);
  $('balanceDetails').hidden = true;
  $('balanceAmount').textContent = '—';
  $('balanceSpent').textContent = '';
  $('balanceMeter').removeAttribute('value');
  $('balanceFill').style.removeProperty('--remaining');
  $('balancePercent').textContent = '';
  delete $('balancePanel').dataset.level;
  delete $('balancePanel').dataset.partial;
  $('balanceLimit').textContent = '';
  $('balanceNext').textContent = $('balanceNext').dateTime = '';
}
function displayBalance(data, status){
    setCardBalance(data);
    setChristmasCredit(data.christmasEndsAt > data.serverTime);
    var next = new Date(data.resetsAt);
    $('balanceNext').dateTime = next.toISOString();
    $('balanceNext').textContent = next.toLocaleDateString('zh-CN', {timeZone:'Asia/Shanghai',month:'long',day:'numeric'}) + ' 00:00';
    $('balanceSpent').textContent = formatReceiptCost({ costMicros:data.spentMicros });
    $('balanceLimit').textContent = formatReceiptCost({ costMicros:data.limitMicros });
    drawBalanceMeter(data.balanceMicros, data.limitMicros);
    $('balanceAmount').textContent = formatReceiptCost({ costMicros:data.balanceMicros });
    $('balanceDetails').hidden = false;
    window.colaQuota?.render(data);

    if (status && !data.estimated) status = data.resetCards > 0
      ? '本周余额已用完，可用重置卡恢复。' : '本周余额已用完，周一恢复发送。';
    $('balanceStatus').textContent = status || (data.estimated ? '含预估费用，结算后以实际用量为准。' : '');
}
async function refreshUserBalance(recheck, verification){
  if (!authToken || (!verification && !$('userModal').open) || deletion || document.hidden) return;
  stopBalance(true);
  var sample = startBalanceSample();
  var token = authToken, req = balanceRequest = new AbortController();
  req.seq = sample.seq;
  window.colaQuota?.busy(true);
  var timeout = setTimeout(function(){ req.abort(); }, 15000);
  if ($('userModal').open && $('balanceDetails').hidden) $('balanceStatus').textContent = '正在读取余额…';
  try {
    var r = await fetch('/api/user/balance', { headers:authHeaders(), signal:req.signal, cache:'no-store' });
    var data = await r.json();
    if (req !== balanceRequest || token !== authToken || req.signal.aborted) return;
    if (r.status === 401) { showLogin(); return; }
    if (!r.ok || !data.ok || !Number.isSafeInteger(data.balanceMicros) || !Number.isSafeInteger(data.spentMicros)
        || !Number.isSafeInteger(data.limitMicros) || data.limitMicros <= 0 || data.spentMicros < 0
        || data.balanceMicros !== Math.max(0, data.limitMicros - data.spentMicros)
        || !Number.isSafeInteger(data.serverTime) || !Number.isSafeInteger(data.resetsAt) || data.resetsAt <= data.serverTime) throw Error();
    updateChatPause(data, sample, verification || req.verifying, recheck);
  } catch (err) {
    if (req === balanceRequest && token === authToken && $('userModal').open && (!balanceStamp || sample.seq >= balanceStamp.seq)) {
      clearBalanceMeter();
      $('balanceStatus').textContent = '余额暂时无法读取，请点右上角刷新。';
    }
  } finally {
    clearTimeout(timeout);
    if (req === balanceRequest) {
      balanceRequest = null;
      window.colaQuota?.busy(false);
    }
  }
}
var cardBalance = null, cardHold = null;
var CARD_HOLD_MS = 5000;
// Reuse the same media element for the hold and the later server-confirmed
// chime. On iOS this keeps both on the media route unlocked by the gesture.
var cardAudio = (function(){
  var ctx, media, active, clips = {}, previousSession, restoreTimer;
  function unlock(){
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!ctx || ctx.state === 'closed') ctx = new Ctx();
      if (ctx.state !== 'running') return ctx.resume().catch(function(){});
    } catch {}
  }
  function clip(name){
    if (clips[name]) return clips[name];
    var file = clips[name] = {src:'/sounds/reset-' + name + '-v2.mp3'};
    // Local blob URLs also work in Safari when a host ignores byte ranges.
    file.ready = Promise.resolve().then(function(){ return fetch(file.src); }).then(function(r){
      if (!r.ok) throw Error();
      return r.arrayBuffer();
    }).then(function(bytes){
      try { file.url = URL.createObjectURL(new Blob([bytes],{type:'audio/mpeg'})); } catch {}
      return bytes;
    }).catch(function(){ delete clips[name]; return null; });
    return file;
  }
  function decode(file){
    if (!file.decoded) file.decoded = file.ready.then(function(bytes){
      if (!bytes) return null;
      return ctx.decodeAudioData(bytes.slice(0));
    }).catch(function(){ delete file.decoded; return null; });
    return file.decoded;
  }
  function prepare(){
    for (var name of ['charge','ding']) {
      var file = clip(name);
      if (ctx) decode(file);
    }
  }
  function stop(){
    if (!active) return;
    var p = active;
    active = null;
    p.cancel?.();
    if (previousSession != null) restoreTimer = setTimeout(function(){
      try {
        if (navigator.audioSession.type === 'playback') navigator.audioSession.type = previousSession;
      } catch {}
      previousSession = null;
    },350);
  }
  function play(name,start){
    stop();
    if (document.hidden || !$('userModal').open || deletion) return;
    var p = active = {};
    $('cardAudioStatus').textContent = '';
    clearTimeout(restoreTimer);
    try {
      var session = navigator.audioSession;
      if (session && session.type === 'auto') {
        previousSession = session.type;
        session.type = 'playback';
      }
    } catch {}
    var ready = unlock(), file = clip(name);
    var appleTouch = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    function ended(){
      if (active !== p) return;
      stop();
    }
    // An unavailable decoder, a suspended context or a rejected play() must
    // not leave a silent hold. Only one route may play for each attempt.
    async function attempt(native,last){
      var cancelled = false, cleanup;
      var timeout = setTimeout(failed,last ? 1800 : 550);
      function cancel(){
        cancelled = true;
        clearTimeout(timeout);
        try { cleanup?.(); } catch {}
      }
      p.cancel = cancel;
      function failed(){
        if (cancelled || active !== p) return;
        if (!last) {
          cancel();
          return attempt(!native,true);
        }
        stop();
        $('cardAudioStatus').textContent = '音效未能播放，请检查网络和浏览器的声音权限。';
      }
      try {
        if (native) {
          if (!media) {
            media = new Audio();
            media.preload = 'auto';
            media.setAttribute('playsinline','');
          }
          var src = file.url || file.src;
          if (media.error || media.getAttribute('src') !== src) media.src = src;
          else if (media.currentTime) media.currentTime = 0;
          // A delayed fallback should reach the top of the glide with the gauge.
          if (name === 'charge') {
            var catchUp = function(){
              var offset = (performance.now()-start)/1000;
              if (!cancelled && offset > .12 && offset < media.duration) {
                try { media.currentTime = offset; } catch {}
              }
            };
            if (media.readyState) catchUp();
            else media.onloadedmetadata = catchUp;
          }
          media.onended = ended;
          media.onerror = failed;
          media.onplaying = function(){ clearTimeout(timeout); };
          cleanup = function(){
            media.onended = media.onerror = media.onplaying = media.onloadedmetadata = null;
            media.pause();
          };
          // Start the charging sound in the pointer or keyboard event.
          await media.play();
        } else {
          if (!ctx) return failed();
          var [buffer] = await Promise.all([decode(file),ready]);
          if (cancelled || active !== p) return;
          if (!buffer || ctx.state !== 'running') return failed();
          var elapsed = name === 'charge' ? (performance.now()-start)/1000 : 0;
          if (elapsed >= buffer.duration) return stop();
          var source = ctx.createBufferSource(), gain = ctx.createGain();
          source.buffer = buffer;
          source.connect(gain);
          gain.connect(ctx.destination);
          source.onended = function(){
            source.disconnect();
            gain.disconnect();
            cleanup = null;
            ended();
          };
          cleanup = function(){
            source.onended = function(){ source.disconnect(); gain.disconnect(); };
            var t = ctx.currentTime;
            gain.gain.setValueAtTime(1,t);
            gain.gain.linearRampToValueAtTime(0,t+.018);
            source.stop(t+.02);
          };
          source.start(0,elapsed);
          clearTimeout(timeout);
        }
      } catch { failed(); }
    }
    attempt(appleTouch || !ctx,!ctx);
  }
  function suspend(){
    stop();
    if (ctx) setTimeout(function(){
      if (!$('userModal').open && ctx.state === 'running') ctx.suspend().catch(function(){});
    },50);
  }
  return {unlock,prepare,play,stop,suspend};
})();
function silenceCard(){
  if (cardHold) cardHold.silent = true;
  cardAudio.stop();
}
function confirmCard(result,h){
  if (h.silent || document.hidden || !$('userModal').open || deletion || cardBalance !== result) return;
  cardAudio.play('ding',performance.now());
  // A newer charge may already have arrived. Never claim a stale 100%.
  if (result.balanceMicros === result.limitMicros) {
    $('balancePanel').dataset.refilled = '';
    drawResetCard();
    $('balanceStatus').textContent = '额度已恢复100%！';
  } else if (!$('balanceStatus').textContent) {
    $('balanceStatus').textContent = '已使用 1 张重置卡。';
  }
}
function cardMessage(text, error){
  var el = $('resetCardStatus');
  el.textContent = text;
  if (error) el.dataset.error = '';
  else delete el.dataset.error;
}
function drawResetCard(){
  var data = cardBalance, panel = $('resetCardPanel');
  panel.hidden = !data;
  if (!data) return;
  var btn = $('useResetCard'), full = data.balanceMicros === data.limitMicros;
  // Keep the receipt visible even when the user just spent their last card.
  var restored = $('balancePanel').dataset.refilled !== undefined;
  $('resetCardTitle').textContent = restored ? '已使用 1 张重置卡' : data.resetCards ? '额度重置卡' : '暂无重置卡';
  $('resetCardCount').textContent = '剩余 ' + data.resetCards + ' 张';
  btn.disabled = !data.resetCards || full || !!cardHold?.submitting;
  if (cardHold) return;
  panel.dataset.state = restored ? 'restored' : !data.resetCards ? 'empty' : full ? 'full' : 'ready';
  btn.removeAttribute('aria-busy');
  btn.style.removeProperty('--hold');
  $('resetCardTip').textContent = '每周重置时间不变';
  $('resetCardLabel').textContent = full ? '额度已满，无需使用' : '长按 5 秒使用重置卡';
}
function setCardBalance(data){
  delete $('balancePanel').dataset.refilled;
  if (data?.resetCards > 0 && data.balanceMicros < data.limitMicros) cardAudio.prepare();
  else $('cardAudioStatus').textContent = '';
  cardBalance = Number.isSafeInteger(data?.resetCards) && data.resetCards >= 0 ? data : null;
  if (!cardBalance?.resetCards) cardMessage('');
  if (cardHold && (!cardBalance?.resetCards || data.balanceMicros === data.limitMicros ||
      data.limitMicros !== cardHold.limitMicros || data.resetsAt !== cardHold.resetsAt)) cancelCardHold();
  drawResetCard();
}
function clearCardHold(){
  if (!cardHold) return;
  var hold = cardHold;
  cardAudio.stop();
  cardHold = null;
  cancelAnimationFrame(hold.frame);
  hold.controller.abort();
  drawResetCard();
}
function cancelCardHold(){
  if (!cardHold?.submitting) clearCardHold();
}
function currentCardHold(h){
  return h === cardHold && h.login === loginEpoch && h.token === authToken;
}
async function cardRequest(h, action){
  var timeout = setTimeout(function(){ h.controller.abort(); },15000);
  try {
    var response = await fetch('/api/user/reset-card', {
      method:'POST', headers:authHeaders(), cache:'no-store', signal:h.controller.signal,
      body:JSON.stringify({action, holdId:h.holdId, resetsAt:h.resetsAt, limitMicros:h.limitMicros})
    });
    var data = await response.json();
    if (response.status === 401 && currentCardHold(h)) showLogin();
    if (response.status === 425 && action === 'use' && data.retryAfterMs > 0 && data.retryAfterMs <= CARD_HOLD_MS)
      return {retryAfterMs:data.retryAfterMs};
    if (!response.ok || !data.ok) throw Object.assign(Error('Reset failed'),{reason:data.error});
    return data;
  } finally {
    clearTimeout(timeout);
  }
}
function cardFailed(h, err){
  if (!currentCardHold(h)) return;
  clearCardHold();
  if ($('userModal').open && !deletion)
    cardMessage(err?.reason || '暂时无法确认结果，正在核对剩余张数。',true);
  if (document.hidden) balanceNeedsCheck = true;
  else refreshUserBalance(true,true);
}
async function finishCardHold(h){
  if (!currentCardHold(h) || h.submitting) return;
  if (document.hidden || !$('userModal').open || deletion) return cancelCardHold();
  h.submitting = true;
  cardAudio.stop();
  cancelAnimationFrame(h.frame);
  var btn = $('useResetCard');
  btn.style.setProperty('--hold',1);
  $('resetArc').style.strokeDashoffset = 0;
  $('resetCardPanel').dataset.state = 'pending';
  btn.setAttribute('aria-busy','true');
  btn.disabled = true;
  $('resetCardTip').textContent = '已完成长按，可以松开了';
  $('resetCardLabel').textContent = '正在恢复额度…';
  try {
    await h.ready;
    if (!currentCardHold(h)) return;
    // The start request can take longer to reach the server than the finish.
    // Wait out the verified remainder without asking for a second press.
    for (var attempt=0; attempt<3; attempt++){
      var sample = startBalanceSample();
      var result = await cardRequest(h,'use');
      if (!currentCardHold(h)) return;
      if (result.retryAfterMs){
        await new Promise(resolve => setTimeout(resolve,result.retryAfterMs+40));
        if (!currentCardHold(h)) return;
        continue;
      }
      if (!Number.isSafeInteger(result.resetCards) || !Number.isSafeInteger(result.balanceMicros)) throw Error();
      clearCardHold();
      stopBalance();
      updateChatPause(result,sample);
      confirmCard(result,h);
      try { localStorage.setItem('ds_balance_changed',String(Date.now())); } catch {}
      return;
    }
    throw Error();
  } catch (err) { cardFailed(h,err); }
}
function beginCardHold(e){
  var btn = $('useResetCard');
  if (cardHold || btn.disabled || !cardBalance || !authToken || deletion || document.hidden || !$('userModal').open) return;
  e.preventDefault();
  var h = cardHold = {token:authToken, login:loginEpoch, pointer:e.pointerId, key:e.key,
    start:performance.now(), controller:new AbortController(),
    resetsAt:cardBalance.resetsAt, limitMicros:cardBalance.limitMicros};
  cardMessage('');
  if (h.pointer != null) {
    try { btn.setPointerCapture(h.pointer); } catch { cancelCardHold(); return; }
  }
  cardAudio.play('charge',h.start);
  h.ready = cardRequest(h,'begin').then(function(data){
    if (!data.holdId) throw Error();
    h.holdId = data.holdId;
  }).catch(function(err){ cardFailed(h,err); });
  $('resetCardPanel').dataset.state = 'holding';
  $('resetCardTip').textContent = '松开即可取消，不会扣卡';
  $('resetCardLabel').textContent = '继续按住';
  // The dial sits above the finger. Both indicators follow the actual hold clock.
  var arc = $('resetArc'), digit = $('resetSeconds');
  function progress(){
    if (!currentCardHold(h) || h.submitting) return;
    var elapsed = performance.now() - h.start;
    if (elapsed >= CARD_HOLD_MS) return finishCardHold(h);
    var fraction = elapsed / CARD_HOLD_MS;
    btn.style.setProperty('--hold',fraction);
    arc.style.strokeDashoffset = 100 * (1 - fraction);
    var seconds = Math.ceil((CARD_HOLD_MS-elapsed)/1000);
    if (h.seconds !== seconds) {
      digit.dataset.previous = h.seconds || '';
      digit.textContent = seconds;
      if (h.seconds && digit.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        digit.animate([{transform:'translateY(100%)'},{transform:'none'}],
          {duration:260,easing:'cubic-bezier(.2,.85,.28,1.18)'});
      }
      h.seconds = seconds;
    }
    h.frame = requestAnimationFrame(progress);
  }
  progress();
}
function bindResetCard(){
  var btn = $('useResetCard');
  // The account button's click is a user activation on iOS, before the hold.
  $('userBadge').addEventListener('click',cardAudio.unlock);
  $('userModal').addEventListener('close',function(){
    if (!$('userModal').open) cardAudio.suspend();
  });
  function release(){
    var h = cardHold;
    if (!h || h.submitting) return;
    if (performance.now() - h.start >= CARD_HOLD_MS) finishCardHold(h);
    else cancelCardHold();
  }
  function outside(e){
    var r = btn.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  }
  btn.addEventListener('pointerdown',function(e){
    if (e.isPrimary && e.button === 0) beginCardHold(e);
  });
  btn.addEventListener('pointermove',function(e){
    if (cardHold?.pointer === e.pointerId && (outside(e) || !(e.buttons & 1))) cancelCardHold();
  });
  btn.addEventListener('pointerup',function(e){
    if (cardHold?.pointer === e.pointerId) outside(e) ? cancelCardHold() : release();
  });
  for (var type of ['pointercancel','lostpointercapture','pointerleave'])
    btn.addEventListener(type,function(e){ if (cardHold?.pointer === e.pointerId) cancelCardHold(); });
  btn.addEventListener('contextmenu',function(e){ e.preventDefault(); });
  btn.addEventListener('keydown',function(e){
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) beginCardHold(e);
  });
  btn.addEventListener('keyup',function(e){ if (cardHold?.key === e.key) release(); });
  btn.addEventListener('blur',cancelCardHold);
  function interrupt(){ cancelCardHold(); silenceCard(); }
  window.addEventListener('blur',interrupt);
  window.addEventListener('pagehide',interrupt);
  window.addEventListener('storage',function(e){
    if (e.key !== 'ds_balance_changed' || !authToken) return;
    cancelCardHold();
    if (document.hidden) balanceNeedsCheck = true;
    else if ($('userModal').open || balancePauseTimer) refreshUserBalance(true,true);
  });
}
// Keep the confirmation tied to the account that was displayed when the user opened it.
var deletion = null;
function resetDeletion(){
  if (deletion?.controller) deletion.controller.abort();
  deletion = null;
  $('deleteInput').value = '';
  $('deleteInput').disabled = false;
  $('deleteName').textContent = '';
  $('deleteMessage').textContent = '';
  $('confirmDeletion').disabled = true;
  $('cancelDeletion').disabled = false;
  $('deleteConfirmation').hidden = true;
  $('accountSummary').hidden = false;
  $('userTitle').textContent = '用户中心';
}
$('deleteAccount').onclick = function(){
  if (deletion || !authToken || !authUser) return;
  stopBalance();
  deletion = {token:authToken, username:authUser, epoch:loginEpoch, busy:false, typed:''};
  $('userTitle').textContent = '确认注销账户';
  $('deleteName').textContent = deletion.username;
  $('accountSummary').hidden = true;
  $('deleteConfirmation').hidden = false;
  $('deleteInput').focus();
};
function dismissUserModal(){
  if (!deletion) { closeUserModal(); return; }
  if (deletion.busy) return;
  resetDeletion();
  $('deleteAccount').focus();
  refreshUserBalance();
}
$('cancelDeletion').onclick = dismissUserModal;

function blockTransfer(event){
  event.preventDefault();
  $('deleteMessage').textContent = '请逐字输入，不支持复制、粘贴或拖放。';
}
['copy','cut','paste','dragstart','drop'].forEach(function(type){
  $('deleteConfirmation').addEventListener(type, blockTransfer);
});
function manualEdit(event){
  if ((event.inputType || '').startsWith('delete')) return true;
  if (event.inputType === 'insertCompositionText') return true; // mobile keyboards
  return event.inputType === 'insertText' && event.data && event.data.length === 1;
}
$('deleteInput').addEventListener('beforeinput', function(event){
  if (!manualEdit(event)) blockTransfer(event);
});
$('deleteInput').addEventListener('input', function(event){
  if (!deletion || deletion.busy) return;
  // Some input methods cannot cancel beforeinput. Reject bulk insertion here too.
  if (!manualEdit(event) || this.value.length > deletion.typed.length + 1) {
    this.value = deletion.typed;
    blockTransfer(event);
  } else {
    deletion.typed = this.value;
    $('deleteMessage').textContent = $('deletePhrase').textContent.startsWith(this.value) ? '' : '短语不匹配，请检查大小写和空格。';
  }
  $('confirmDeletion').disabled = this.value !== $('deletePhrase').textContent;
});
$('confirmDeletion').onclick = async function(){
  var attempt = deletion;
  var phrase = $('deleteInput').value;
  if (!attempt || attempt.busy || this.disabled || phrase !== attempt.typed || phrase !== $('deletePhrase').textContent) return;
  if (attempt.token !== authToken || attempt.username !== authUser || attempt.epoch !== loginEpoch) { closeUserModal(); return; }
  try {
    var stored = localStorage.getItem('ds_token');
    if (stored && stored !== attempt.token) {
      $('deleteMessage').textContent = '其他页面已切换账号，请刷新后重试。';
      this.disabled = true;
      return;
    }
  } catch {}
  attempt.busy = true;
  this.disabled = $('cancelDeletion').disabled = $('deleteInput').disabled = true;
  $('deleteMessage').textContent = '正在注销账户…';
  var controller = attempt.controller = new AbortController();
  function current(){
    return attempt === deletion && attempt.controller === controller && attempt.token === authToken &&
      attempt.username === authUser && attempt.epoch === loginEpoch;
  }
  function unconfirmed(message){
    if (!current()) return;
    attempt.controller = null;
    attempt.busy = false;
    $('cancelDeletion').disabled = $('deleteInput').disabled = false;
    attempt.typed = $('deleteInput').value = '';
    $('deleteMessage').textContent = message || '未能确认注销结果，请重新登录核对。';
    $('deleteInput').focus();
  }
  var timeout = setTimeout(function(){
    unconfirmed('请求超时，注销结果未确认，请重新登录核对。');
    controller.abort();
  }, 25000);
  try {
    var response = await fetch('/api/user/delete', {
      method:'POST', headers:authHeaders(), signal:controller.signal,
      body:JSON.stringify({confirmation:phrase, expectedUsername:attempt.username})
    });
    if (!current()) return;
    if (response.status === 401) { showLogin(); return; }
    var result = await response.json();
    if (!current()) return;
    if (response.status === 503 && result.cleanup === 'pending') {
      doLogout();
      loginErr('账号已停用，清理尚未完成，请联系管理员恢复清理。');
      return;
    }
    if (!response.ok || result.ok !== true) {
      unconfirmed(result.error ? '注销结果未确认。' + result.error : '');
      return;
    }
    doLogout();
    loginErr('账户已注销。');
    $('loginErr').style.color = 'var(--cl-cyan, #80eee3)';
  } catch {
    unconfirmed();
  } finally {
    clearTimeout(timeout);
  }
};
function syncAccountBadge(){
  var badge = $('userBadge'), name = authUser || '';
  $('accountName').textContent = name;
  badge.hidden = !name;
  badge.dataset.initial = name.slice(0, 1).toUpperCase();
  badge.title = name ? '用户中心 · ' + name : '用户中心';
  badge.setAttribute('aria-label', badge.title);
}
function showUserModal(){
  $('uinfoName').textContent = authUser || '-';
  window.colaQuota?.open(authUser);
  $('userModal').showModal();
  refreshUserBalance();
}
function closeUserModal(){
  stopBalance();
  if (!balancePauseTimer) clearTimeout(balanceBoundary);
  $('userModal').close();
  resetDeletion();
  $('uinfoName').textContent = '';
  clearBalanceMeter();
  $('balanceStatus').textContent = '';
}
function resumeBalance(){
  if (document.hidden || deletion || !authToken) return;
  var paused = !!balancePauseTimer;
  ++balanceEpoch;
  releaseChatPause();
  if (paused || $('userModal').open || balanceNeedsCheck || balanceStamp?.checked) {
    balanceNeedsCheck = false;
    clearTimeout(balanceBoundary);
    if ($('userModal').open) clearBalanceMeter();
    refreshUserBalance(true,true);
  }
}
document.addEventListener('visibilitychange', function(){
  if (document.hidden) { ++balanceEpoch; if (balanceRequest) balanceNeedsCheck = true; stopBalance(); }
  else resumeBalance();
});
window.addEventListener('pageshow', function(e){ if (e.persisted) resumeBalance(); });
window.addEventListener('focus', function(){
  var stamp = balanceStamp;
  if (stamp && (performance.now() >= stamp.earliest ||
      Math.abs(Date.now()-stamp.wall-(performance.now()-stamp.received)) > 1000)) resumeBalance();
});
function doLogout(){
  lastSiteLoadTime = '';
  closeUserModal();
  cancelConvNavigation();
  // Discard before activation: switching normally queues a save and a draft.
  function discard(conv){
    clearTimeout(conv.timer);
    conv.deleted = true;
    conv.pending = conv.timer = conv.submitting = null;
    conv.drafts = [];
    conv.saveController?.abort();
  }
  discard(activeConv);
  convRecords.forEach(discard);
  convSaveQueue = Promise.resolve();
  activateConversation(makeConversation());
  aborter = null;
  if (sending) {
    sending = false;
    setChatWorkMode('idle');
    $('sendBtn').classList.remove('stop');
    $('sendBtn').setAttribute('aria-label','发送');
    $('sendBtn').setAttribute('title','发送');
  }
  $('loginPass').value = $('loginUser').value = '';
  convRecords.clear(); convListCache = [];
  removingConvs.clear();
  if ($('histWrap').open) closeHist();
  if ($('noticeWrap').open) closeNotice();
  $('histSearch').value = '';
  $('histSummary').textContent = '';
  $('histList').textContent = '';
  clearImage();
  $('input').value = '';
  try {
    if (localStorage.getItem('ds_token') === authToken) {
      localStorage.removeItem('ds_token');
      localStorage.removeItem('ds_user');
    }
  } catch {}
  authToken=null; authUser=null;
  syncSiteLoad();
  $('chat').textContent = '';
  refreshDialogRate();
  syncAccountBadge();
  showLogin();
}
var loginTsId = null, loginTsInit = null;
window.addEventListener('storage',function(event){
  if (authToken && (event.key === 'ds_token' || event.key === null) && event.newValue !== authToken) {
    doLogout();
    loginErr('其他页面已切换登录状态，请重新登录。');
  }
});
var loginTsSize = '';
function loginChallengeSize(){
  var width = $('loginTs').getBoundingClientRect().width;
  return width > 0 ? (width < 300 ? 'compact' : 'normal') : '';
}
async function mountLoginChallenge(){
  var retry = $('loginTsRetry'), host = $('loginTs');
  retry.disabled = true;
  retry.textContent = '正在加载人机验证…';
  try {
    var key = await window.colaTurnstile.getSiteKey();
    if (!key) { $('loginTsSlot').hidden = true; return false; }
    var ts = await window.colaTurnstile.load();
    // The user may have returned to the tour while the SDK loaded.
    var size = loginChallengeSize();
    if (!size) return true;
    if (loginTsId !== null) ts.remove(loginTsId);
    loginTsId = null;
    var id = ts.render(host, {sitekey:key, theme:'dark', size:size});
    if (id == null) throw new Error('人机验证未能启动，请重试');
    loginTsId = id;
    loginTsSize = size;
    return true;
  } catch (err) {
    // A partially rendered widget would cover the retry button.
    if (loginTsId === null) host.replaceChildren();
    retry.disabled = false;
    retry.textContent = '人机验证加载失败，点此重试';
    throw err;
  }
}
function ensureLoginTs(){
  if (loginTsId !== null && loginTsSize === loginChallengeSize()) return Promise.resolve(true);
  if (!loginTsInit) loginTsInit = mountLoginChallenge().finally(function(){ loginTsInit = null; });
  return loginTsInit;
}
function bindLogin(){
  $('entryBack').addEventListener('click', cancelAuth, true);
  $('loginTsRetry').addEventListener('click', function(){ ensureLoginTs().catch(function(){}); });
  if (window.ResizeObserver) {
    new ResizeObserver(function(entries){
      var width = entries[0].contentRect.width;
      if (loginTsId !== null && width > 0 && loginTsSize !== (width < 300 ? 'compact' : 'normal')) {
        ensureLoginTs().catch(function(){});
      }
    }).observe($('loginTs'));
  }
  $('loginWrap').addEventListener('cancel', function(event){ event.preventDefault(); });
  $('loginBox').addEventListener('input', function(event){
    if (event.target.matches('input[aria-invalid=true]')) clearLoginError();
  });
  $('loginBox').addEventListener('submit', function(event){
    event.preventDefault();
    doAuth('login');
  });
  $('regBtn').addEventListener('click', function(){ doAuth('register'); });
  var ub=document.getElementById('userBadge');
  if(ub) ub.onclick=function(){ showUserModal(); };
}
