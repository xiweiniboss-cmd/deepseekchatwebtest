// 模型选择、输入草稿与流式对话
var inputSizeFrame = 0;
$('input').addEventListener('input', function(){
  if (inputSizeFrame) return;
  var field = this;
  inputSizeFrame = requestAnimationFrame(function(){
    inputSizeFrame = 0;
    field.style.height = 'auto';
    if (field.value) field.style.height = Math.min(field.scrollHeight, 120) + 'px';
  });
});
$('input').addEventListener('keydown', function(e){
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); }
});
$('sendBtn').onclick = function(){ sending ? stopGen() : send(); };
// 推理等级滑杆：快速(off) / 低(low) / 高(high) / 最高(max)
// 联网搜索：点击文字或滑块均可切换。
var EFFORTS = [{k:'off',n:'快速'},{k:'low',n:'低'},{k:'high',n:'高'},{k:'max',n:'最高'}];
// 模型和推理共用一个入口，分别记住用户的选择。
var modelOptions = Array.from($('modelOptions').querySelectorAll('button[data-model]'));
var MODELS = modelOptions.map(function(option){ return option.dataset.model; });
var effortIdx = 0, webOn = false, curModel = 'deepseek-v4-flash';
try {
  var se = localStorage.getItem('ds_effort');
  if (se) { for (var ei = 0; ei < EFFORTS.length; ei++) if (EFFORTS[ei].k === se) effortIdx = ei; }
  var sm = localStorage.getItem('ds_model');
  if (MODELS.indexOf(sm) >= 0) curModel = sm;
  // 旧版迁移：以前推理等级>关闭就是 Pro，关闭就是 Flash —— 保持原来的模型不变
  else { curModel = effortIdx > 0 ? 'deepseek-v4-pro' : 'deepseek-v4-flash'; localStorage.setItem('ds_model', curModel); }
  webOn = localStorage.getItem('ds_web') === '1';
} catch(e){}
var lastThinking = effortIdx || 1;
var effortTicks = $('effortTicks').querySelectorAll('button');
function modelNameFor(model){
  // 只标注有记录的型号。旧消息没有型号时不使用当前选择推断。
  var option = modelOptions[MODELS.indexOf(model)];
  return option ? option.querySelector('b').textContent : '';
}
function syncThinkUI(){
  var effort = EFFORTS[effortIdx], quick = effortIdx === 0, max = effortIdx === EFFORTS.length - 1;
  var name = modelNameFor(curModel);
  $('modelName').textContent = $('pickerModel').textContent = name;
  $('effortName').textContent = $('effortBtnName').textContent = effort.n;
  $('effortBtn').setAttribute('aria-label', '模型与推理等级，' + name + '，' + effort.n);
  $('modelBtn').setAttribute('aria-label', '选择模型，当前为 ' + name);
  $('effortWrap').dataset.effort = effort.k;
  $('effortRail').style.setProperty('--p', effortIdx / (EFFORTS.length - 1));
  var slider = $('effortSlider');
  slider.value = effortIdx;
  slider.setAttribute('aria-valuetext', quick ? '快速，关闭推理' : effort.n);
  $('effortMaxHint').hidden = !max;
  if (max) slider.setAttribute('aria-describedby', 'effortMaxHint');
  else slider.removeAttribute('aria-describedby');
  $('effortFast').setAttribute('aria-pressed', String(quick));
  $('effortFast').title = quick ? '开启推理（' + EFFORTS[lastThinking].n + '）' : '快速回答，关闭推理';
  $('effortReset').disabled = quick && curModel === 'deepseek-v4-flash';
  effortTicks.forEach(function(tick, i){ tick.setAttribute('aria-pressed', String(i === effortIdx)); });
  modelOptions.forEach(function(option){ option.setAttribute('aria-pressed', String(option.dataset.model === curModel)); });
  $('imgBtn').classList.toggle('off', curModel !== 'deepseek-v4-flash');
}
function syncWebSwitch(){
  $('webBox').setAttribute('aria-checked', String(webOn));
}
function setModel(m){
  curModel = MODELS.indexOf(m) >= 0 ? m : 'deepseek-v4-flash';
  try { localStorage.setItem('ds_model', curModel); } catch(e){}
  syncThinkUI();
}
function setEffort(i){
  if (!EFFORTS[i] || effortIdx === i) return;
  effortIdx = i;
  if (i) lastThinking = i;
  try { localStorage.setItem('ds_effort', EFFORTS[i].k); } catch(e){}
  syncThinkUI();
}
effortTicks.forEach(function(button, index){
  button.onclick = function(){ setEffort(index); };
});
$('effortSlider').oninput = function(){ setEffort(this.valueAsNumber); };
// 拖动期间让圆钮跟手，松开后吸附到原生 range 实际选中的档位。
(function(slider, rail){
  var grab = null;
  slider.addEventListener('pointerdown', function(e){
    if (!e.isPrimary || e.button !== 0) return;
    var bounds = slider.getBoundingClientRect();
    var inset = parseFloat(getComputedStyle(rail).getPropertyValue('--gutter'));
    grab = { id:e.pointerId, start:e.clientX, left:bounds.left + inset, width:bounds.width - 2 * inset };
  });
  slider.addEventListener('pointermove', function(e){
    if (!grab || e.pointerId !== grab.id || !e.buttons || grab.width <= 0) return;
    if (!rail.classList.contains('dragging') && Math.abs(e.clientX - grab.start) < 3) return;
    rail.classList.add('dragging');
    rail.style.setProperty('--drag', Math.min(1, Math.max(0,(e.clientX - grab.left) / grab.width)));
  });
  function release(e){
    if (!grab || e.pointerId !== grab.id) return;
    grab = null;
    rail.classList.remove('dragging');
    rail.style.removeProperty('--drag');
  }
  ['pointerup','pointercancel','lostpointercapture'].forEach(function(type){
    window.addEventListener(type, release, true);
  });
})($('effortSlider'), $('effortRail'));
$('effortFast').onclick = function(){ setEffort(effortIdx === 0 ? lastThinking : 0); };
$('effortReset').onclick = function(){
  lastThinking = 1;
  setModel('deepseek-v4-flash');
  setEffort(0);
  $('effortSlider').focus({preventScroll:true});
};

