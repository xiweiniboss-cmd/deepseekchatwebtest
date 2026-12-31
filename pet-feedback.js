/* 聊天与附件协议与各解析站的 pet-chat.js 共用。 */
(function () {
  'use strict';
  const MEMBER_KEY = 'cl_chat_sess_deepseek_v1';
  const GUEST_KEY = 'cl_chat_guest_deepseek_v1';
  function mount() {
    var wrap = document.createElement('div');
    // Static interface only. Message bodies, file names and prompts use textContent.
    wrap.innerHTML = `
      <div id="clPetWrap">
        <div class="cl-prompt" id="clPetPrompt" role="dialog" aria-label="可露希尔提示" hidden>
          <div class="cl-prompt-top">
            <span class="cl-prompt-name">可露希尔 · 工程部</span>
            <button type="button" class="cl-close" id="clPromptClose" aria-label="收起提示">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
            </button>
          </div>
          <p class="cl-prompt-text" id="clPromptText"></p>
          <div class="cl-prompt-foot">
            <span class="cl-online-tag" id="clPromptOnline"><i aria-hidden="true"></i><span>正在连接…</span></span>
            <button type="button" id="clOpenChatBtn" aria-haspopup="dialog" aria-controls="clChatWrap">在线反馈
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>
            </button>
          </div>
        </div>
      </div>
      <dialog id="clChatWrap" aria-labelledby="clChatTitle">
        <div class="cl-backdrop" id="clChatBackdrop"></div>
        <div class="cl-sheet" id="clChatSheet">
          <header class="cl-chat-head">
            <div class="cl-chat-emblem" aria-hidden="true">
              <svg viewBox="0 0 48 48" fill="none">
                <defs>
                  <linearGradient id="clBubbleGlass" x1="0" y1="0" x2=".7" y2="1">
                    <stop stop-color="#ddffff"/><stop offset=".53" stop-color="#8dcfff"/><stop offset="1" stop-color="#7885ff"/>
                  </linearGradient>
                </defs>
                <path d="M34 17a12 12 0 0 1 7 19l2 6-8-2a15 15 0 0 1-16-6" fill="#a091ff" stroke="#dedaff"/>
                <path d="M20 4C10 4 3 11 3 19c0 4 2 8 5 11l-2 7 9-4c11 3 23-4 23-14C38 11 31 4 20 4Z" fill="url(#clBubbleGlass)" stroke="#e0fbff"/>
                <path d="M12.5 19h.1m7.7 0h.1m7.7 0h.1" stroke="#253a80" stroke-width="3.8" stroke-linecap="round"/>
              </svg>
            </div>
            <div class="cl-chat-head-info">
              <div class="cl-chat-titles"><h3 id="clChatTitle" tabindex="-1" autofocus>在线反馈</h3><span id="clGuestBadge" hidden>游客</span></div>
              <span class="cl-online-tag" id="clChatOnlineTag"><i aria-hidden="true"></i><span>正在连接…</span></span>
            </div>
            <button type="button" class="cl-close" id="clChatCloseBtn" aria-label="关闭对话">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
            </button>
          </header>
          <div class="cl-thread">
            <div id="clChatStart" hidden>
              <div class="cl-start-body">
                <svg class="cl-flight" viewBox="0 0 324 146" fill="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="clWing" x1=".1" y1=".7" x2=".85" y2=".25">
                      <stop stop-color="#abafff"/><stop offset=".48" stop-color="#72ddff"/><stop offset="1" stop-color="#efffff"/>
                    </linearGradient>
                    <linearGradient id="clFold" x1=".3" y1="1" x2=".55" y2=".05">
                      <stop stop-color="#ac9eff"/><stop offset=".45" stop-color="#738aff"/><stop offset=".8" stop-color="#75d9ff"/><stop offset="1" stop-color="#d6fbff"/>
                    </linearGradient>
                    <linearGradient id="clWake" x2="1" y2="0">
                      <stop stop-color="#859aff" stop-opacity="0"/><stop offset=".5" stop-color="#8fbaff"/><stop offset="1" stop-color="#9fedff"/>
                    </linearGradient>
                    <linearGradient id="clRay">
                      <stop stop-color="white" stop-opacity="0"/><stop offset=".5" stop-color="white" stop-opacity=".85"/>
                      <stop offset="1" stop-color="white" stop-opacity="0"/>
                    </linearGradient>
                    <clipPath id="clGlassCut"><use href="#clGlassWing"/></clipPath>
                    <path id="clSpark" d="M0-9Q1-1 8 0Q1 1 0 9Q-1 1-8 0Q-1-1 0-9" fill="currentColor"/>
                  </defs>
                  <path class="cl-flight-trail" d="M-6 74c32 62 99 51 87 20-10-26-51 24-4 35 27 6 51-9 71-32" stroke="url(#clWake)" stroke-width="1.6" stroke-dasharray="3 6" stroke-linecap="round"/>
                  <g class="cl-plane" stroke-linejoin="round">
                    <path d="M141 78 154 117 215 22Z" fill="#5363df" stroke="#99dfff"/>
                    <path d="M154 117 158 84 215 22Z" fill="#9ec8ff" stroke="#e1faff"/>
                    <path d="M154 117 176 97 158 84Z" fill="#677ada" stroke="#bfcdff"/>
                    <path id="clGlassWing" d="M104 61Q99 59 106 56L212 20Q218 18 216 25L189 105Q188 110 184 107L158 84 205 30 141 78Z" fill="url(#clWing)" stroke="#efffff" stroke-width="1.4"/>
                    <path d="M158 84 214 22 189 105Q188 110 184 107Z" fill="url(#clFold)" stroke="#e3f6ff" stroke-width="1.2"/>
                    <path d="m108 58 100-35-67 54Z" fill="url(#clWing)" opacity=".72"/>
                    <path d="M121 66Q157 58 176 36L106 58ZM162 87Q184 68 207 62L189 105Z" fill="white" opacity=".21"/>
                    <path d="m141 78 64-48-47 54" stroke="#fff" stroke-width="1.5"/>
                    <g clip-path="url(#clGlassCut)"><path class="cl-glint" d="M162 14h33l-46 108h-33Z" fill="url(#clRay)"/></g>
                  </g>
                  <g class="cl-flight-stars">
                    <use href="#clSpark" transform="translate(80 46) scale(.9)" color="#a7f6ff"/>
                    <use href="#clSpark" transform="translate(243 79) scale(1.15)" color="#e7d6ff"/>
                    <use href="#clSpark" transform="translate(155 15) scale(.5)" color="#c9dcff"/>
                    <circle cx="260" cy="46" r="2" fill="#8dcbff"/><circle cx="221" cy="114" r="2" fill="#9d9cff"/>
                    <circle cx="52" cy="68" r="1.7" fill="#a4bcfc"/>
                  </g>
                </svg>
                <h4 id="clStartTitle"></h4>
                <p id="clStartHint"></p>
                <div class="cl-topics" role="group" aria-label="选择话题，填入可编辑的草稿">
                  <button type="button" id="clTopicIssue">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11a9 9 0 0 1-12 8.5L3 21l1.5-5.5A9 9 0 1 1 21 11Z"/><path d="M12 7v5m0 3h.01"/></svg>
                    <span id="clIssueLabel"></span>
                  </button>
                  <button type="button" id="clTopicAccount">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M3 10h18M6 15h4"/></svg>
                    <span id="clAccountLabel"></span>
                  </button>
                  <button type="button" id="clTopicIdea">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17c0-3-4-4-4-8a7 7 0 1 1 14 0c0 4-4 5-4 8ZM10 21h4M12 17v-5m-2-2 2 2 2-2"/></svg>
                    <span id="clIdeaLabel">功能建议</span>
                  </button>
                </div>
              </div>
            </div>
            <div id="clChatLoading" role="status" hidden></div>
            <div id="clChatMsgs" role="log" aria-label="对话记录" aria-live="polite" tabindex="0"></div>
            <button type="button" id="clJump" hidden>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16m-6-6 6 6 6-6"/></svg>
              <span id="clJumpLabel">回到最新</span>
            </button>
          </div>
          <div class="cl-chat-ts" id="clChatTsWrap" hidden>
            <div id="clChatTsTip" role="status">发送前请完成人机验证</div>
            <div id="clChatTsBox"></div>
          </div>
          <form class="cl-compose" id="clChatForm" novalidate>
            <div id="clChatPick" hidden>
              <img id="clPickImg" alt="待发附件">
              <svg class="cl-pick-video" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4Z"/></svg>
              <span id="clPickName"></span>
              <button type="button" class="cl-close" id="clPickClear" aria-label="移除附件">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
              </button>
            </div>
            <div class="cl-compose-row">
              <button type="button" id="clImgBtn" aria-label="发送图片或视频" title="选择图片或视频，也可以拖入文件或粘贴截图（最大 20 MB）">
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5"/><circle cx="8.5" cy="8.5" r="1.65"/><path d="m21 15-4.4-4.4a2.3 2.3 0 0 0-3.2 0L4 20"/></svg>
              </button>
              <input type="file" id="clImgInput" accept="image/png,image/jpeg,image/gif,image/webp,image/heic,image/heif,image/avif,image/bmp,video/mp4,video/quicktime,video/webm,video/ogg,video/x-matroska,video/x-m4v,video/3gpp" hidden>
              <textarea id="clChatInput" aria-label="消息内容" rows="1" maxlength="2000" placeholder="写下你的反馈…"></textarea>
              <button type="submit" id="clChatSendBtn" aria-label="发送消息" title="发送消息" disabled>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
              </button>
            </div>
            <div class="cl-compose-note">
              <span id="clSendState" role="status"></span>
              <span id="clLength"></span>
            </div>
          </form>
          <div id="clDropHint" hidden>松开添加图片或视频<small>单个文件，最大 20 MB</small></div>
        </div>
        <div id="clImgZoom" role="dialog" aria-label="大图预览" aria-modal="true">
          <button type="button" class="cl-close" id="clImgZoomClose" aria-label="关闭大图">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
          <img id="clImgZoomPic" alt="大图预览">
        </div>
        <div id="clToast" role="status"></div>
      </dialog>`;

    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    var $c = function (id) { return document.getElementById(id); };
    var petWrap = $c('clPetWrap');
    var promptBox = $c('clPetPrompt');
    var promptText = $c('clPromptText');
    var promptOnline = $c('clPromptOnline');
    var login = $c('loginWrap');
    var entryChat = $c('entryChat');
    var chatWrap = $c('clChatWrap');
    var sheet = $c('clChatSheet');
    var start = $c('clChatStart');
    var loading = $c('clChatLoading');
    var jump = $c('clJump');
    var dropHint = $c('clDropHint');
    var sendState = $c('clSendState');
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
    var lastDay = '';
    var followTail = true;
    var zoomTrigger = null;
    var draftPrefix = '';
    var topics = [$c('clTopicIssue'), $c('clTopicAccount'), $c('clTopicIdea')];
    var starters = [];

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
        if (!key || owner !== profile || !chatOpen || humanVerified || !humanRequired) return '';
        if (!sending && !chatInput.value.trim() && !pickFile) return '';
        chatTsWrap.hidden = false;
        chatTsBox.hidden = false;
        return captchaLoader().load().then(function () {
          if (owner !== profile || !chatOpen || chatTsWrap.hidden) return '';
          if (tsWid === null) {
            tsToken = '';
            chatTsTip.textContent = '发送前请完成人机验证';
            tsWid = window.turnstile.render(chatTsBox, {
              sitekey: key,
              size: chatTsBox.clientWidth < 300 ? 'compact' : 'normal',
              theme: 'dark',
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
      }).catch(function (error) {
        if (owner === profile && chatOpen) {
          chatTsTip.textContent = '验证组件未能加载，请再次点发送重试';
          chatTsBox.hidden = true;
        }
        throw error;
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
      lastDay = '';
      jump.hidden = true;
      followTail = true;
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
        draftPrefix = '';
        clearPick();
        clearTranscript();
        sending = false;
        setSending('');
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
      chatInput.placeholder = guest ? '给站长留言…' : '写下你的反馈…';
      $c('clStartTitle').textContent = guest ? '有什么可以帮你？' : '博士，想聊点什么？';
      $c('clStartHint').textContent = guest
        ? '在这里给站长留言，\n用同一个浏览器回来查看回复。'
        : '消息会直接发给站长，\n你也可以附上截图或视频。';
      $c('clIssueLabel').textContent = guest ? '登录问题' : '使用问题';
      $c('clAccountLabel').textContent = guest ? '注册问题' : '额度与重置卡';
      starters = [
        guest ? '我在登录时遇到了问题：' : '我遇到的问题是：',
        guest ? '我在注册时遇到了问题：' : '我想咨询额度与重置卡：',
        '我有一个功能建议：'
      ];
      markUnread(false);
    }

    function formatLastSeen(minutes) {
      if (minutes < 1) return '站长刚刚在线';
      if (minutes < 60) return '站长 ' + minutes + ' 分钟前在线';
      if (minutes < 1440) return '站长 ' + Math.floor(minutes / 60) + ' 小时前在线';
      return '站长 ' + Math.floor(minutes / 1440) + ' 天前在线';
    }

    function paintOnline(status) {
      var on = !!status?.adminOnline;
      var minutes = status?.adminLastSeenMinutesAgo;
      var label = '站长暂离，可留言';
      if (!status) label = '正在重新连接…';
      else if (on) label = '站长在线';
      else if (Number.isFinite(minutes) && minutes >= 0) label = formatLastSeen(minutes);
      [promptOnline, chatOnlineTag].forEach(function (el) {
        if (!el) return;
        el.classList.toggle('on', on);
        var sp = el.querySelector('span');
        if (sp && sp.textContent !== label) sp.textContent = label;
      });
    }

    function addWelcome() {
      loading.hidden = true;
      start.hidden = !!lastMsgId;
    }

    function closeZoom() {
      imgZoom.classList.remove('show');
      imgZoomPic.removeAttribute('src');
      sheet.inert = false;
      if (chatOpen) zoomTrigger?.focus({preventScroll:true});
      zoomTrigger = null;
    }

    function addDay(date) {
      var day = date.toDateString();
      if (lastDay === day) return;
      lastDay = day;
      var now = new Date();
      var label = document.createElement('div');
      label.className = 'cl-day';
      label.textContent = now.toDateString() === day ? '今天' :
        (now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + ' 年 ') +
        (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日';
      chatMsgs.appendChild(label);
    }

    // 不再在图片/视频 URL 中拼接明文 token，由服务端下发的 HttpOnly 同源 Cookie 鉴权
    function fileUrl(attKey) {
      if (!sess || !attKey) return '';
      return '/api/chat/file?key=' + encodeURIComponent(attKey) + '&sid=' + encodeURIComponent(sess.sessionId);
    }

    function appendMsg(m, animate) {
      if (renderedIds[m.id]) return false;
      renderedIds[m.id] = 1;
      if (m.id > lastMsgId) lastMsgId = m.id;
      start.hidden = loading.hidden = true;
      var date = m.createdAt ? new Date(m.createdAt) : null;
      if (date) addDay(date);
      var isAdmin = m.sender === 'admin';
      var row = document.createElement('div');
      row.className = 'cl-msg ' + (isAdmin ? 'is-admin' : 'is-user');
      if (animate && chatOpen) {
        row.classList.add('cl-arrive');
        row.addEventListener('animationend', function () { row.classList.remove('cl-arrive'); }, {once:true});
      }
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
          vid.addEventListener('loadedmetadata', settleMedia);
          vid.preload = 'metadata';
          vid.setAttribute('playsinline', '');
          bub.appendChild(vid);
        } else {
          var img = document.createElement('img');
          img.className = 'cl-c-img';
          img.src = src;
          img.alt = m.attName || '截图';
          img.loading = 'lazy';
          img.addEventListener('load', settleMedia);
          var openImage = document.createElement('button');
          openImage.type = 'button';
          openImage.className = 'cl-open-image';
          openImage.setAttribute('aria-label', '放大查看' + img.alt);
          openImage.appendChild(img);
          openImage.addEventListener('click', function () {
            zoomTrigger = openImage;
            imgZoomPic.src = src;
            imgZoomPic.alt = img.alt;
            imgZoom.classList.add('show');
            sheet.inert = true;
            $c('clImgZoomClose').focus({preventScroll:true});
          });
          bub.appendChild(openImage);
        }
      }
      row.appendChild(bub);
      var meta = document.createElement('div');
      meta.className = 'cl-c-meta';
      meta.textContent = (isAdmin ? '站长' : profile.guest ? '游客' : '我') +
        (date ? ' · ' + date.toTimeString().slice(0, 5) : '');
      row.appendChild(meta);
      chatMsgs.appendChild(row);
      return true;
    }

    function scrollBottom() {
      followTail = true;
      jump.hidden = true;
      chatMsgs.scrollTop = chatMsgs.scrollHeight;
    }

    function settleMedia() {
      if (!chatOpen || !lastMsgId) return;
      if (followTail || chatMsgs.scrollHeight <= chatMsgs.clientHeight) scrollBottom();
    }

    chatMsgs.addEventListener('scroll', function () {
      if (!chatOpen || !lastMsgId) return;
      followTail = chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 40;
      if (followTail) jump.hidden = true;
      else if (jump.hidden) {
        $c('clJumpLabel').textContent = '回到最新';
        jump.hidden = false;
      }
    });
    jump.onclick = scrollBottom;
    if (window.ResizeObserver) new ResizeObserver(settleMedia).observe(chatMsgs);

    function updateComposer() {
      var value = chatInput.value;
      if (!value.startsWith(draftPrefix)) draftPrefix = '';
      topics.forEach(function (btn, i) {
        btn.setAttribute('aria-pressed', String(draftPrefix === starters[i]));
      });
      chatSendBtn.disabled = sending || (!value.trim() && !pickFile);
      $c('clLength').textContent = value.length >= 1800 ? value.length + ' / 2000' : '';
      chatInput.style.height = '';
      if (value && chatOpen) chatInput.style.height = chatInput.scrollHeight + 'px';
      // Keep the welcome screen quiet until the visitor starts a draft.
      if (sending || !chatOpen) return;
      if (!value.trim() && !pickFile) hideTurnstileBox();
      else if (humanRequired && !humanVerified && chatTsWrap.hidden) ensureTurnstileWidget().catch(function () {});
    }

    function setSending(label) {
      sendState.textContent = label;
      if (label) chatSendBtn.setAttribute('aria-busy', 'true');
      else chatSendBtn.removeAttribute('aria-busy');
      chatSendBtn.disabled = !!label || (!chatInput.value.trim() && !pickFile);
    }

    topics.forEach(function (btn, i) {
      btn.onclick = function () {
        var text = chatInput.value.slice(draftPrefix.length);
        var prefix = draftPrefix === starters[i] ? '' : starters[i];
        if (text.length + prefix.length > chatInput.maxLength) {
          showToast('加上话题后会超过 2000 字，请先精简内容');
          return;
        }
        draftPrefix = prefix;
        chatInput.value = prefix + text;
        updateComposer();
        chatInput.focus({preventScroll:true});
      };
    });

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
      if (!file.size) { showToast('文件为空，请重新选择'); return; }
      if (file.size > 20 * 1024 * 1024) { showToast('单个文件不能超过 20 MB'); return; }
      clearPick();
      pickFile = file;
      pickUrl = URL.createObjectURL(file);
      chatPickImg.hidden = isVid;
      if (!isVid) chatPickImg.src = pickUrl;
      var size = file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB';
      chatPickName.textContent = (file.name || (isVid ? '视频' : '截图')) + ' · ' + size;
      chatPick.hidden = false;
      updateComposer();
    }

    async function refreshStatus(announce) {
      var owner = profile, requested = sess;
      try {
        var u = '/api/chat/status' + (sess ? '?sessionId=' + encodeURIComponent(sess.sessionId) : '');
        var hdr = sess ? { 'X-Chat-Token': sess.token } : {};
        var r = await fetch(u, { headers: hdr, cache: 'no-store', credentials: 'same-origin' });
        var j = await r.json().catch(function () { return null; });
        if (owner !== profile || requested !== sess) return;
        if (!j || !j.ok) { paintOnline(null); return; }
        paintOnline(j);
        if (typeof j.humanRequired === 'boolean') humanRequired = j.humanRequired;
        if (typeof j.humanVerified === 'boolean') humanVerified = j.humanVerified;
        if (chatOpen) {
          if (!humanRequired || humanVerified) hideTurnstileBox();
          else if (chatInput.value.trim() || pickFile) ensureTurnstileWidget().catch(function () {});
        }
        if (sess && j.exists === false) {
          discardSession(); return;
        }
        var unread = Number(j.unreadUser) || 0;
        if (profile.guest) markUnread(!chatOpen && unread > 0);
        else if (unread > 0 && !chatOpen && announce) {
          invite('博士，站长回复你啦！');
        }
      } catch (e) {
        if (owner === profile && requested === sess) paintOnline(null);
      }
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
          if (r.status === 403) { discardSession(); return; }
          throw new Error('加载反馈失败');
        }
        paintOnline(j);
        if (j.exists === false) { discardSession(); return; }
        var added = false;
        (j.messages || []).forEach(function (m) {
          if (appendMsg(m, !initial && followTail)) added = true;
        });
        if (!lastMsgId) addWelcome();
        if (added && chatOpen) {
          if (followTail) scrollBottom();
          else {
            $c('clJumpLabel').textContent = '有新消息';
            jump.hidden = false;
          }
        }
      } catch (e) {
        if (owner !== profile || requested !== sess) return;
        paintOnline(null);
        if (!lastMsgId) loading.textContent = '暂时无法加载消息，正在重试…';
      }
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
      start.hidden = !!(sess || lastMsgId);
      loading.hidden = !sess || !!lastMsgId;
      loading.textContent = '正在读取对话…';
      fitChat();
      viewport?.addEventListener('resize', fitChat);
      viewport?.addEventListener('scroll', fitChat);
      chatWrap.showModal();
      if (profile.guest) window.colaWelcome?.refreshMotion();
      refreshStatus(false);
      if (sess) pollMessages(true);
      startChatPoll();
      updateComposer();
      scrollBottom();
      if (window.matchMedia?.('(pointer:fine) and (min-width:720px)').matches) chatInput.focus({preventScroll:true});
    }

    function closeChat() {
      if (!chatOpen) return;
      chatOpen = false;
      flushTsWaiters(false, new Error('反馈已关闭'));
      clearTimeout(pollTimer);
      closeZoom();
      dropHint.hidden = true;
      clearTimeout(toastEl._t);
      toastEl.style.display = 'none';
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
      var draft = chatInput.value;
      var attachment = pickFile;
      var text = draft.trim();
      if (!text && !attachment) { chatInput.focus(); return; }
      sending = true;
      setSending('正在发送…');
      var usedTs = false;
      try {
        var turnstileToken = '';
        if (humanRequired && !humanVerified) {
          setSending('等待人机验证…');
          try {
            turnstileToken = await getTurnstileToken();
            usedTs = !!turnstileToken;
          } catch (ve) {
            if (owner === profile && chatOpen) showToast((ve && ve.message) || '请先完成人机验证后再发送');
            return;
          }
        }
        if (!chatOpen || owner !== profile) return;
        if (draft !== chatInput.value || attachment !== pickFile) {
          showToast('草稿已更改，请重新发送');
          return;
        }
        setSending('正在发送…');
        var headers = owner.guest ? { 'X-Chat-Entry': 'welcome' } : {};
        if (sess) headers['X-Chat-Token'] = sess.token;
        if (turnstileToken) headers['X-Turnstile-Token'] = turnstileToken;
        var dev = getDeviceId();
        var init = { method: 'POST', headers: headers, credentials: 'same-origin' };
        if (attachment) {
          var fd = new FormData();
          if (sess) { fd.append('sessionId', sess.sessionId); fd.append('token', sess.token); }
          fd.append('body', text);
          fd.append('page', location.href);
          if (dev) fd.append('deviceId', dev);
          if (turnstileToken) fd.append('cf-turnstile-response', turnstileToken);
          fd.append('image', attachment, attachment.name || 'file');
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
            humanRequired = true;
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
        // A slow upload must not erase a new draft or a replacement attachment.
        if (chatInput.value === draft) chatInput.value = '';
        if (pickFile === attachment) clearPick();
        if (j.message) { appendMsg(j.message, true); scrollBottom(); }
      } catch (e) {
        if (owner !== profile) return;
        if (usedTs) resetTurnstileWidget();
        showToast('网络错误，请稍后重试');
      } finally {
        if (owner === profile) {
          sending = false;
          setSending('');
          updateComposer();
        }
      }
    }

    $c('clPromptClose').onclick = function () { hidePrompt(); };
    $c('clOpenChatBtn').onclick = function () { if (!profile.guest) openChat(); };
    entryChat.onclick = function () { if (profile.guest && !entryChat.hidden) openChat(); };
    chatWrap.addEventListener('cancel', function (e) {
      e.preventDefault();
      if (imgZoom.classList.contains('show')) closeZoom();
      else closeChat();
    });
    $c('clChatBackdrop').onclick = closeChat;
    $c('clChatCloseBtn').onclick = closeChat;
    $c('clImgZoomClose').onclick = closeZoom;
    imgZoom.addEventListener('click', function (e) { if (e.target === imgZoom) closeZoom(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !chatOpen) hidePrompt();
    });
    $c('clChatForm').addEventListener('submit', function (e) { e.preventDefault(); sendMsg(); });
    chatInput.addEventListener('input', updateComposer);
    chatInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && window.innerWidth >= 720) { e.preventDefault(); sendMsg(); }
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
    $c('clPickClear').onclick = function () {
      clearPick();
      updateComposer();
      $c('clImgBtn').focus({preventScroll:true});
    };

    function fileDrag(event) {
      return chatOpen && event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
    }
    chatWrap.addEventListener('dragover', function (event) {
      if (!fileDrag(event)) return;
      event.preventDefault();
      var accept = !sheet.inert && sheet.contains(event.target);
      event.dataTransfer.dropEffect = accept ? 'copy' : 'none';
      dropHint.hidden = !accept;
    });
    chatWrap.addEventListener('dragleave', function (event) {
      if (!sheet.contains(event.relatedTarget)) dropHint.hidden = true;
    });
    chatWrap.addEventListener('drop', function (event) {
      dropHint.hidden = true;
      if (!fileDrag(event)) return;
      event.preventDefault();
      if (sheet.inert || !sheet.contains(event.target)) return;
      var files = event.dataTransfer.files;
      if (files.length !== 1) { showToast('一次只能添加一个文件'); return; }
      setPick(files[0]);
    });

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
      var x = Math.max(8, Math.min(innerWidth - width - 8, left));
      petWrap.style.left = x + 'px';
      petWrap.style.setProperty('--cl-tail', Math.max(26, Math.min(width - 26, rect.left + rect.width / 2 - x)) + 'px');
      petWrap.style.top = Math.max(8, Math.min(innerHeight - height - 8, below ? rect.bottom + 6 : rect.top - height - 6)) + 'px';
    }
    var inviteTimer;
    function invite(text) {
      if (chatOpen) return;
      promptText.textContent = text;
      promptBox.hidden = false;
      setPromptOpen(true);
      var action = $c('clOpenChatBtn');
      action.disabled = true;
      clearTimeout(inviteTimer);
      inviteTimer = setTimeout(function () {
        action.disabled = false;
        if (document.activeElement && document.activeElement.id === 'dsh-closure-pet-hit') action.focus();
      }, 420);
    }
    window.addEventListener('cola-pet-feedback', function () {
      if (profile.guest) return;
      invite('博士，有问题想问站长吗？');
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
