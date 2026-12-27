/* 聊天与附件协议与各解析站的 pet-chat.js 共用。 */
(function () {
  'use strict';
  const MEMBER_KEY = 'cl_chat_sess_deepseek_v1';
  const GUEST_KEY = 'cl_chat_guest_deepseek_v1';
  function mount() {
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<div id="clPetWrap">' +
        '<div class="cl-prompt" id="clPetPrompt" role="dialog" aria-label="可露希尔提示" hidden>' +
          '<div class="cl-prompt-top"><span class="cl-prompt-name">可露希尔 · 工程部</span><button type="button" class="cl-prompt-x" id="clPromptClose" aria-label="收起提示">×</button></div>' +
          '<p class="cl-prompt-text" id="clPromptText">博士，遇到什么问题了吗？</p>' +
          '<div class="cl-prompt-foot">' +
            '<span class="cl-online-tag" id="clPromptOnline"><i aria-hidden="true"></i><span>检测状态…</span></span>' +
            '<button type="button" class="cl-prompt-cta" id="clOpenChatBtn">在线反馈</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<dialog id="clChatWrap" aria-labelledby="clChatTitle">' +
        '<div class="cl-backdrop" id="clChatBackdrop"></div>' +
        '<div class="cl-sheet">' +
          '<div class="cl-chat-head">' +
            '<div class="cl-chat-head-info">' +
              '<div class="cl-chat-titles"><h3 id="clChatTitle">在线反馈</h3><span id="clGuestBadge" hidden>游客</span></div>' +
              '<div class="cl-chat-head-sub"><span class="cl-online-tag" id="clChatOnlineTag"><i aria-hidden="true"></i><span>正在连线…</span></span></div>' +
            '</div>' +
            '<button type="button" class="cl-chat-x" id="clChatCloseBtn" aria-label="关闭对话"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>' +
          '</div>' +
          '<div class="cl-chat-msgs" id="clChatMsgs" aria-live="polite"></div>' +
          '<div class="cl-chat-pick" id="clChatPick" hidden><img id="clPickImg" alt="待发附件"><span id="clPickName"></span><button type="button" id="clPickClear">移除</button></div>' +
          '<div class="cl-chat-ts" id="clChatTsWrap" hidden>' +
            '<div class="cl-chat-ts-tip" id="clChatTsTip">发送前请完成人机验证</div>' +
            '<div class="cl-chat-ts-box" id="clChatTsBox"></div>' +
          '</div>' +
          '<form class="cl-compose" id="clChatForm" novalidate>' +
            '<button type="button" class="cl-img-btn" id="clImgBtn" aria-label="发送图片或视频" title="发送图片或视频（支持直接粘贴截图）"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></button>' +
            '<input type="file" id="clImgInput" accept="image/png,image/jpeg,image/gif,image/webp,image/heic,image/heif,image/avif,image/bmp,video/mp4,video/quicktime,video/webm,video/ogg,video/x-matroska,video/x-m4v,video/3gpp" hidden>' +
            '<textarea id="clChatInput" aria-label="消息内容" rows="1" maxlength="2000" placeholder="请输入反馈的问题......"></textarea>' +
            '<button type="submit" id="clChatSendBtn">发送</button>' +
          '</form>' +
        '</div>' +
        '<div id="clImgZoom"><button type="button" id="clImgZoomClose" aria-label="关闭大图">×</button><img id="clImgZoomPic" alt="大图预览"></div>' +
        '<div id="clToast" role="status"></div>' +
      '</dialog>';

    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    var $c = function (id) { return document.getElementById(id); };
    var petWrap = $c('clPetWrap');
    var promptBox = $c('clPetPrompt');
    var promptText = $c('clPromptText');
    var promptOnline = $c('clPromptOnline');
    var login = $c('loginWrap');
    var entryChat = $c('entryChat');
    var chatWrap = $c('clChatWrap');
    var chatOnlineTag = $c('clChatOnlineTag');
    var chatMsgs = $c('clChatMsgs');
    var chatInput = $c('clChatInput');
    var chatSendBtn = $c('clChatSendBtn');
    var chatPick = $c('clChatPick');
    var chatPickImg = $c('clPickImg');
    var chatPickName = $c('clPickName');
    var chatTsWrap = $c('clChatTsWrap');
    var chatTsTip = $c('clChatTsTip');
    var chatTsBox = $c('clChatTsBox');
    var imgZoom = $c('clImgZoom');
    var imgZoomPic = $c('clImgZoomPic');
    var toastEl = $c('clToast');

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.style.display = 'block';
      clearTimeout(toastEl._t);
      toastEl._t = setTimeout(function () { toastEl.style.display = 'none'; }, 3000);
    }

    // Keep the two inboxes separate even if a tab signs in or out during a request.
    function readSession(key) {
      try {
        var raw = JSON.parse(localStorage.getItem(key) || 'null');
        if (raw && typeof raw.sessionId === 'string' && typeof raw.token === 'string' &&
            raw.sessionId.startsWith('ch_guest_') === (key === GUEST_KEY)) return raw;
      } catch {}
      return null;
    }

    var profile, sess;
    var chatOpen = false;
    var humanRequired = true;
    var humanVerified = false;
    var lastMsgId = 0;
    var renderedIds = {};
    var pollTimer = null;
    var statusTimer = null;
    var sending = false;
    var pickFile = null;
    var pickUrl = '';

    /* ---------- Cloudflare Turnstile 人机验证（发消息前） ---------- */
    var tsWid = null;
    var tsToken = '';
    var tsWaiters = [];

    function flushTsWaiters(ok, val) {
      var list = tsWaiters;
      tsWaiters = [];
      list.forEach(function (pair) { ok ? pair[0](val) : pair[1](val); });
    }

    // index owns the shared SDK/key promises; resolve lazily so deferred bundles may load first.
    function captchaLoader() {
      var api = window.colaTurnstile;
      if (!api) throw new Error('验证组件暂不可用，请刷新重试');
      return api;
    }

    function hideTurnstileBox() {
      chatTsWrap.hidden = true;
    }

    function ensureTurnstileWidget() {
      var owner = profile;
      return Promise.resolve().then(function () { return captchaLoader().getSiteKey(); }).then(function (key) {
        if (!key || owner !== profile || !chatOpen) return '';
        chatTsWrap.hidden = false;
        return captchaLoader().load().then(function () {
          if (owner !== profile || !chatOpen) return '';
          if (tsWid === null) {
            tsToken = '';
            chatTsTip.textContent = '发送前请完成人机验证';
            tsWid = window.turnstile.render(chatTsBox, {
              sitekey: key,
              size: chatTsBox.clientWidth < 300 ? 'compact' : 'normal',
              theme: profile.guest ? 'dark' : 'light',
              language: 'zh-cn',
              callback: function (t) {
                if (owner !== profile) return;
                tsToken = t || '';
                chatTsTip.textContent = '人机验证已通过，可以发送消息';
                flushTsWaiters(true, tsToken);
              },
              'error-callback': function () {
                if (owner !== profile) return;
                tsToken = '';
                chatTsTip.textContent = '人机验证出错，请点下方重试';
                flushTsWaiters(false, new Error('人机验证未通过，请重新勾选后再发'));
                return true;
              },
              'expired-callback': function () {
                if (owner !== profile) return;
                tsToken = '';
                chatTsTip.textContent = '验证已过期，请重新完成人机验证';
                try { window.turnstile.reset(tsWid); } catch (e) {}
              },
            });
          }
          return key;
        });
      });
    }

    function resetTurnstileWidget() {
      tsToken = '';
      if (tsWid !== null && window.turnstile) {
        try { window.turnstile.reset(tsWid); } catch (e) {}
      }
    }

    function getTurnstileToken() {
      var owner = profile;
      return ensureTurnstileWidget().then(function (key) {
        if (owner !== profile || !chatOpen) throw new Error('反馈已关闭');
        if (!key) return '';
        var cur = tsToken;
        if (!cur && tsWid !== null && window.turnstile) {
          try { cur = window.turnstile.getResponse(tsWid) || ''; } catch (e) {}
        }
        if (cur) return cur;
        return new Promise(function (resolve, reject) {
          var pair = [
            function (v) { clearTimeout(timer); resolve(v); },
            function (err) { clearTimeout(timer); reject(err); },
          ];
          tsWaiters.push(pair);
          var timer = setTimeout(function () {
            tsWaiters = tsWaiters.filter(function (item) { return item !== pair; });
            pair[1](new Error('请先完成输入框上方的人机验证后再发送'));
          }, 90000);
        });
      });
    }

    function saveSess(s, owner = profile) {
      if (owner === profile) sess = s;
      try {
        if (s) localStorage.setItem(owner.key, JSON.stringify(s));
        else localStorage.removeItem(owner.key);
      } catch {}
    }

    function markUnread(unread) {
      entryChat.toggleAttribute('data-unread', unread);
      entryChat.setAttribute('aria-label', unread ? '在线对话，有站长回复' : '在线对话');
    }

    function clearTranscript() {
      chatMsgs.textContent = '';
      lastMsgId = 0;
      renderedIds = {};
      markUnread(false);
    }

    function discardSession() {
      saveSess(null);
      clearTranscript();
      humanVerified = !humanRequired;
      if (chatOpen) addWelcome();
    }

    function syncProfile() {
      var guest = !!login.open;
      if (profile && profile.guest === guest) return;
      if (profile) {
        if (chatOpen) closeChat();
        hidePrompt();
        clearTimeout(statusTimer);
        clearTimeout(toastEl._t);
        toastEl.style.display = 'none';
        chatInput.value = '';
        clearPick();
        clearTranscript();
        sending = false;
        chatSendBtn.disabled = false;
        chatSendBtn.textContent = '发送';
        if (tsWid !== null) {
          try { window.turnstile?.remove?.(tsWid); } catch {}
          chatTsBox.textContent = '';
        }
        tsWid = null;
        tsToken = '';
        hideTurnstileBox();
        humanRequired = true;
        humanVerified = false;
      }
      profile = { guest, key: guest ? GUEST_KEY : MEMBER_KEY };
      sess = readSession(profile.key);
      chatWrap.classList.toggle('is-guest', guest);
      $c('clChatTitle').textContent = guest ? '在线对话' : '在线反馈';
      $c('clGuestBadge').hidden = !guest;
      chatInput.placeholder = guest ? '输入消息，或粘贴截图' : '请输入反馈的问题......';
      markUnread(false);
    }

    function formatLastSeen(minutes) {
      if (minutes < 1) return '站长刚刚在线';
      if (minutes < 60) return '站长 ' + minutes + ' 分钟前在线';
      if (minutes < 1440) return '站长 ' + Math.floor(minutes / 60) + ' 小时前在线';
      return '站长 ' + Math.floor(minutes / 1440) + ' 天前在线';
    }

    function paintOnline(status) {
      var on = !!status.adminOnline;
      var minutes = status.adminLastSeenMinutesAgo;
      var label = '站长暂离 · 留言后上线必回';
      if (on) label = '站长在线 · 可实时回复';
      else if (Number.isFinite(minutes) && minutes >= 0) label = formatLastSeen(minutes);
      [promptOnline, chatOnlineTag].forEach(function (el) {
        if (!el) return;
        el.classList.toggle('on', on);
        var sp = el.querySelector('span');
        if (sp && sp.textContent !== label) sp.textContent = label;
      });
    }

    function fmtChatTime(ms) {
      if (!ms) return '';
      try {
        var d = new Date(ms);
        var p = function (n) { return n < 10 ? '0' + n : String(n); };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
      } catch (e) { return ''; }
    }

    function addWelcome() {
      if (chatMsgs.querySelector('.is-sys')) return;
      var row = document.createElement('div');
      row.className = 'cl-msg is-sys';
      var bub = document.createElement('div');
      bub.className = 'cl-bub';
      bub.textContent = profile.guest
        ? '你好，我是可露希尔。登录或注册遇到问题，可以直接给站长留言。用这个浏览器再打开对话，就能看到回复。'
        : '博士好！我是可露希尔。使用聊天站时遇到问题，直接发文字或截图就行——站长在线时会实时回复你，暂离时也会保存为留言，回头上线就能看到回复！';
      row.appendChild(bub);
      chatMsgs.appendChild(row);
    }

    // 不再在图片/视频 URL 中拼接明文 token，由服务端下发的 HttpOnly 同源 Cookie 鉴权
    function fileUrl(attKey) {
      if (!sess || !attKey) return '';
      return '/api/chat/file?key=' + encodeURIComponent(attKey) + '&sid=' + encodeURIComponent(sess.sessionId);
    }

    function appendMsg(m) {
      if (renderedIds[m.id]) return false;
      renderedIds[m.id] = 1;
      if (m.id > lastMsgId) lastMsgId = m.id;
      var isAdmin = m.sender === 'admin';
      var row = document.createElement('div');
      row.className = 'cl-msg ' + (isAdmin ? 'is-admin' : 'is-user');
      var bub = document.createElement('div');
      bub.className = 'cl-bub';
      if (m.body) {
        var t = document.createElement('div');
        t.textContent = m.body;
        bub.appendChild(t);
      }
      if (m.attKey) {
        var src = fileUrl(m.attKey);
        if (/^video\//i.test(m.attType || '')) {
          var vid = document.createElement('video');
          vid.className = 'cl-c-vid';
          vid.src = src;
          vid.controls = true;
          vid.preload = 'metadata';
          vid.setAttribute('playsinline', '');
          bub.appendChild(vid);
        } else {
          var img = document.createElement('img');
          img.className = 'cl-c-img';
          img.src = src;
          img.alt = m.attName || '截图';
          img.loading = 'lazy';
          img.addEventListener('click', function () {
            imgZoomPic.src = src;
            imgZoom.classList.add('show');
          });
          bub.appendChild(img);
        }
      }
      row.appendChild(bub);
      var meta = document.createElement('div');
      meta.className = 'cl-c-meta';
      meta.textContent = (isAdmin ? '站长' : profile.guest ? '游客' : '我') + (m.createdAt ? ' · ' + fmtChatTime(m.createdAt) : '');
      row.appendChild(meta);
      chatMsgs.appendChild(row);
      return true;
    }

    function scrollBottom(force) {
      var near = chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 120;
      if (force || near) chatMsgs.scrollTop = chatMsgs.scrollHeight;
    }

    function clearPick() {
      if (pickUrl) { try { URL.revokeObjectURL(pickUrl); } catch (e) {} }
      pickFile = null;
      pickUrl = '';
      $c('clImgInput').value = '';
      chatPick.hidden = true;
      chatPickName.textContent = '';
      chatPickImg.removeAttribute('src');
    }

    function setPick(file) {
      if (!file) return;
      var t = String(file.type || '').toLowerCase().split(';')[0].trim();
      var isImg = /^image\/(png|jpe?g|pjpeg|gif|webp|heic|heif|avif|bmp)$/.test(t);
      var isVid = /^video\/(mp4|quicktime|webm|ogg|x-matroska|x-m4v|3gpp2?)$/.test(t);
      if (!isImg && !isVid) { showToast('只支持发送常见格式的图片和视频'); return; }
      if (file.size > 20 * 1024 * 1024) { showToast('单个文件不能超过 20MB'); return; }
      clearPick();
      pickFile = file;
      pickUrl = URL.createObjectURL(file);
      chatPickImg.hidden = isVid;
      if (!isVid) chatPickImg.src = pickUrl;
      chatPickName.textContent = (file.name || (isVid ? '视频' : '截图')) + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)';
      chatPick.hidden = false;
    }

    async function refreshStatus(announce) {
      var owner = profile, requested = sess;
      try {
        var u = '/api/chat/status' + (sess ? '?sessionId=' + encodeURIComponent(sess.sessionId) : '');
        var hdr = sess ? { 'X-Chat-Token': sess.token } : {};
        var r = await fetch(u, { headers: hdr, cache: 'no-store', credentials: 'same-origin' });
        var j = await r.json().catch(function () { return null; });
        if (owner !== profile || requested !== sess || !j || !j.ok) return;
        paintOnline(j);
        if (typeof j.humanRequired === 'boolean') humanRequired = j.humanRequired;
        if (typeof j.humanVerified === 'boolean') humanVerified = j.humanVerified;
        if (chatOpen) {
          if (humanRequired && !humanVerified) ensureTurnstileWidget().catch(function () {});
          else hideTurnstileBox();
        }
        if (sess && j.exists === false) {
          discardSession(); return;
        }
        var unread = Number(j.unreadUser) || 0;
        if (profile.guest) markUnread(!chatOpen && unread > 0);
        else if (unread > 0 && !chatOpen && announce) {
          invite('博士，站长回复你啦！快点开看看～');
        }
      } catch (e) {}
    }

    async function pollMessages(initial) {
      if (!sess) { await refreshStatus(false); return; }
      var owner = profile, requested = sess;
      try {
        var r = await fetch('/api/chat/messages?sessionId=' + encodeURIComponent(sess.sessionId) + '&afterId=' + lastMsgId, {
          headers: { 'X-Chat-Token': sess.token },
          cache: 'no-store',
          credentials: 'same-origin',
        });
        var j = await r.json().catch(function () { return null; });
        if (owner !== profile || requested !== sess) return;
        if (!j || !j.ok) {
          if (r.status === 403) { discardSession(); }
          return;
        }
        paintOnline(j);
        if (j.exists === false) { discardSession(); return; }
        var added = false;
        (j.messages || []).forEach(function (m) {
          if (appendMsg(m)) added = true;
        });
        if (added) {
          scrollBottom(initial);
        }
      } catch (e) {}
    }

    function startChatPoll() {
      clearTimeout(pollTimer);
      if (!chatOpen || document.hidden) return;
      pollTimer = setTimeout(async function () {
        if (chatOpen && !document.hidden) await pollMessages(false);
        startChatPoll();
      }, sess ? 2500 : 25000);
    }

    // A software keyboard can shrink only the visual viewport, leaving 100dvh unchanged.
    var viewport = window.visualViewport;
    function fitChat() {
      if (!viewport) return;
      chatWrap.style.top = viewport.offsetTop + 'px';
      chatWrap.style.height = viewport.height + 'px';
      chatWrap.classList.toggle('is-short', viewport.height <= 470);
    }

    function openChat() {
      if (chatOpen) return;
      hidePrompt();
      chatOpen = true;
      clearTimeout(statusTimer);
      markUnread(false);
      addWelcome();
      fitChat();
      viewport?.addEventListener('resize', fitChat);
      viewport?.addEventListener('scroll', fitChat);
      chatWrap.showModal();
      if (profile.guest) window.colaWelcome?.refreshMotion();
      refreshStatus(false);
      if (sess) pollMessages(true);
      if (humanRequired && !humanVerified) ensureTurnstileWidget().catch(function () {});
      startChatPoll();
      chatInput.focus({ preventScroll: true });
    }

    function closeChat() {
      if (!chatOpen) return;
      chatOpen = false;
      flushTsWaiters(false, new Error('反馈已关闭'));
      clearTimeout(pollTimer);
      imgZoom.classList.remove('show');
      imgZoomPic.removeAttribute('src');
      viewport?.removeEventListener('resize', fitChat);
      viewport?.removeEventListener('scroll', fitChat);
      chatWrap.close();
      if (profile.guest) window.colaWelcome?.refreshMotion();
      startStatusPoll();
      var trigger = profile.guest ? entryChat : $c('dsh-closure-pet-hit');
      trigger?.focus({ preventScroll: true });
    }

    async function sendMsg() {
      if (!chatOpen || sending) return;
      var owner = profile;
      var text = chatInput.value.trim();
      if (!text && !pickFile) { chatInput.focus(); return; }
      sending = true;
      chatSendBtn.disabled = true;
      var usedTs = false;
      try {
        var turnstileToken = '';
        if (humanRequired && !humanVerified) {
          chatSendBtn.textContent = '验证中…';
          try {
            turnstileToken = await getTurnstileToken();
            usedTs = !!turnstileToken;
          } catch (ve) {
            if (owner === profile && chatOpen) showToast((ve && ve.message) || '请先完成人机验证后再发送');
            return;
          }
        }
        if (!chatOpen || owner !== profile) return;
        chatSendBtn.textContent = '发送中…';
        var headers = owner.guest ? { 'X-Chat-Entry': 'welcome' } : {};
        if (sess) headers['X-Chat-Token'] = sess.token;
        if (turnstileToken) headers['X-Turnstile-Token'] = turnstileToken;
        var dev = getDeviceId();
        var init = { method: 'POST', headers: headers, credentials: 'same-origin' };
        if (pickFile) {
          var fd = new FormData();
          if (sess) { fd.append('sessionId', sess.sessionId); fd.append('token', sess.token); }
          fd.append('body', text);
          fd.append('page', location.href);
          if (dev) fd.append('deviceId', dev);
          if (turnstileToken) fd.append('cf-turnstile-response', turnstileToken);
          fd.append('image', pickFile, pickFile.name || 'file');
          init.body = fd;
        } else {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify({
            sessionId: sess ? sess.sessionId : '',
            token: sess ? sess.token : '',
            body: text,
            page: location.href,
            deviceId: dev,
            turnstile: turnstileToken,
          });
        }
        var r = await fetch('/api/chat/send', init);
        var j = await r.json().catch(function () { return null; });
        if (j?.ok && j.sessionId && j.token) saveSess({ sessionId: j.sessionId, token: j.token }, owner);
        if (owner !== profile) return;
        if (usedTs) resetTurnstileWidget();
        if (!j || !j.ok) {
          if (j && (j.code === 'HUMAN_REQUIRED' || j.code === 'HUMAN_FAILED')) {
            humanVerified = false;
            ensureTurnstileWidget().then(function () { resetTurnstileWidget(); }).catch(function () {});
          }
          showToast('发送失败：' + ((j && j.error) || ('HTTP ' + r.status)));
          return;
        }
        if (j.sessionId && j.token) {
          if (chatOpen) startChatPoll();
          else startStatusPoll();
        }
        if (j.humanVerified) { humanVerified = true; hideTurnstileBox(); }
        paintOnline(j);
        chatInput.value = '';
        clearPick();
        if (j.message) { appendMsg(j.message); scrollBottom(true); }
      } catch (e) {
        if (owner !== profile) return;
        if (usedTs) resetTurnstileWidget();
        showToast('网络错误，请稍后重试');
      } finally {
        if (owner === profile) {
          sending = false;
          chatSendBtn.disabled = false;
          chatSendBtn.textContent = '发送';
        }
      }
    }

    $c('clPromptClose').onclick = function () { hidePrompt(); };
    $c('clOpenChatBtn').onclick = function () { if (!profile.guest) openChat(); };
    entryChat.onclick = function () { if (profile.guest && !entryChat.hidden) openChat(); };
    chatWrap.addEventListener('cancel', function (e) {
      e.preventDefault();
      if (imgZoom.classList.contains('show')) imgZoom.classList.remove('show');
      else closeChat();
    });
    $c('clChatBackdrop').onclick = closeChat;
    $c('clChatCloseBtn').onclick = closeChat;
    $c('clImgZoomClose').onclick = function () { imgZoom.classList.remove('show'); };
    imgZoom.addEventListener('click', function (e) { if (e.target === imgZoom) imgZoom.classList.remove('show'); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !chatOpen) hidePrompt();
    });
    $c('clChatForm').addEventListener('submit', function (e) { e.preventDefault(); sendMsg(); });
    chatInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.innerWidth >= 720) { e.preventDefault(); sendMsg(); }
    });
    chatInput.addEventListener('paste', function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) { setPick(f); e.preventDefault(); break; }
        }
      }
    });
    $c('clImgBtn').onclick = function () { $c('clImgInput').click(); };
    $c('clImgInput').onchange = function () { if ($c('clImgInput').files && $c('clImgInput').files[0]) setPick($c('clImgInput').files[0]); };
    $c('clPickClear').onclick = clearPick;

    var followRaf = 0;
    var followObserver = null, transitionUntil = 0;
    function schedulePlace() {
      if (followRaf || promptBox.hidden || document.hidden) return;
      followRaf = requestAnimationFrame(function () {
        followRaf = 0;
        if (promptBox.hidden) return;
        placePrompt();
        if (transitionUntil > performance.now()) schedulePlace();
      });
    }
    function setPromptOpen(open) {
      document.body.classList.toggle('cl-pet-feedback-open', open);
      if (followObserver) { followObserver.disconnect(); followObserver = null; }
      if (!open) {
        if (followRaf) cancelAnimationFrame(followRaf);
        followRaf = transitionUntil = 0;
        return;
      }
      var api = window.__dshClosurePet;
      if (api && api.hideBubble) api.hideBubble();
      var pet = $c('dsh-closure-pet');
      if (window.ResizeObserver) {
        followObserver = new ResizeObserver(schedulePlace);
        followObserver.observe(promptBox);
        if (pet) followObserver.observe(pet);
      }
      schedulePlace();
    }
    function hidePrompt() {
      if (promptBox.hidden) return;
      promptBox.hidden = true;
      setPromptOpen(false);
      clearTimeout(inviteTimer);
      window.__dshPetBubbleMuteUntil = 0;
    }
    function placePrompt() {
      var pet = document.getElementById('dsh-closure-pet');
      if (!pet || promptBox.hidden) return;
      var rect = pet.getBoundingClientRect();
      var width = promptBox.offsetWidth, height = promptBox.offsetHeight;
      var left = rect.left + rect.width / 2 - width / 2;
      var below = rect.top < height + 16;
      petWrap.classList.toggle('below', below);
      petWrap.style.left = Math.max(8, Math.min(innerWidth - width - 8, left)) + 'px';
      petWrap.style.top = Math.max(8, Math.min(innerHeight - height - 8, below ? rect.bottom + 6 : rect.top - height - 6)) + 'px';
    }
    var inviteTimer;
    function invite(text) {
      if (chatOpen) return;
      promptText.textContent = text;
      promptBox.hidden = false;
      setPromptOpen(true);
      var action = $c('clOpenChatBtn');
      action.style.visibility = 'hidden';
      clearTimeout(inviteTimer);
      inviteTimer = setTimeout(function () {
        action.style.visibility = 'visible';
        if (document.activeElement && document.activeElement.id === 'dsh-closure-pet-hit') action.focus();
      }, 420);
    }
    window.addEventListener('cola-pet-feedback', function () {
      if (profile.guest) return;
      invite('博士，遇到什么问题了吗？要我帮你联系站长吗？');
      refreshStatus(false);
      startStatusPoll();
    });
    window.addEventListener('cola-pet-position', schedulePlace);
    window.addEventListener('resize', schedulePlace);
    window.addEventListener('scroll', schedulePlace, {capture:true, passive:true});
    if (window.visualViewport) window.visualViewport.addEventListener('resize', schedulePlace);
    // CSS snapping can continue for .22 s after pointerup; follow only that transition.
    document.addEventListener('transitionrun', function (ev) {
      if (!promptBox.hidden && ev.target.id === 'dsh-closure-pet' && ev.propertyName === 'transform') {
        transitionUntil = performance.now() + 250;
        schedulePlace();
      }
    });
    function settled(ev) {
      if (ev.target.id === 'dsh-closure-pet' && ev.propertyName === 'transform') {
        transitionUntil = 0; schedulePlace();
      }
    }
    document.addEventListener('transitionend', settled);
    document.addEventListener('transitioncancel', settled);
    document.addEventListener('pointerdown', function (event) {
      if (promptBox.hidden) return;
      if (petWrap.contains(event.target)) return;
      // 点在桌宠上：不关邀请，跟着拖；点别处才收起
      var pet = document.getElementById('dsh-closure-pet');
      var hit = document.getElementById('dsh-closure-pet-hit');
      if (pet && (event.target === pet || pet.contains(event.target))) return;
      if (hit && hit.contains(event.target)) return;
      hidePrompt();
    }, true);
    function needsStatus() {
      return !chatOpen && !document.hidden && (sess || !promptBox.hidden) && (!profile.guest || !entryChat.hidden);
    }
    function startStatusPoll() {
      clearTimeout(statusTimer);
      if (!needsStatus()) return;
      statusTimer = setTimeout(async function () {
        if (needsStatus()) await refreshStatus(true);
        startStatusPoll();
      }, 25000);
    }
    function syncPolling() {
      clearTimeout(pollTimer);
      clearTimeout(statusTimer);
      if (document.hidden) return;
      if (!promptBox.hidden) schedulePlace();
      if (chatOpen) { pollMessages(false); startChatPoll(); }
      else if (needsStatus()) { refreshStatus(true); startStatusPoll(); }
    }
    function onEntryChange() {
      syncProfile();
      syncPolling();
    }
    document.addEventListener('visibilitychange', syncPolling);
    var entryObserver = new MutationObserver(onEntryChange);
    entryObserver.observe(login, { attributes: true, attributeFilter: ['open'] });
    entryObserver.observe(entryChat, { attributes: true, attributeFilter: ['hidden'] });
    onEntryChange();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