// 同一个浮层内切换视图。移动焦点不会切换模型或触发 Flash 提示。
function showModelList(open){
  $('effortPane').hidden = open;
  $('modelPane').hidden = !open;
  $('modelBtn').setAttribute('aria-expanded', String(open));
  (open ? modelOptions[MODELS.indexOf(curModel)] : $('modelBtn')).focus({preventScroll:true});
}
$('modelBtn').onclick = function(){ showModelList(true); };
$('modelBack').onclick = function(){ showModelList(false); };
modelOptions.forEach(function(option){
  option.onclick = function(){
    var changed = curModel !== option.dataset.model;
    if (changed) setModel(option.dataset.model);
    showModelList(false);
    if (changed && curModel === 'deepseek-v4-pro') showFlashPrompt();
  };
});
$('modelOptions').onkeydown = function(e){
  var i = modelOptions.indexOf(e.target), count = modelOptions.length;
  if (e.key === 'ArrowDown') i = (i + 1) % count;
  else if (e.key === 'ArrowUp') i = (i + count - 1) % count;
  else if (e.key === 'Home') i = 0;
  else if (e.key === 'End') i = count - 1;
  else return;
  e.preventDefault();
  modelOptions[i].focus({preventScroll:true});
};

var pickerReturnFocus;
function fitEffortCard(){
  if (!$('thinkBox').classList.contains('open')) return;
  var room = $('inputWrap').getBoundingClientRect().top - (window.visualViewport?.offsetTop || 0) - 18;
  $('thinkBox').style.maxHeight = Math.max(100, Math.floor(room)) + 'px';
}
function setEffortCard(open, refocus){
  var box = $('thinkBox'), btn = $('effortBtn');
  if (open) {
    pickerReturnFocus = document.activeElement === $('input') ? $('input') : btn;
    $('webCostHint').hidden = true;
    $('effortPane').hidden = false;
    $('modelPane').hidden = true;
    $('modelBtn').setAttribute('aria-expanded', 'false');
  }
  box.inert = !open;
  box.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
  if (open) {
    fitEffortCard();
    $('effortSlider').focus({preventScroll:true});
  } else if (refocus) pickerReturnFocus.focus({preventScroll:true});
}
$('effortBtn').onclick = function(){ setEffortCard(!$('thinkBox').classList.contains('open')); };
window.addEventListener('resize', fitEffortCard);
window.visualViewport?.addEventListener('resize', fitEffortCard);
if (window.ResizeObserver) new ResizeObserver(fitEffortCard).observe($('inputWrap'));
function dismissEffortCard(e){
  if (!$('thinkBox').classList.contains('open')) return;
  if ($('effortWrap').contains(e.target) || $('flashPrompt').contains(e.target)) return;
  setEffortCard(false);
}
document.addEventListener('pointerdown', dismissEffortCard, true);
document.addEventListener('focusin', dismissEffortCard, true);
document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || !$('thinkBox').classList.contains('open') || $('flashPrompt').open) return;
  e.preventDefault();
  if (!$('modelPane').hidden) showModelList(false);
  else setEffortCard(false, true);
});
$('webCostHint').onanimationend = function(){ this.hidden = true; };
$('webBox').onclick = function(){
  if ($('thinkBox').classList.contains('open')) setEffortCard(false);
  webOn = !webOn;
  try { localStorage.setItem('ds_web', webOn ? '1' : '0'); } catch(e){}
  syncWebSwitch();
  $('webCostHint').hidden = !webOn;
};
syncThinkUI();
syncWebSwitch();
// 图片上传（仅 deepseek-v4-flash 支持看图）
var pendingImage = null; // dataURL
var proImageHint = 'Pro 不支持看图，请切回 Flash 或移除图片再发送。已保留草稿。';
function hasChatImage(message){
  return Array.isArray(message?.content) && message.content.some(function(part){
    return part?.type === 'image_url' && part.image_url?.url?.startsWith('data:image/');
  });
}
var imageSelection = 0, imageBusy = false;
function clearImage(){
  ++imageSelection;
  imageBusy = false;
  pendingImage = null;
  $('imgPrevImg').removeAttribute('src');
  $('imgPreview').style.display = 'none';
  $('imgInput').value = '';
  $('imgBtn').classList.remove('has');
}
$('imgBtn').onclick = function(){
  if (this.classList.contains('off')) { fbToast('Pro 不能看图，把模型换成 Flash 就能传图'); return; }
  $('imgInput').click();
};
$('imgRemove').onclick = clearImage;
$('imgInput').onchange = function(){ selectImage(this.files[0]); };
function selectImage(f){
  if (!f) return;
  if (curModel !== 'deepseek-v4-flash') { fbToast('Pro 不能看图，把模型换成 Flash 就能传图'); return; }
  if (f.type && !f.type.startsWith('image/')) { fbToast('请选择一张图片'); return; }
  if (f.size > 10*1024*1024) { fbToast('图片太大，请选 10 MB 以内的'); return; }
  clearImage();
  var selected = imageSelection;
  imageBusy = true;
  var objectUrl = URL.createObjectURL(f);
  var img = new Image();
  function fail(){
    if (selected !== imageSelection) return;
    imageBusy = false;
    fbToast('无法读取这张图片，请重新选择');
  }
  img.onerror = function(){ URL.revokeObjectURL(objectUrl); fail(); };
  img.onload = function(){
    URL.revokeObjectURL(objectUrl);
    if (selected !== imageSelection) return;
    try {
      var scale = Math.min(1, 1024 / Math.max(img.width, img.height));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(function(blob){
        if (selected !== imageSelection) return;
        if (!blob) { fail(); return; }
        var rd = new FileReader();
        rd.onerror = fail;
        rd.onload = function(){
          if (selected !== imageSelection) return;
          imageBusy = false; pendingImage = rd.result;
          $('imgPrevImg').src = pendingImage;
          $('imgPreview').style.display = 'block';
          $('imgBtn').classList.add('has');
        };
        rd.readAsDataURL(blob);
      }, 'image/jpeg', 0.85);
    } catch(e) { fail(); }
  };
  img.src = objectUrl;
}
var flashPromptSeen = false;
function offerFlashOnEntry(){
  if (flashPromptSeen || !$('loginWrap').classList.contains('hide') || $('noticeWrap').classList.contains('show')) return;
  var key = 'ds_flash_1214_seen';
  try { if (localStorage.getItem(key)) return; } catch(e){}
  showFlashPrompt();
  flashPromptSeen = true;
  try { localStorage.setItem(key, '1'); } catch(e){}
}
function showFlashPrompt(){
  var dialog = $('flashPrompt');
  if (dialog.open) return;
  if (!$('flashLogo').firstChild) $('flashLogo').innerHTML = WHALE_SVG;
  dialog.returnValue = '';
  dialog.showModal();
}
$('flashPrompt').onclose = function(){
  if (this.returnValue === 'flash') setModel('deepseek-v4-flash');
  else if (curModel === 'deepseek-v4-pro' && pendingImage) fbToast(proImageHint);
};
function stopGen(){
  if (aborter) aborter.abort();
}
function chatTsToken(){
  try { if (chatTsId !== null && window.turnstile) return String(window.turnstile.getResponse(chatTsId) || ''); } catch(e){}
  return '';
}
function setChatTsVisible(on){
  var w = document.getElementById('chatTsWrap');
  if (!w) return;
  var hidden = !on;
  if (w.classList.contains('ts-hide') === hidden) return;
  w.classList.toggle('ts-hide', hidden);
  if (!window.ResizeObserver) window.dispatchEvent(new Event('resize'));
}
function requireChatTs(resume){
  if (!chatTsReady) {
    chatTsResume = resume;
    ensureChatTs().then(function(){
      if (chatTsResume !== resume) return;
      if (!chatTsHasKey || chatTsToken()) { chatTsResume = null; resume(); }
      else setChatTsVisible(true);
    }).catch(function(){
      if (chatTsResume === resume) { chatTsResume = null; fbToast('人机验证组件未加载，请重试'); }
    });
    return false;
  }
  if (chatTsHasKey && !chatTsToken()) {
    var alreadyWaiting = !!chatTsResume;
    chatTsResume = resume;
    setChatTsVisible(true);
    if (!alreadyWaiting) try { if (chatTsId !== null) window.turnstile.reset(chatTsId); } catch(e){}
    return false;
  }
  chatTsResume = null;
  return true;
}
async function send(){
  var text = $('input').value.trim();
  if (!text || sending || balancePauseTimer) return;
  if (imageBusy) { fbToast('正在处理图片，请稍候'); return; }
  // 先确认模型能处理附件。不要清掉草稿、消耗验证令牌或改为只发文字。
  if (pendingImage && curModel !== 'deepseek-v4-flash') { fbToast(proImageHint); return; }
  if (!requireChatTs(send)) return;
  cancelConvNavigation();
  var imgData = pendingImage;
  activeConv.submitting = {text:$('input').value,image:imgData};
  clearImage();
  var userContent = imgData
    ? [ { type:'text', text:text }, { type:'image_url', image_url:{ url:imgData } } ]
    : text;
  var msgTs = Date.now();
  var draft = { role:'user', content: userContent, t: msgTs };

  var userHtml = md(text);
  if (imgData) userHtml = '<img src="' + imgData + '" style="max-width:100%;border-radius:10px;margin-bottom:8px"><br>' + userHtml;
  addMsg('user', userHtml, msgTs);
  $('input').value = ''; $('input').style.height = 'auto';
  doSend({ draft:draft });
}
// Local only. Keep a refused prompt and its attachment together even when the
// composer already contains another draft. Unsaved chats get a local list entry.
function rememberDraft(owner, item, first){
  if (owner.deleted) return;
  if (!owner.id) owner.id = conversationId();
  convRecords.set(owner.id, owner);
  if (!owner.drafts) owner.drafts = [];
  if (first) owner.drafts.unshift(item);
  else owner.drafts.push(item);
  renderHistList();
}
function putDraft(item){
  $('input').value = item.text;
  $('input').dispatchEvent(new Event('input'));
  if (item.image) {
    pendingImage = item.image;
    $('imgPrevImg').src = pendingImage;
    $('imgPreview').style.display = 'block';
    $('imgBtn').classList.add('has');
  }
}
function showDraftQueue(){
  var count = activeConv.drafts?.length || 0;
  $('recoverDraft').hidden = !count;
  $('recoverDraft').textContent = '切换未发送草稿（' + count + '）';
}
function takeDraft(){
  if (imageBusy || !activeConv.drafts?.length) return;
  if ($('input').value || pendingImage)
    rememberDraft(activeConv,{text:$('input').value,image:pendingImage});
  clearImage();
  putDraft(activeConv.drafts.shift());
  showDraftQueue();
}
$('recoverDraft').onclick = takeDraft;
function switchComposer(prior,next){
  if ($('input').value || pendingImage)
    rememberDraft(prior,{text:$('input').value,image:pendingImage},true);
  clearImage();
  putDraft(next.drafts?.shift() || {text:''});
}
function restoreDraft(owner, draft){
  if (!draft || owner.deleted) return;
  var item = owner.submitting;
  owner.submitting = null;
  if (!item) return;
  if (activeConv === owner && !$('input').value && !pendingImage && !imageBusy) putDraft(item);
  else rememberDraft(owner,item);
  if (activeConv === owner) { renderMessages(); showDraftQueue(); }
}
// [DONE] 只表示模型输出完成。站点的费用回执可能随后到达，必须读到流结束。
async function readChatStream(stream, sameLogin, onData) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '', gotDone = false;
  function parseLine(line) {
    line = line.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') { gotDone = true; return; }
    let data;
    try { data = JSON.parse(payload); } catch { return; }
    if (data && typeof data === 'object') onData(data);
  }
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (!sameLogin()) {
        reader.cancel().catch(() => {});
        throw new DOMException('Session changed', 'AbortError');
      }
      if (done) break;
      buffer += decoder.decode(value, {stream:true});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) parseLine(line);
    }
    parseLine(buffer + decoder.decode());
    return gotDone;
  } finally {
    reader.releaseLock();
  }
}

