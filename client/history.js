// 会话存取、历史列表与新对话欢迎区
var convListCache = [], convRecords = new Map(), convNavigationSeq = 0, convLoad = null, listRequest = 0;
var removingConvs = new Set();
function makeConversation(id, items, data) {
  return {id:id || null, messages:items || [], think:data && data.think || '', web:!!(data && data.web),
    pending:null, timer:null, flight:null, deleted:false, publishedAt:0, retries:0};
}
var activeConv = makeConversation(null, messages);
function cancelConvNavigation(){
  convNavigationSeq++;
  if (convLoad) convLoad.abort();
  convLoad = null;
  return convNavigationSeq;
}
function activateConversation(next){
  if (next === activeConv) return;
  var prior = activeConv;
  chatTsResume = null; setChatTsVisible(false);
  if (typeof switchComposer === 'function') switchComposer(prior,next);
  if (aborter) aborter.abort();
  if (!prior.deleted) flushConversation(prior);
  activeConv = next;
  if (typeof showDraftQueue === 'function') showDraftQueue();
  messages = next.messages;
  renderMessages();
}
function conversationId(){
  var bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return Date.now().toString(36) + Array.from(bytes, function(b){return b.toString(16).padStart(2,'0');}).join('');
}
function historySnapshot(conv) {
  return {id:conv.id, think:conv.think, web:conv.web, baseVersion:conv.cloudVersion || 0, saveId:conv.saveId || '', messages:conv.messages.slice(-60).map(function(m){
    var content = m.content;
    if (Array.isArray(content)) content = content.map(function(p){
      if (p && p.type === 'image_url') return {type:'text',text:'[图片]'};
      if (p && p.type === 'text') return {type:'text',text:String(p.text == null ? '' : p.text)};
      return null;
    }).filter(Boolean);
    var copy = {role:m.role,content:content,t:m.t};
    if (m.role === 'assistant' && typeof m.model === 'string') copy.model = m.model;
    if (m.toks && m.ms) { copy.toks = m.toks; copy.ms = m.ms; }
    if (m.receipt) copy.receipt = Object.assign({}, m.receipt);
    return copy;
  })};
}
// 所有对话保存共用一条队列：同一时刻只有一个 /api/conv 请求在途（避免服务端对话列表被并发写互相覆盖）。
// 同一对话在排队期间的重复保存会合并成最新快照；失败重试走各自的定时器，不阻塞别的对话。
var convSaveQueue = Promise.resolve();
var CONV_SAVE_TIMEOUT_MS = 20000;
function runConversationSave(conv){
  if (conv.deleted || !conv.pending || conv.pending.token !== authToken) return Promise.resolve(null);
  var item = conv.pending;
  conv.pending = null;
  // 排队时拍下的快照可能还带着上一次保存前的版本。同一标签页里前一次已经成功，发送前改用当前版本。
  // 若已经冲突，不能抬版本，否则会盖掉别的标签页。
  if (!conv.conflict && typeof conv.cloudVersion === 'number') item.payload.baseVersion = conv.cloudVersion;
  // 一个卡住的请求不能堵住整条队列：20 秒没返回就中止，按失败走下面的重试路径
  var abort = conv.saveController = new AbortController();
  var timeout = setTimeout(function(){ abort.abort(); }, CONV_SAVE_TIMEOUT_MS);
  return fetch('/api/conv',{method:'POST',headers:item.headers,body:JSON.stringify(item.payload),signal:abort.signal})
    .then(async function(r){
      if (conv.deleted || item.token !== authToken) return;
      if (r.status === 401) { showLogin(); return; }
      var j = await r.json();
      if (conv.deleted || item.token !== authToken) return;
      if (!r.ok || !j.ok || j.id !== conv.id) {
        var e = new Error(j.error || '云端保存暂时失败');
        e.retry = r.status >= 500;
        if (j && j.deleted) { e.retry = false; e.gone = true; }
        if (j && j.stale) { e.retry = false; e.stale = true; e.version = j.version; }
        if (j && j.uncertain) e.retry = true;
        throw e;
      }
      conv.retries = 0; conv.publishedAt = Date.now();
      if (typeof j.version === 'number') conv.cloudVersion = j.version;
      conv.saveId = '';
      if (item.token !== authToken || conv.deleted) return;
      var latest = {id:conv.id,title:j.title || '新对话',t:Date.now(),think:item.payload.think,web:item.payload.web};
      convListCache = [latest].concat(convListCache.filter(function(x){return x.id !== conv.id;})).slice(0, 50);
      if ($('histWrap').open) renderHistList();
    }).catch(function(e){
      if (conv.deleted || authToken !== item.token) return;
      if (e.stale) {
        // 不要把本地 baseVersion 抬到服务端新版本，否则下一次保存会盖掉别的标签页。
        // 清掉 saveId，避免下一次保存被当成上一次成功请求的重试而空回 200。
        conv.saveId = '';
        conv.conflict = true;
        fbToast('这个对话已有更新的保存，请重新打开后再改');
        return;
      }
      if (e.gone) {
        // 服务端记录这个对话已被删除（例如另一个标签页删的）：不再重试，也不再恢复它
        conv.deleted = true; conv.pending = null;
        convListCache = convListCache.filter(function(x){return x.id !== conv.id;});
        if ($('histWrap').open) renderHistList();
        fbToast('这个对话已被删除，未再保存');
        return;
      }
      if (!conv.pending) {
        conv.pending = item;
        if (e.retry !== false && (e.retry || e instanceof TypeError || e.name === 'AbortError') && conv.retries++ < 2) {
          conv.timer = setTimeout(function(){ flushConversation(conv); }, 1500 * conv.retries);
        } else { fbToast(e.message || '云端保存暂时失败'); }
      }
    }).then(function(){ clearTimeout(timeout); conv.saveController = null; return item; });
}
function flushConversation(conv){
  clearTimeout(conv.timer);
  conv.timer = null;
  if (conv.deleted || !conv.pending || conv.flight) return conv.flight;
  var flight = convSaveQueue = convSaveQueue.then(function(){ return runConversationSave(conv); })
    .catch(function(){ return null; })
    .then(function(item){
      if (conv.flight === flight) conv.flight = null;
      if (item && conv.pending && conv.pending !== item && !conv.timer) flushConversation(conv);
    });
  conv.flight = flight;
  return flight;
}
function saveHistory(conv, immediate){
  conv = conv || activeConv;
  if (!authToken || conv.deleted || !conv.messages.length) return;
  if (!conv.id) conv.id = conversationId();
  convRecords.set(conv.id,conv);
  conv.saveId = conversationId();
  conv.pending = {payload:historySnapshot(conv),headers:authHeaders(),token:authToken};
  conv.retries = 0;
  clearTimeout(conv.timer);
  conv.timer = null;
  if (immediate) flushConversation(conv);
  else conv.timer = setTimeout(function(){ flushConversation(conv); }, 1500);
}
// 按用户本地的日历日期分组，跨夏令时也按自然日计算。
function historyDay(d){
  return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate()) / 86400000;
}
function historyDate(t,today){
  var date = new Date(t);
  if (!t || !Number.isFinite(date.getTime())) return {group:'更早',text:''};
  var age = today - historyDay(date);
  var month = date.getMonth()+1;
  var group = age <= 0 ? '今天' : age === 1 ? '昨天' : age < 7 ? '过去 7 天' :
    date.getFullYear() + ' 年 ' + month + ' 月';
  var clock = String(date.getHours()).padStart(2,'0') + ':' + String(date.getMinutes()).padStart(2,'0');
  return {group:group,text:age<=1 ? clock : month + '月' + date.getDate() + '日',date:date};
}
function historyTitle(title, query){
  var el = document.createElement('span');
  el.className = 't';
  el.dir = 'auto';
  if (!query) { el.textContent = title; return el; }
  // 标题与检索词都是纯文本，不把查询当作正则或 HTML。
  var plain = title.toLowerCase(), start = 0, hit;
  while ((hit = plain.indexOf(query,start)) !== -1) {
    var mark = document.createElement('mark');
    mark.textContent = title.slice(hit, hit+query.length);
    el.append(title.slice(start,hit),mark);
    start = hit + query.length;
  }
  el.append(title.slice(start));
  return el;
}
function renderHistList(){
  var el = $('histList');
  var list = convListCache.slice();
  convRecords.forEach(function(conv,id){
    if (!conv.deleted && conv.drafts?.length && !list.some(function(c){return c.id===id;}))
      list.unshift({id:id,title:conv.drafts[0].text?.trim().slice(0,40) || '本地草稿',t:Date.now()});
  });
  var query = $('histSearch').value.trim().toLowerCase();
  $('histClear').hidden = !$('histSearch').value;
  var matches = list.filter(function(c){ return String(c.title || '新对话').toLowerCase().includes(query); });
  var summary = $('histSummary'), total = String(matches.length);
  if (summary.textContent !== total) {
    summary.textContent = total;
    if ($('histWrap').open && summary.animate && matchMedia('(prefers-reduced-motion:no-preference)').matches)
      summary.animate([{transform:'translateY(3px)',opacity:.45},{transform:'none',opacity:1}],{duration:170,easing:'ease-out'});
  }
  summary.setAttribute('aria-label',(query ? '匹配 ' : '共 ') + total + ' 条对话');
  var focused = document.activeElement;
  var keepFocus = el.contains(focused) && focused.matches('.hist-open,.del'), nextFocus;
  var fragment = document.createDocumentFragment();
  var today = historyDay(new Date()), group;
  matches.forEach(function(c){
    var info = historyDate(c.t,today);
    if (group !== info.group) {
      var heading = document.createElement('h3');
      heading.textContent = group = info.group;
      fragment.appendChild(heading);
    }
    var active = c.id === activeConv.id;
    var title = String(c.title || '新对话');
    var row = document.createElement('div');
    row.className = 'hist-item' + (active ? ' active' : '');
    row.dataset.id = c.id;
    var open = document.createElement('button');
    open.type = 'button';
    open.className = 'hist-open';
    if (active) open.setAttribute('aria-current','true');
    open.append(chatGlyph(active ? 'current' : 'conversation'),historyTitle(title,query));
    if (convRecords.get(c.id)?.drafts?.length) {
      var draft = document.createElement('span');
      draft.className = 'hist-draft';
      draft.textContent = '草稿';
      open.appendChild(draft);
    }
    if (info.date) {
      var time = document.createElement('time');
      time.dateTime = info.date.toISOString();
      time.title = info.date.toLocaleString('zh-CN');
      time.textContent = info.text;
      open.appendChild(time);
    }
    open.title = title;
    open.onclick = function(){ openConv(c.id); };
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.title = '删除对话';
    del.setAttribute('aria-label','删除对话 ' + title);
    del.appendChild(chatGlyph('trash'));
    del.onclick = function(){ requestHistoryRemoval(c.id, title); };
    if (removingConvs.has(c.id)) {
      row.setAttribute('aria-busy','true');
      open.disabled = del.disabled = true;
    }
    if (keepFocus && focused.parentElement?.dataset.id === c.id) nextFocus = focused.classList.contains('del') ? del : open;
    row.append(open,del);
    fragment.appendChild(row);
  });
  if (!matches.length) {
    var empty = document.createElement('div');
    empty.className = 'hist-empty';
    var label = document.createElement('strong');
    label.textContent = query ? '没有匹配的对话' : '还没有历史对话';
    var hint = document.createElement('span');
    hint.textContent = query ? '试试其他关键词' : '发送消息后，对话会出现在这里';
    empty.append(chatGlyph(query ? 'search' : 'conversation'),label,hint);
    fragment.appendChild(empty);
  }
  el.replaceChildren(fragment);
  if (keepFocus) (nextFocus && !nextFocus.disabled ? nextFocus : $('histClose')).focus({preventScroll:true});
}
function useConversationList(data){
  var fresh = new Map(data.filter(function(x){ return x && x.id; }).map(function(x){ return [x.id,x]; }));
  var deadline = Date.now() - 60000;
  convListCache.forEach(function(x){
    var conv = convRecords.get(x.id), remote = fresh.get(x.id);
    if (conv && !conv.deleted && conv.publishedAt > deadline && (!remote || remote.t < x.t)) fresh.set(x.id,x);
  });
  convListCache = Array.from(fresh.values()).sort(function(a,b){ return (b.t || 0) - (a.t || 0); }).slice(0,50);
  var listed = new Set(convListCache.map(function(x){ return x.id; }));
  convRecords.forEach(function(conv,id){
    if (conv !== activeConv && !conv.pending && !conv.flight && !conv.submitting && !conv.drafts?.length && !listed.has(id)) convRecords.delete(id);
  });
  renderHistList();
}
function historyError(text,canReload){
  var notice = $('histError');
  notice.hidden = !text;
  $('histRetry').hidden = canReload === false;
  notice.querySelector('span').textContent = text || '';
}
async function refreshConvList(){
  if (!authToken) return;
  var token = authToken, seq = ++listRequest, list = $('histList');
  historyError('');
  list.setAttribute('aria-busy','true');
  try {
    var r = await fetch('/api/convs',{headers:authHeaders()});
    var j = await r.json();
    if (token !== authToken || seq !== listRequest) return;
    if (r.status === 401) { showLogin(); return; }
    if (!r.ok || !j.ok) {
      historyError((j.migration === 'pending' && j.error) || '暂时无法更新历史对话');
      return;
    }
    useConversationList(j.convs || []);
  } catch(e) {
    if (token === authToken && seq === listRequest) historyError('暂时无法更新历史对话');
  } finally {
    if (seq === listRequest) list.removeAttribute('aria-busy');
  }
}
function openHist(){
  var w = $('histWrap');
  if (w.open || !authToken) return;
  $('histSearch').value = '';
  renderHistList();
  w.showModal();
  fitHistory();
  $('histList').scrollTop = 0;
  if (matchMedia('(pointer:fine)').matches) $('histSearch').focus({preventScroll:true});
  refreshConvList();
}
function closeHist(){
  var w = $('histWrap');
  if (!w || !w.open) return;
  if ($('histConfirm').open) $('histConfirm').close('cancel');
  w.classList.remove('pulling');
  w.style.removeProperty('--pull');
  w.close();
  $('histSearch').value = '';
}
function requestHistoryRemoval(id,title){
  var prompt = $('histConfirm'), token = authToken;
  if (!token || prompt.open || removingConvs.has(id) || !$('histWrap').open) return;
  $('histRemoveTitle').textContent = title;
  prompt.returnValue = 'cancel';
  prompt.addEventListener('close', function(){
    $('histRemoveTitle').textContent = '';
    if (token !== authToken || !$('histWrap').open) return;
    if (prompt.returnValue === 'delete') delConv(id);
    else if (!$('histWrap').contains(document.activeElement)) {
      var row = Array.from($('histList').querySelectorAll('.hist-item')).find(function(item){ return item.dataset.id === id; });
      (row?.querySelector('.del') || $('histClose')).focus({preventScroll:true});
    }
  },{once:true});
  prompt.showModal();
}
async function openConv(id){
  var seq = cancelConvNavigation();
  closeHist();
  var cached = convRecords.get(id);
  // 冲突后必须重新向服务端取版本和正文，不能因为还在 60 秒缓存窗口里就沿用旧 baseVersion。
  if (id === activeConv.id && !(cached && cached.conflict)) return;
  // Prefer a local version only while a save is pending or may not yet be visible in KV.
  if (cached && !cached.deleted && !cached.conflict && (cached.submitting || cached.drafts?.length || cached.pending || cached.flight || cached.publishedAt > Date.now() - 60000)) {
    activateConversation(cached); return;
  }
  var req = convLoad = new AbortController();
  var token = authToken;
  try{
    var r = await fetch('/api/conv?id='+encodeURIComponent(id),{headers:authHeaders(),signal:req.signal});
    var j = await r.json();
    if (seq !== convNavigationSeq || token !== authToken) return;
    if (r.status === 401) { showLogin(); return; }
    if (!r.ok || !j.ok || !Array.isArray(j.messages)) { fbToast(j.error || '读取历史失败，请重试'); return; }
    var data = convListCache.find(function(x){return x.id===id;});
    if (j.votes) j.messages.forEach(function(message,i){
      if (message.role === 'assistant' && (j.votes[i] === 1 || j.votes[i] === -1))
        replyVotes.set(message,j.votes[i] === 1 ? '点赞' : '点踩');
    });
    var next = makeConversation(id, j.messages, data);
    next.drafts = cached?.drafts;
    next.cloudVersion = typeof j.version === 'number' ? j.version : ((data && typeof data.version === 'number') ? data.version : 0);
    convRecords.set(id,next);
    activateConversation(next);
  } catch(e) {
    if (e.name !== 'AbortError' && seq === convNavigationSeq) fbToast('读取历史失败，请重试');
  } finally { if (convLoad === req) convLoad = null; }
}
async function delConv(id){
  if (removingConvs.has(id) || !authToken) return;
  removingConvs.add(id);
  cancelConvNavigation();
  var token = authToken, conv = convRecords.get(id);
  historyError('');
  renderHistList();
  if (conv) { conv.deleted = true; clearTimeout(conv.timer); conv.timer = null; }
  if (conv === activeConv && aborter) aborter.abort();
  try{
    if (conv && conv.flight) await conv.flight;
    if (authToken !== token) return;
    var r = await fetch('/api/conv?id='+encodeURIComponent(id),{method:'DELETE',headers:authHeaders()});
    var j = await r.json();
    if (authToken !== token) return;
    if (r.status === 401) { showLogin(); return; }
    if (!r.ok || !j.ok) throw new Error('删除失败，请重试');
    // 删除前发出的列表请求可能更晚返回，不能把已删除项重新放回界面。
    ++listRequest;
    $('histList').removeAttribute('aria-busy');
    convRecords.delete(id);
    convListCache=convListCache.filter(function(c){return c.id!==id;});
    if(activeConv.id===id) activateConversation(makeConversation());
  }catch(e){
    if (authToken === token) {
      if (conv) conv.deleted = false;
      if (conv && conv.pending) flushConversation(conv);
      if ($('histWrap').open) historyError('删除失败，请稍后再试',false);
      else fbToast(e.message || '删除失败，请重试');
    }
  }finally{
    if (authToken === token) {
      removingConvs.delete(id);
      if ($('histWrap').open) renderHistList();
    }
  }
}
function newConversation(){
  cancelConvNavigation();
  closeHist();
  activateConversation(makeConversation());
}
function renderMessages(){
  stopReading();
  var chat=$('chat');
  if(!messages.length){ chat.innerHTML=welcomeHtml(); refreshDialogRate(); return; }
  var fragment = document.createDocumentFragment();
  messages.forEach(function(m, i){
    var isAi = m.role === 'assistant';
    var mdOpts = isAi ? { asFiles: true } : null;
    var html;
    if(Array.isArray(m.content)){
      html=m.content.map(function(p){
        if(p.type==='image_url') return '<div style="color:#9a9aa3;font-size:13px">[图片]</div>';
        return md(String(p.text||''), mdOpts);
      }).join('');
    }else html=md(String(m.content||''), mdOpts);
    var div = addMsg(isAi?'ai':'user',html,m.t, isAi ? i : null, isAi ? m : null, fragment);
    if (isAi && validChatReceipt(m.receipt)) addMsgReceipt(div, m.receipt);
  });
  chat.replaceChildren(fragment);
  scrollChatToEnd();
  refreshDialogRate();
}
async function loadHistory(){
  if(!authToken) return;
  var token = authToken, seq = convNavigationSeq, listSeq = ++listRequest;
  try{
    var r=await fetch('/api/convs',{headers:authHeaders()});
    var j=await r.json();
    if (token !== authToken || seq !== convNavigationSeq || listSeq !== listRequest) return;
    if(!j.ok){ if(r.status===401) showLogin(); return; }
    useConversationList(j.convs || []);
    if(convListCache.length) openConv(convListCache[0].id);
    else if (!$('chat').querySelector('.ds-welcome')) renderMessages();
  }catch(e){}
}
// ---------- 新对话欢迎区：鲸鱼标志 + 随机短语打字机 ----------
// 只在空对话（#chat 里有 .ds-welcome 且没有 .msg）时运行；发消息 / 打开历史对话 / 退出登录
// 把它移出 DOM 后，MutationObserver 立即清掉所有定时器；新建对话时重新出现并重新开始。
var WELCOME_CFG = {
  // 'cycle'：每 5 秒开始一句新短语（打字+停留+删除都算在 5 秒内，停留自动缩短以塞进去）
  // 'pause'：删完后空白等待 5 秒再开始下一句
  mode: (window.DS_WELCOME_MODE === 'pause' || window.DS_WELCOME_MODE === 'cycle') ? window.DS_WELCOME_MODE : 'cycle',
  typeMs: 200,      // 每字打出
  deleteMs: 120,    // 每字删除
  holdMs: 1500,     // 打完后停留（cycle 模式下最多这么长，不够时自动缩短，最少 minHoldMs）
  minHoldMs: 300,
  periodMs: 5000,   // cycle：每句起始间隔；pause：删完后的空白等待
  startDelayMs: 450,
  phrases: ['让我们开始吧','一起探索...','来聊点别的？','今天天气怎么样？','畅所欲问','什么是宇宙？','我是谁？']
};
// Sampled from https://fe-static.deepseek.com/chat/favicon.svg. Spaces are transparent.
// Fixed digit outlines keep the tiny glyphs independent of mobile font metrics.
var WHALE_SVG = (function(){
  var rows = [
    '        11   1',
    '  11111111   111  11',
    ' 11111111111  111111',
    '1111111111111  111',
    '10000011111011111',
    '10000001111001111',
    '1100000001111111',
    ' 11000000011111',
    ' 1110001000111',
    '   1111111011111',
    '     111111'
  ];
  var zero = 'm1 -2q0 -3 4 -3t4 3v4q0 3 -4 3t-4 -3zm2.6 0v4q0 1 1.4 1t1.4 -1v-4q0 -1 -1.4 -1t-1.4 1Z';
  var one = 'm1 -3 3.4 -2h2.2v7.5h2.4v2.5h-8v-2.5h2.8v-4.5l-1.8 1Z';
  var svg = '<span class="ds-wl-logo" aria-hidden="true"><svg viewBox="0 0 200 149" fill-rule="evenodd" focusable="false">';
  rows.forEach(function(row, i){
    var blue = '', white = '';
    for (var col = 0; col < row.length; col++) {
      var at = 'M' + col * 10 + ' ' + (9 + i * 13.3);
      if (row[col] === '1') blue += at + one;
      if (row[col] === '0') white += at + zero;
    }
    svg += '<g style="--row:' + i + '"><path fill="#4d6bfe" d="' + blue + '"/>';
    if (white) svg += '<path fill="#fff" d="' + white + '"/>';
    svg += '</g>';
  });
  return svg + '</svg></span>';
})();
function welcomeHtml(){ return '<div class="hint ds-welcome" aria-hidden="true"></div>'; }
var welcomeTw = (function(){
  var timer = null, gen = 0, curEl = null, lastIdx = -1;
  function chars(t){ return Array.from ? Array.from(t) : t.split(''); }
  function pick(){
    var n = WELCOME_CFG.phrases.length, i;
    if (n < 2) return 0;
    do { i = Math.floor(Math.random() * n); } while (i === lastIdx);
    lastIdx = i; return i;
  }
  function reduced(){ try { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch(e){ return false; } }
  function stop(){ gen++; if (timer) { clearTimeout(timer); timer = null; } curEl = null; }
  function start(el){
    stop();
    var my = gen; curEl = el;
    // Resume the typewriter without replaying the logo on tab switches.
    if (!el.querySelector('.ds-wl-logo')) {
      el.innerHTML = WHALE_SVG + '<div class="ds-wl-line"><span class="ds-wl-text"></span><span class="ds-wl-caret"></span></div>';
    }
    var txt = el.querySelector('.ds-wl-text');
    if (reduced()) { txt.textContent = WELCOME_CFG.phrases[pick()]; return; }
    function later(fn, ms){ if (my !== gen) return; timer = setTimeout(function(){ timer = null; if (my === gen && el.isConnected) fn(); }, ms); }
    function phrase(){
      var cs = chars(WELCOME_CFG.phrases[pick()]), n = 0, t0 = Date.now(), c = WELCOME_CFG;
      var hold = c.holdMs;
      if (c.mode === 'cycle') hold = Math.max(c.minHoldMs, Math.min(c.holdMs, c.periodMs - cs.length * (c.typeMs + c.deleteMs)));
      function type(){ n++; txt.textContent = cs.slice(0, n).join(''); if (n < cs.length) later(type, c.typeMs); else later(del, hold); }
      function del(){ n--; txt.textContent = cs.slice(0, n).join(''); if (n > 0) later(del, c.deleteMs); else later(phrase, c.mode === 'cycle' ? Math.max(0, c.periodMs - (Date.now() - t0)) : c.periodMs); }
      later(type, c.typeMs);
    }
    later(phrase, WELCOME_CFG.startDelayMs);
  }
  function sync(){
    var chat = document.getElementById('chat'); if (!chat) return;
    var el = chat.querySelector('.ds-welcome');
    if (document.hidden) { if (curEl) stop(); return; }
    var active = el && !chat.querySelector('.msg');
    if (!active) { if (el) el.remove(); if (curEl) stop(); return; }
    if (el !== curEl) start(el);
  }
  return { sync: sync, stop: stop, _state: function(){ return { gen: gen, timer: !!timer, running: !!curEl }; } };
})();
(function(){
  var chat = document.getElementById('chat'); if (!chat) return;
  if (window.MutationObserver) new MutationObserver(welcomeTw.sync).observe(chat, { childList: true });
  document.addEventListener('visibilitychange', welcomeTw.sync);
  welcomeTw.sync();
})();