function emptyReplyReason(error, finishReason, gotDone, usageToks, thinkText) {
  if (error) return error;
  const stats = usageToks ? '，已用 ' + usageToks + ' tokens' :
    (thinkText ? '，已思考 ' + thinkText.length + ' 字' : '');
  if (finishReason === 'length') return '思考达到长度上限' + stats + '，未生成正文';
  if (finishReason === 'content_filter') return '内容触发安全过滤，未生成回复';
  if (!gotDone) return '思考中途连接断开' + stats + '，未收到正文回复';
  return '模型未返回正文内容';
}

async function doSend(sendOpts){
  if (sending || balancePauseTimer) return;
  var owner = activeConv;
  var requestToken = authToken, session = loginEpoch;
  function sameLogin(){ return session === loginEpoch && authToken === requestToken; }
  sendOpts = sendOpts || null;
  // 保存实际发出请求时的模型。即使流式回复途中切换选择，也不改这条回复的标签。
  var reqModel = curModel;
  var reqEffortIdx = (sendOpts && typeof sendOpts.effortIdx === 'number') ? sendOpts.effortIdx : effortIdx;
  if (reqEffortIdx < 0 || reqEffortIdx >= EFFORTS.length) reqEffortIdx = effortIdx;
  var replacing = sendOpts && Number.isInteger(sendOpts.replaceIndex) && owner.messages[sendOpts.replaceIndex] === sendOpts.replaceMessage;
  var reqMessages = (replacing ? owner.messages.slice(0, sendOpts.replaceIndex) : owner.messages).slice(-30);
  if (sendOpts?.draft) reqMessages = reqMessages.concat(sendOpts.draft).slice(-30);
  const question = reqMessages[reqMessages.length - 1];
  if ((sendOpts?.replaceMessage && !replacing) || (sendOpts?.retryQuestion && question !== sendOpts.retryQuestion)) {
    fbToast('对话已有新内容，请重新选择要回答的问题');
    return;
  }
  if (reqModel === 'deepseek-v4-pro' && hasChatImage(question)) {
    fbToast('这条提问带有图片，请切回 Flash 再重新回答');
    return;
  }
  if (!requireChatTs(function(){ if (activeConv === owner && sameLogin()) doSend(sendOpts); })) return;
  if (sendOpts?.retryNode) sendOpts.retryNode.remove();
  // 与 Worker 一致，整个上下文里只要有实际图片，Flash 本轮便不推理。
  // 云端历史里的「[图片]」占位文字不算图片，不改变下次选中的档位。
  if (reqModel === 'deepseek-v4-flash' && reqEffortIdx && reqMessages.some(hasChatImage)) {
    reqEffortIdx = 0;
    fbToast('上下文含图片，本轮 Flash 已自动关闭推理');
  }
  function retryReply(extra){
    if (sending || activeConv !== owner || !sameLogin()) return;
    const options = Object.assign({retryQuestion:question, retryNode:aiDiv}, extra);
    if (replacing) {
      options.replaceIndex = sendOpts.replaceIndex;
      options.replaceMessage = sendOpts.replaceMessage;
    }
    doSend(options);
  }
  function retryButton(icon, label, options){
    const button = chatAction(icon, label, true);
    button.onclick = function(event){ event.stopPropagation(); retryReply(options); };
    return button;
  }
  if (sendOpts && sendOpts.resumeThink) {
    var tip = '\n\n【已完成的思考过程（直接基于以下结论输出最终正文或完整代码，不要重复长篇思考）】\n' + String(sendOpts.resumeThink).slice(-12000);
    reqMessages = reqMessages.map(function(m, idx){
      if (idx !== reqMessages.length - 1 || m.role !== 'user') return m;
      if (Array.isArray(m.content)) {
        return { role: m.role, content: m.content.concat([{ type: 'text', text: tip }]) };
      }
      return { role: m.role, content: String(m.content || '') + tip };
    });
  }
  var hint = document.querySelector('.hint');
  if (hint) hint.remove();
  sending = true;
  var usageToks = 0, genMs = 0, receipt = null, replyMessage = null;
  setChatWorkMode(reqEffortIdx > 0 ? 'thinking' : 'outputting');
  var btn = $('sendBtn'); btn.classList.add('stop'); btn.setAttribute('aria-label', '停止'); btn.setAttribute('title', '停止');
  var aiTs = Date.now();
  var aiDiv = addMsg('ai', '', aiTs, null, {model:reqModel});
  var waiting = document.createElement('span');
  waiting.className = 'reply-wait';
  waiting.setAttribute('role', 'status');
  waiting.textContent = reqEffortIdx > 0 ? '正在思考' : '正在生成';
  waiting.appendChild(document.createElement('i'));
  if (webOn) {
    var wb = document.createElement('div');
    wb.className = 'web-note';
    var searchStatus = document.createElement('span'), searchLog = [], checkedTime = false;
    wb.setAttribute('role','status');
    searchStatus.textContent = '正在判断是否需要联网';
    wb.append(chatGlyph('web'),searchStatus);
    aiDiv.appendChild(wb);
  }
  aiDiv.appendChild(waiting);
  scrollChatToEnd();
  var followReceipt = false;
  var thinkDiv = null, bodyDiv = null, bodyRenderer = null;
  var thinkText = '', bodyText = '', earlyAnswerThink = '';
  var renderFrame = null, thinkDirty = false, bodyDirty = false;
  var tGen0 = 0, liveRateTimer = null;
  function updateLiveRate(){
    if (!tGen0 || activeConv !== owner || !aiDiv.isConnected) return;
    var ms = genMs || (Date.now() - tGen0);
    if (usageToks && fmtTokRate(usageToks, ms)) { setDialogRate(usageToks, ms); return; }
    var chars = thinkText.length + bodyText.length;
    if (fmtTokRate(chars, ms)) setDialogRate(chars, ms, true);
  }
  function stopLiveRate(){
    if (liveRateTimer) { clearInterval(liveRateTimer); liveRateTimer = null; }
  }
  function toggleThinking(open){
    thinkDiv.classList.toggle('open',open);
    thinkDiv.querySelector('.think-toggle').setAttribute('aria-expanded',String(open));
    thinkDiv.querySelector('.think-body').hidden = !open;
  }
  function beginThinking(){
    thinkDiv = document.createElement('div');
    thinkDiv.className = 'think';
    thinkDiv.innerHTML = '<div class="think-head"><button type="button" class="think-toggle" aria-expanded="false"><span class="think-label">正在思考</span><span class="think-count"></span></button><button type="button" class="act-btn think-skip" hidden>直接作答</button></div><div class="think-body" hidden></div>';
    var toggle = thinkDiv.querySelector('.think-toggle');
    toggle.appendChild(chatGlyph('chevron'));
    toggle.onclick = function(){ toggleThinking(!thinkDiv.classList.contains('open')); };
    thinkDiv.querySelector('.think-skip').onclick = function(){
      if (!sending || bodyText || activeConv !== owner) return;
      earlyAnswerThink = thinkText || ' ';
      controller.abort();
    };
    aiDiv.appendChild(thinkDiv);
  }
  function finishThinking(label, expanded){
    thinkDiv.classList.add('done');
    thinkDiv.querySelector('.think-label').textContent = label;
    thinkDiv.querySelector('.think-body').textContent = thinkText;
    thinkDiv.querySelector('.think-skip').hidden = true;
    toggleThinking(expanded);
  }
  function updateThinkHead(){
    if (!thinkDiv || thinkDiv.classList.contains('done')) return;
    var label = bodyText ? '思考过程' : '正在思考';
    var title = thinkDiv.querySelector('.think-label');
    if (title.textContent !== label) title.textContent = label;
    var count = thinkDiv.querySelector('.think-count'), text = thinkText.length.toLocaleString('zh-CN') + ' 字';
    if (count.textContent !== text) count.textContent = text;
    thinkDiv.querySelector('.think-skip').hidden = !!bodyText || thinkText.length < 1500;
  }
  function renderReply(final){
    renderFrame = null;
    // 先判断是否在跟随最新回复。插入思考栏和光标后，空白高度也会改变滚动位置。
    var attached = activeConv === owner && aiDiv.isConnected;
    var follow = attached && chatNearEnd();
    if (waiting.isConnected && (thinkDirty || bodyDirty)) waiting.remove();
    if (thinkDirty) {
      if (!thinkDiv) beginThinking();
      thinkDiv.querySelector('.think-body').textContent = thinkText.slice(-2000);
      thinkDirty = false;
    }
    if (bodyDirty || (bodyRenderer && final === true)) {
      if (!bodyDiv) {
        bodyDiv = document.createElement('div');
        bodyDiv.className = 'msg-body';
        aiDiv.appendChild(bodyDiv);
        bodyRenderer = makeStreamingRenderer(bodyDiv);
      }
      bodyRenderer.render(bodyText, final === true);
      bodyDirty = false;
    }
    updateThinkHead();
    if (follow) scrollChatToEnd();
  }
  function flushReply(){
    // 先记住阅读位置，再收起思考过程、补上操作栏和用量。
    followReceipt = activeConv === owner && aiDiv.isConnected && chatNearEnd();
    waiting.remove();
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    if (thinkDirty || bodyDirty || bodyRenderer) renderReply(true);
    updateLiveRate();
  }
  // 正常结束、主动停止、传输中断都保留同一份正文、模型和已收到的用量。
  function recordReply(){
    if (replyMessage) return;
    replyMessage = {role:'assistant', content:bodyText, t:Date.now(), model:reqModel};
    if (usageToks && genMs) {
      replyMessage.toks = usageToks;
      replyMessage.ms = genMs;
      setMsgSpeed(aiDiv, usageToks, genMs, activeConv !== owner);
    }
    let index;
    if (replacing && owner.messages[sendOpts.replaceIndex] === sendOpts.replaceMessage) {
      index = sendOpts.replaceIndex;
      owner.messages[index] = replyMessage;
    } else {
      index = owner.messages.push(replyMessage) - 1;
    }
    if (activeConv === owner && !replacing && aiDiv.isConnected) attachActions(aiDiv, index);
  }
  var balanceDenied = false;
  var controller = aborter = new AbortController();
  controller.signal.addEventListener('abort',stopLiveRate,{once:true});
  try {
    var tsToken = chatTsToken();
    var requestedWeb = webOn;
    var sample = startBalanceSample();
    var resp = await fetch('/api/chat', {
      method:'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        model: reqModel, messages: reqMessages.map(function(m){ return {role:m.role, content:m.content}; }),
        turnstile: tsToken, websearch: requestedWeb, effort: EFFORTS[reqEffortIdx].k
      }),
      signal: controller.signal,
    });
    if (!sameLogin()) throw new DOMException('Session changed','AbortError');
    if (!resp.ok) {
      var ej = await resp.json().catch(function(){ return {}; });
      if (resp.status === 401) { if (sameLogin()) showLogin(); throw new Error('请先登录'); }
      if (ej.code === 'weekly_balance_exhausted' || ej.code === 'weekly_balance_changed' || ej.code === 'weekly_balance_unavailable') {
        balanceDenied = true;
        if (sameLogin()) {
          if (!updateChatPause(ej, sample)) fbToast(ej.error || '请重试');
          restoreDraft(owner, sendOpts && sendOpts.draft);
        }
      }
      throw new Error(ej.error || ('请求失败(' + resp.status + ')'));
    }
    if (reqEffortIdx > 0) owner.think = EFFORTS[reqEffortIdx].n;
    if (requestedWeb) owner.web = true;
    // Save the prompt only after admission. A refused draft never enters cloud history.
    if (sendOpts?.draft && sameLogin() && !owner.deleted) {
      owner.submitting = null;
      owner.messages.push(sendOpts.draft);
      saveHistory(owner);
    }
    var sseError = '', finishReason = '';
    tGen0 = Date.now();
    liveRateTimer = setInterval(updateLiveRate, 400);
    function appendRetryNote(msgText, retryOpts){
      var note = document.createElement('div');
      note.className = 'retry-note';
      var sp = document.createElement('span');
      sp.append(chatGlyph('warning'),msgText);
      note.appendChild(sp);
      if (retryOpts) {
        var acts = document.createElement('div');
        acts.className = 'retry-actions';
        if (retryOpts.resumeThink) {
          acts.appendChild(retryButton('forward', '按思路直接答', {effortIdx:0, resumeThink:retryOpts.resumeThink}));
        }
        if (typeof retryOpts.lowerEffortIdx === 'number') {
          var lower = retryOpts.lowerEffortIdx;
          acts.appendChild(retryButton('retry', '用「' + EFFORTS[lower].n + '」档重试', {effortIdx:lower}));
        }
        acts.appendChild(retryButton('retry', '重试'));
        note.appendChild(acts);
      }
      aiDiv.appendChild(note);
    }
    aiDiv.classList.add('cursor');
    const gotDone = await readChatStream(resp.body, sameLogin, function(data) {
      if (data.error) {
        sseError = typeof data.error === 'string' ? data.error : data.error.message || JSON.stringify(data.error);
      }
      if (wb && data.cola_search) {
        const {state,query,attempted,success} = data.cola_search;
        const topic = String(query || '').slice(0,128);
        wb.hidden = false;
        if (state === 'time') {
          checkedTime = true;
          searchStatus.textContent = '已核对北京时间';
        } else if (state === 'web_search' || state === 'get_weather') {
          searchStatus.textContent = '正在查询（' + attempted + '/3） ' + topic;
        } else if (['found','empty','failed'].includes(state)) {
          const label = {found:'正在整理资料',empty:'未找到相关资料',failed:'查询失败'}[state];
          searchStatus.textContent = label + ' · ' + topic;
          searchLog.push(topic + (state === 'found' ? '' : '（' + label + '）'));
        } else if (state === 'complete') {
          if (searchLog.length) {
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = success ? '已联网查询 ' + success + ' 次' : '联网查询未成功';
            const list = document.createElement('ol');
            for (const text of searchLog) {
              const item = document.createElement('li');
              item.textContent = text;
              list.appendChild(item);
            }
            details.append(summary,list);
            wb.removeAttribute('role');
            searchStatus.replaceWith(details);
          } else if (!checkedTime) wb.hidden = true;
        }
      }
      if (wb && (data.error || (data.choices?.[0]?.delta?.content && !searchLog.length && !checkedTime))) wb.hidden = true;
      if (validChatReceipt(data.cola_receipt)) receipt = data.cola_receipt;
      const tokens = Number(data.usage?.completion_tokens);
      if (Number.isFinite(tokens) && tokens > 0) usageToks = tokens;
      const choice = data.choices?.[0];
      if (choice?.finish_reason) finishReason = String(choice.finish_reason);
      const delta = choice?.delta;
      if (delta?.reasoning_content) {
        thinkText += delta.reasoning_content;
        thinkDirty = true;
      }
      if (delta?.content) {
        bodyText += delta.content;
        bodyDirty = true;
        if (activeConv === owner && chatWorkMode === 'thinking' && /\S/.test(delta.content)) setChatWorkMode('outputting');
      }
      if ((thinkDirty || bodyDirty) && renderFrame === null) renderFrame = requestAnimationFrame(function(){ renderReply(false); });
    });
    if (!sameLogin()) { stopLiveRate(); return; }
    genMs = Date.now() - tGen0;
    stopLiveRate();
    flushReply();
    aiDiv.classList.remove('cursor');
    if (!bodyText.trim()) {
      var reason = emptyReplyReason(sseError, finishReason, gotDone, usageToks, thinkText);
      if (thinkDiv) {
        finishThinking('思考过程（已中断）', true);
        var rOpts = { resumeThink: thinkText || '' };
        if (reqEffortIdx > 0) rOpts.lowerEffortIdx = reqEffortIdx - 1;
        appendRetryNote(reason, rOpts);
      } else {
        aiDiv.remove();
        if (activeConv === owner) showErr(reason);
      }
    } else {
      if (thinkDiv) {
        finishThinking('思考过程', false);
      }
      if (sseError) appendRetryNote('生成中途异常：' + sseError, false);
      else if (finishReason === 'length') appendRetryNote('回复达到长度上限，内容可能未完整输出', false);
      else if (!gotDone && !finishReason) appendRetryNote('连接中断，已保留部分回复', false);
      recordReply();
    }
  } catch(e) {
    if (!sameLogin()) { stopLiveRate(); return; }
    if (tGen0) genMs = Date.now() - tGen0;
    stopLiveRate();
    flushReply();
    aiDiv.classList.remove('cursor');
    if (sendOpts?.draft && owner.submitting && sameLogin()) {
      restoreDraft(owner, sendOpts.draft);
      balanceDenied = true;
      if (e.name !== 'AbortError' && activeConv === owner) fbToast(e.message || '请求失败');
    }
    if (balanceDenied) {
      aiDiv.remove();
    } else if (e.name === 'AbortError') {
      if (earlyAnswerThink) {
        aiDiv.remove();
      } else if (bodyText && bodyText.trim()) {
        if (thinkDiv) {
          finishThinking('思考过程', false);
        }
        recordReply();
      } else if (thinkDiv) {
        finishThinking('思考过程（已停止）', false);
      } else {
        aiDiv.remove();
      }
    } else {
      if (bodyText && bodyText.trim()) {
        if (thinkDiv) finishThinking('思考过程',false);
        recordReply();
        if (activeConv === owner) showErr('连接中断（已保留部分回复）：' + (e.message || '请求失败'));
      } else if (thinkDiv) {
        finishThinking('思考过程（连接中断）', true);
        var errNote = document.createElement('div');
        errNote.className = 'retry-note';
        var errLine = document.createElement('span');
        errLine.append(chatGlyph('warning'),'连接中断：' + (e.message || '请求失败'));
        errNote.appendChild(errLine);
        errNote.appendChild(retryButton('retry', '重试'));
        aiDiv.appendChild(errNote);
      } else {
        aiDiv.remove();
        if (activeConv === owner) showErr(e.message || '请求失败');
      }
    }
  }
  if (replyMessage) {
    if (receipt) replyMessage.receipt = receipt;
    addMsgReceipt(aiDiv, receipt);
    if (activeConv === owner && (replacing || !aiDiv.isConnected)) renderMessages();
    else if (followReceipt) scrollChatToEnd();
  } else if (followReceipt && aiDiv.isConnected) {
    scrollChatToEnd();
  }
  sending = false;
  setChatWorkMode('idle');
  btn.classList.remove('stop'); btn.setAttribute('aria-label', '发送'); btn.setAttribute('title', '发送');
  aborter = null;
  try { if (chatTsId !== null && window.turnstile) window.turnstile.reset(chatTsId); } catch(e){}
  if (chatTsHasKey) setChatTsVisible(false);
  chatTsResume = null;
  btn.disabled = !!balancePauseTimer;
  if (!balanceDenied && !owner.deleted && sameLogin()) saveHistory(owner, activeConv !== owner);
  if (!balanceDenied && sameLogin()) refreshUserBalance();
  if (activeConv !== owner) refreshDialogRate();
  var pet = window.__dshClosurePet;
  // 在小屏上直接高亮本条回复的用量，避免重复的气泡遮住操作栏。
  var hasRoomForBubble = !replyMessage || window.innerWidth >= 1440;
  if (receipt && hasRoomForBubble && activeConv === owner && authToken && pet && pet.phase === 'running' && typeof pet.showBubble === 'function') {
    pet.showBubble('本次消耗额度 ' + formatReceiptCost(receipt), 5000);
  }
  if (earlyAnswerThink) {
    setTimeout(function(){ retryReply({effortIdx:0, resumeThink:earlyAnswerThink}); }, 0);
  }
}
