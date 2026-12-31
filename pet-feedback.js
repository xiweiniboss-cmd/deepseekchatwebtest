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
            <div class="cl-session-tools">
              <button type="button" id="clHistoryBtn" aria-label="历史对话" title="历史对话" aria-controls="clHistoryPane">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 10a8.6 8.6 0 1 1 1 6.1M3 5.4V10h4.6M12 7.5V12l3.1 1.9"/></svg>历史
              </button>
              <button type="button" id="clEndBtn" aria-label="结束本次对话" title="结束本次对话" aria-haspopup="dialog" aria-controls="clEndDialog" disabled>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><rect x="8.5" y="8.5" width="7" height="7" rx="1.6" fill="currentColor" stroke="none"/></svg>结束
              </button>
            </div>
            <div id="clHistoryNav" hidden>
              <button type="button" class="cl-close" id="clHistoryBack" aria-label="返回当前对话">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg>
              </button>
              <div><h3 id="clHistoryTitle" tabindex="-1">历史对话</h3><div id="clHistorySub"></div></div>
            </div>
            <button type="button" class="cl-close" id="clChatCloseBtn" aria-label="关闭对话" title="关闭窗口，保留对话">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
            </button>
          </header>
          <section id="clHistoryPane" aria-labelledby="clHistoryTitle" hidden>
            <div id="clHistoryIndex">
              <div id="clHistoryEmpty" hidden>
                <svg viewBox="0 0 128 116" fill="none" aria-hidden="true">
                  <defs>
                    <linearGradient id="clClock" x1=".2" y1="0" x2=".8" y2="1">
                      <stop stop-color="#defdff"/><stop offset=".48" stop-color="#76ceff"/><stop offset="1" stop-color="#9285ff"/>
                    </linearGradient>
                    <linearGradient id="clClockFace" x2=".8" y2="1">
                      <stop stop-color="#b1eaff" stop-opacity=".42"/><stop offset="1" stop-color="#5155ff" stop-opacity=".13"/>
                    </linearGradient>
                  </defs>
                  <circle cx="64" cy="56" r="43" fill="url(#clClockFace)" stroke="#c7e9ff" stroke-opacity=".34"/>
                  <path d="M31 45a35 35 0 1 1 3 29M17 29l11 20 20-11" stroke="url(#clClock)" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
                  <path d="M64 35v22l15 9" stroke="#e0faff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
                  <path d="M101 7q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10M22 79q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8" fill="#cbecff"/>
                </svg>
                <h4>还没有历史对话</h4>
                <p>结束对话后，就能在这里回看消息和附件。</p>
              </div>
              <template id="clHistoryRow">
                <button type="button" class="cl-history-row">
                  <span class="cl-record-mark">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 11.4a8.8 8.8 0 0 1-9 8.4c-1.3 0-2.5-.2-3.6-.7L3 20.5l1.4-5A8 8 0 0 1 3 11.4C3 6.8 7 3 12 3s8.8 3.8 8.8 8.4ZM8 10h8m-8 4h5"/></svg>
                    <span class="cl-record-unread" aria-label="有新回复" role="img" hidden></span>
                  </span>
                  <span class="cl-record-copy">
                    <span class="cl-record-heading"><span class="cl-record-title"></span><span class="cl-record-time"></span></span>
                    <span class="cl-record-preview"></span>
                  </span>
                </button>
              </template>
              <div id="clHistoryRows"></div>
              <div id="clHistoryHint" role="status"></div>
              <button type="button" id="clHistoryMore" hidden>显示更多对话</button>
            </div>
            <div id="clHistoryDetail" role="region" aria-label="已结束的对话" tabindex="0" hidden>
              <div id="clHistoryState" role="status"></div>
              <button type="button" id="clHistoryEarlier" hidden>查看更早的消息</button>
              <div id="clHistoryMsgs"></div>
            </div>
            <div class="cl-history-foot">
              <button type="button" id="clHistoryResume">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M16.5 4.5l3 3M9 15l.8-3.8L18 3a2.1 2.1 0 0 1 3 3l-8.2 8.2Z"/></svg>
                <span id="clHistoryResumeText">返回当前对话</span>
              </button>
            </div>
          </section>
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
        <dialog id="clEndDialog" aria-labelledby="clEndTitle" aria-describedby="clEndHint">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5.5h18V10H3zM5 10v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8M10 14h4"/></svg>
          <h3 id="clEndTitle">结束本次对话？</h3>
          <p id="clEndHint">在此浏览器的「历史对话」里仍能查看消息和附件。</p>
          <div id="clEndError" role="alert"></div>
          <div class="cl-end-actions">
            <button type="button" id="clEndCancel" autofocus>取消</button>
            <button type="button" id="clEndConfirm">确认结束</button>
          </div>
        </dialog>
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
    var historyBtn = $c('clHistoryBtn');
    var historyPane = $c('clHistoryPane');
    var historyIndex = $c('clHistoryIndex');
    var historyRows = $c('clHistoryRows');
    var historyDetail = $c('clHistoryDetail');
    var historyMsgs = $c('clHistoryMsgs');
    var historyTitle = $c('clHistoryTitle');
    var historyEarlier = $c('clHistoryEarlier');
    var endBtn = $c('clEndBtn');
    var endDialog = $c('clEndDialog');
    var endConfirm = $c('clEndConfirm');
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
      var composer = $c('clChatForm');
      toastEl.style.setProperty('--cl-toast-above', Math.min(composer.offsetHeight + 28, window.innerHeight * .55) + 'px');
      toastEl.textContent = msg;
      toastEl.style.display = 'block';
      clearTimeout(toastEl._t);
      toastEl._t = setTimeout(function () { toastEl.style.display = 'none'; }, 3000);
    }

    // Keep one credential per conversation. Message contents are fetched only on demand.
    function validSession(raw, guest) {
      return raw && typeof raw.sessionId === 'string' && /^ch_[a-z0-9_]+$/.test(raw.sessionId) &&
        raw.sessionId.startsWith('ch_guest_') === guest && typeof raw.token === 'string' && !!raw.token;
    }

    function readSession(key) {
      try {
        var raw = JSON.parse(localStorage.getItem(key) || 'null');
        if (validSession(raw, key === GUEST_KEY)) return raw;
      } catch {}
      return null;
    }

    function readHistory(owner) {
      var records = JSON.parse(localStorage.getItem(owner.key + ':history') || '[]');
      return records.filter(function (item) {
        return validSession(item, owner.guest) && Number.isFinite(item.endedAt);
      });
    }

    function saveHistory(owner, session, endedAt) {
      var records = readHistory(owner).filter(function (item) { return item.sessionId !== session.sessionId; });
      records.unshift({sessionId:session.sessionId, token:session.token, endedAt:endedAt || Date.now()});
      localStorage.setItem(owner.key + ':history', JSON.stringify(records));
      // Another tab may have started a new chat while this request was pending.
      if (readSession(owner.key)?.sessionId === session.sessionId) localStorage.removeItem(owner.key);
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
    var ending = false;
    var historyView = null;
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
      if (endDialog.open) endDialog.close();
      updateTools();
      if (chatOpen) addWelcome();
    }

    function updateTools() {
      historyBtn.disabled = sending || ending;
      endBtn.disabled = !sess || sending || ending;
      endBtn.title = sess ? '结束本次对话' : '发送第一条消息后可结束对话';
      $c('clHistoryResumeText').textContent = sess ? '返回当前对话' : '开始新对话';
    }

    function changeSession(next) {
      flushTsWaiters(false, new Error('对话已切换，草稿已保留，请重新发送'));
      sess = next;
      clearTranscript();
      resetTurnstileWidget();
      hideTurnstileBox();
      humanVerified = !humanRequired;
      if (endDialog.open) endDialog.close();
      updateTools();
      if (chatOpen) {
        loading.hidden = !sess;
        loading.textContent = '正在读取对话…';
        start.hidden = !!sess;
        if (historyView && !historyView.detail) showHistoryList();
        if (!historyView) updateComposer();
      }
      syncPolling();
    }

    function archive(owner, session, endedAt) {
      try {
        saveHistory(owner, session, endedAt);
      } catch {
        var message = '无法保存历史对话，请允许本站使用浏览器存储并检查剩余空间。';
        if (owner === profile && endDialog.open) $c('clEndError').textContent = message;
        else if (owner === profile && chatOpen) showToast(message);
        return;
      }
      if (owner !== profile || session !== sess) return;
      changeSession(readSession(owner.key));
      if (chatOpen) {
        showToast('对话已结束，可在「历史」中查看');
        if (!historyView) $c('clChatTitle').focus({preventScroll:true});
      }
    }

    endBtn.onclick = function () {
      if (!sess || sending || ending || historyView || !chatOpen) return;
      $c('clEndError').textContent = '';
      $c('clEndHint').textContent = '在此浏览器的「历史对话」里仍能查看消息和附件。' +
        (chatInput.value || pickFile ? '未发送的内容会保留到新对话。' : '');
      endDialog.showModal();
      $c('clEndCancel').focus({preventScroll:true});
    };
    $c('clEndCancel').onclick = function () { if (!ending) endDialog.close(); };
    endDialog.addEventListener('cancel', function (e) { if (ending) e.preventDefault(); });
    endDialog.addEventListener('keydown', function (e) {
      if (ending && e.key === 'Escape') e.preventDefault();
    });

    function setEnding(active) {
      ending = active;
      endConfirm.disabled = $c('clEndCancel').disabled = active;
      endConfirm.textContent = active ? '正在结束…' : '确认结束';
      updateTools();
    }

    endConfirm.onclick = async function () {
      if (!sess || sending || ending || !endDialog.open) return;
      var owner = profile, session = sess;
      var error = $c('clEndError');
      error.textContent = '';
      // Don't end a conversation if this browser can't retain the credential.
      try {
        var key = owner.key + ':history';
        readHistory(owner);
        localStorage.setItem(key + ':check', ' '.repeat(256));
        localStorage.removeItem(key + ':check');
      } catch {
        error.textContent = '无法保存历史对话，请允许本站使用浏览器存储并检查剩余空间。';
        return;
      }
      setEnding(true);
      var headers = {'X-Chat-Token':session.token};
      if (owner.guest) headers['X-Chat-Entry'] = 'welcome';
      try {
        var r = await fetch('/api/chat/end?sessionId=' + encodeURIComponent(session.sessionId), {
          method:'POST', credentials:'same-origin', headers:headers, signal:AbortSignal.timeout(12000)
        });
        var data = await r.json();
        if (!data?.ok || data.status !== 'closed') throw new Error();
        archive(owner, session, data.endedAt);
      } catch {
        if (owner === profile && session === sess) error.textContent = '暂时无法确认是否已结束，请检查网络后重试。';
      } finally {
        if (owner === profile) setEnding(false);
      }
    };

    function syncProfile() {
      var guest = !!login.open;
      var user = String(window.authUser || '').trim().toLowerCase();
      var key = guest ? GUEST_KEY : user ? MEMBER_KEY + ':u:' + encodeURIComponent(user) : MEMBER_KEY;
      if (profile?.key === key) return;
      // The previous version kept one unscoped member credential. Only migrate
      // on startup with an existing sign-in, never on a switch to a different account.
      if (!profile && !guest && user && window.authToken && !readSession(key)) {
        var legacy = readSession(MEMBER_KEY);
        if (legacy) {
          try {
            localStorage.setItem(key, JSON.stringify(legacy));
            localStorage.removeItem(MEMBER_KEY);
          } catch {}
        }
      }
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
      profile = {guest, key};
      sess = readSession(key);
      setEnding(false);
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

    function dayLabel(date) {
      var day = date.toDateString();
      var now = new Date();
      var label = document.createElement('div');
      label.className = 'cl-day';
      label.textContent = now.toDateString() === day ? '今天' :
        (now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + ' 年 ') +
        (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日';
      return label;
    }

    // 不再在图片/视频 URL 中拼接明文 token，由服务端下发的 HttpOnly 同源 Cookie 鉴权
    function fileUrl(attKey, thread) {
      var sid = encodeURIComponent(thread.sessionId);
      var key = encodeURIComponent(attKey);
      return thread === sess ? '/api/chat/file?key=' + key + '&sid=' + sid : '/api/chat/file/' + sid + '?key=' + key;
    }

    function appendMsg(m, animate) {
      if (renderedIds[m.id]) return false;
      renderedIds[m.id] = 1;
      if (m.id > lastMsgId) lastMsgId = m.id;
      start.hidden = loading.hidden = true;
      var date = m.createdAt ? new Date(m.createdAt) : null;
      if (date && date.toDateString() !== lastDay) {
        lastDay = date.toDateString();
        chatMsgs.appendChild(dayLabel(date));
      }
      chatMsgs.appendChild(messageRow(m, date, sess, animate));
      return true;
    }

    function messageRow(m, date, thread, animate) {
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
        var src = fileUrl(m.attKey, thread);
        var loaded = thread === sess ? settleMedia : settleHistoryMedia;
        if (/^video\//i.test(m.attType || '')) {
          var vid = document.createElement('video');
          vid.className = 'cl-c-vid';
          vid.src = src;
          vid.controls = true;
          vid.addEventListener('loadedmetadata', loaded);
          vid.preload = 'metadata';
          vid.setAttribute('playsinline', '');
          bub.appendChild(vid);
        } else {
          var img = document.createElement('img');
          img.className = 'cl-c-img';
          img.src = src;
          img.alt = m.attName || '截图';
          img.loading = 'lazy';
          img.addEventListener('load', loaded);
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
      return row;
    }

    // Separate DOM and request state keep the live transcript and draft intact while browsing.
    function setHistoryHeader(detail) {
      historyTitle.textContent = detail ? '对话记录' : '历史对话';
      $c('clHistoryBack').setAttribute('aria-label', detail ? '返回历史对话' : '返回当前对话');
      $c('clHistorySub').textContent = detail ? historyTime(detail.record.endedAt, true) + ' · 已结束' :
        '仅显示此浏览器中已结束的对话';
      historyIndex.hidden = !!detail;
      historyDetail.hidden = !detail;
      historyTitle.focus({preventScroll:true});
    }

    function historyTime(time, full) {
      var date = new Date(time), today = new Date();
      var yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      var day = date.toDateString();
      var stamp = (date.getFullYear() !== today.getFullYear() || full ? date.getFullYear() + '年' : '') +
        (date.getMonth() + 1) + '月' + date.getDate() + '日';
      if (!full && day === today.toDateString()) stamp = '今天';
      if (!full && day === yesterday.toDateString()) stamp = '昨天';
      return stamp + ' ' + date.toTimeString().slice(0, 5);
    }

    function showHistoryList() {
      if (!chatOpen || sending || ending || endDialog.open) return;
      clearTimeout(pollTimer);
      clearTimeout(toastEl._t);
      toastEl.style.display = 'none';
      dropHint.hidden = true;
      chatMsgs.querySelectorAll?.('video').forEach(function (video) { video.pause(); });
      historyView?.controller?.abort();
      historyView = {records:[], offset:0, detail:null};
      sheet.classList.add('is-history');
      chatWrap.setAttribute('aria-labelledby', 'clHistoryTitle');
      historyPane.hidden = $c('clHistoryNav').hidden = false;
      historyRows.textContent = $c('clHistoryHint').textContent = '';
      historyIndex.scrollTop = 0;
      $c('clHistoryMore').hidden = true;
      $c('clHistoryEmpty').hidden = true;
      setHistoryHeader(null);
      try {
        historyView.records = readHistory(profile).filter(function (entry) {
          return entry.sessionId !== sess?.sessionId;
        }).sort(function (a,b) { return b.endedAt - a.endedAt; });
      } catch {
        $c('clHistoryHint').textContent = '无法读取历史对话，请检查浏览器存储权限。';
        return;
      }
      if (historyView.records.length) loadSummaries();
      else $c('clHistoryEmpty').hidden = false;
    }

    // Each page has its own deadline. A timeout may be retried in the same view.
    async function historyRequest(view, url, options) {
      var controller = view.controller = new AbortController();
      var timeout = setTimeout(function () { controller.abort(); }, 15000);
      try {
        var response = await fetch(url, {
          ...options, credentials:'same-origin', cache:'no-store', signal:controller.signal
        });
        return {status:response.status, data:await response.json()};
      } finally {
        clearTimeout(timeout);
      }
    }

    async function loadSummaries() {
      var view = historyView;
      if (!view || view.loading) return;
      var page = view.records.slice(view.offset, view.offset + 20);
      var hint = $c('clHistoryHint'), more = $c('clHistoryMore');
      view.loading = true;
      more.hidden = true;
      hint.textContent = '正在读取历史对话…';
      var headers = {'Content-Type':'application/json'};
      if (profile.guest) headers['X-Chat-Entry'] = 'welcome';
      try {
        var result = await historyRequest(view, '/api/chat/history', {
          method:'POST', headers:headers, body:JSON.stringify({sessions:page.map(function (record) {
            return {sessionId:record.sessionId, token:record.token};
          })})
        });
        var data = result.data;
        if (historyView !== view) return;
        if (!data?.ok || !Array.isArray(data.summaries)) throw new Error();
        var summaries = new Map(data.summaries.map(function (row) { return [row.sessionId, row]; }));
        page.forEach(function (record) {
          var summary = summaries.get(record.sessionId);
          var row = $c('clHistoryRow').content.firstElementChild.cloneNode(true);
          row.querySelector('.cl-record-time').textContent = historyTime(record.endedAt);
          row.querySelector('.cl-record-title').textContent = summary?.title || '在线对话';
          row.title = summary?.title || '';
          row.querySelector('.cl-record-preview').textContent = !summary ? '记录已不可用' :
            summary.lastMessage && summary.lastMessage !== summary.title ?
              (summary.fromAdmin ? '站长：' : profile.guest ? '游客：' : '我：') + summary.lastMessage : '已结束';
          row.disabled = !summary;
          row.querySelector('.cl-record-unread').hidden = !summary?.unread;
          row.onclick = function () { openHistoryDetail(record, row); };
          historyRows.appendChild(row);
        });
        view.offset += page.length;
        hint.textContent = '';
        more.textContent = '显示更多对话';
        more.hidden = view.offset >= view.records.length;
      } catch {
        if (historyView !== view) return;
        hint.textContent = '暂时无法加载历史对话';
        more.textContent = '重新加载';
        more.hidden = false;
      } finally {
        view.loading = false;
      }
    }

    function openHistoryDetail(record, row) {
      var detail = {record, row, follow:true, before:0};
      historyView.detail = detail;
      historyMsgs.textContent = '';
      historyEarlier.hidden = true;
      setHistoryHeader(detail);
      loadEarlier();
    }

    async function loadEarlier() {
      var detail = historyView?.detail;
      if (!detail || detail.loading) return;
      detail.loading = true;
      var state = $c('clHistoryState');
      historyEarlier.disabled = true;
      state.textContent = detail.before ? '' : '正在读取对话记录…';
      historyEarlier.textContent = '正在读取…';
      var record = detail.record;
      var url = '/api/chat/messages?history=1&sessionId=' + encodeURIComponent(record.sessionId);
      if (detail.before) url += '&beforeId=' + detail.before;
      try {
        var result = await historyRequest(detail, url, {headers:{'X-Chat-Token':record.token}});
        var data = result.data;
        if (historyView?.detail !== detail) return;
        if (result.status === 403 || data?.exists === false) {
          state.textContent = '暂时无法查看这段对话，记录可能已被移除。';
          historyEarlier.hidden = true;
          return;
        }
        if (!data?.ok || !Array.isArray(data.messages)) throw new Error();
        detail.row.querySelector('.cl-record-unread').hidden = true;
        state.textContent = data.messages.length || detail.before ? '' : '这段对话没有消息。';
        var height = historyDetail.scrollHeight, top = historyDetail.scrollTop;
        var fragment = document.createDocumentFragment(), day = '';
        data.messages.forEach(function (m) {
          var date = m.createdAt ? new Date(m.createdAt) : null;
          if (date && day !== date.toDateString()) {
            day = date.toDateString();
            fragment.appendChild(dayLabel(date));
          }
          fragment.appendChild(messageRow(m, date, record, false));
        });
        if (day && day === detail.firstDay && historyMsgs.firstElementChild?.classList.contains('cl-day')) {
          historyMsgs.firstElementChild.remove();
        }
        historyMsgs.prepend(fragment);
        historyEarlier.hidden = !data.hasEarlier;
        historyEarlier.textContent = '查看更早的消息';
        if (detail.before) {
          detail.follow = false;
          historyDetail.scrollTop = top + historyDetail.scrollHeight - height;
          historyDetail.focus({preventScroll:true});
        } else {
          historyDetail.scrollTop = historyDetail.scrollHeight;
        }
        if (data.messages.length) {
          detail.before = data.messages[0].id;
          detail.firstDay = new Date(data.messages[0].createdAt).toDateString();
        }
      } catch {
        if (historyView?.detail !== detail) return;
        state.textContent = '暂时无法读取消息';
        historyEarlier.textContent = '重新加载';
        historyEarlier.hidden = false;
      } finally {
        detail.loading = false;
        if (historyView?.detail === detail) historyEarlier.disabled = false;
      }
    }

    historyDetail.addEventListener('scroll', function () {
      if (historyView?.detail) {
        historyView.detail.follow = historyDetail.scrollHeight - historyDetail.scrollTop - historyDetail.clientHeight < 40;
      }
    });
    function settleHistoryMedia() {
      if (historyView?.detail?.follow) historyDetail.scrollTop = historyDetail.scrollHeight;
    }

    function historyBack() {
      var detail = historyView?.detail;
      if (!detail) { leaveHistory(); return; }
      detail.controller?.abort();
      historyView.detail = null;
      historyMsgs.textContent = '';
      setHistoryHeader(null);
      detail.row.focus({preventScroll:true});
    }

    function leaveHistory() {
      if (!historyView) return;
      historyView.detail?.controller?.abort();
      historyView.controller?.abort();
      historyView = null;
      historyRows.textContent = historyMsgs.textContent = '';
      historyPane.hidden = $c('clHistoryNav').hidden = true;
      sheet.classList.remove('is-history');
      chatWrap.setAttribute('aria-labelledby', 'clChatTitle');
      if (!chatOpen) return;
      updateComposer();
      historyBtn.focus({preventScroll:true});
      if (followTail) scrollBottom();
      syncPolling();
    }
    historyBtn.onclick = showHistoryList;
    $c('clHistoryBack').onclick = historyBack;
    $c('clHistoryResume').onclick = function () {
      leaveHistory();
      if (window.innerWidth >= 720) chatInput.focus({preventScroll:true});
    };
    $c('clHistoryMore').onclick = loadSummaries;
    historyEarlier.onclick = loadEarlier;

    function scrollBottom() {
      followTail = true;
      jump.hidden = true;
      chatMsgs.scrollTop = chatMsgs.scrollHeight;
    }

    function settleMedia() {
      if (!chatOpen || historyView || !lastMsgId) return;
      if (followTail || chatMsgs.scrollHeight <= chatMsgs.clientHeight) scrollBottom();
    }

    chatMsgs.addEventListener('scroll', function () {
      if (!chatOpen || historyView || !lastMsgId) return;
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
      updateTools();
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
        if (owner !== profile || requested !== sess || historyView || ending) return;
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
        if (sess && j.sessionStatus === 'closed' && !sending) { archive(owner, sess, j.endedAt); return; }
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
        if (owner !== profile || requested !== sess || historyView || ending) return;
        if (!j || !j.ok) {
          if (r.status === 403) { discardSession(); return; }
          throw new Error('加载反馈失败');
        }
        paintOnline(j);
        if (j.exists === false) { discardSession(); return; }
        if (j.status === 'closed' && !sending) { archive(owner, sess, j.endedAt); return; }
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
        if (owner !== profile || requested !== sess || historyView || ending) return;
        paintOnline(null);
        if (!lastMsgId) loading.textContent = '暂时无法加载消息，正在重试…';
      }
    }

    function startChatPoll() {
      clearTimeout(pollTimer);
      if (!chatOpen || historyView || document.hidden) return;
      pollTimer = setTimeout(async function () {
        if (chatOpen && !historyView && !document.hidden) await pollMessages(false);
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
      updateTools();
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
      if (endDialog.open) endDialog.close();
      if (historyView) leaveHistory();
      chatMsgs.querySelectorAll?.('video').forEach(function (video) { video.pause(); });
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
      if (!chatOpen || sending || ending || historyView || endDialog.open) return;
      var owner = profile, requested = sess;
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
        if (!chatOpen || owner !== profile || requested !== sess) return;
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
        if (owner === profile && requested !== sess) return;
        if (j?.ok && j.sessionId && j.token) saveSess({ sessionId: j.sessionId, token: j.token }, owner);
        if (owner !== profile) return;
        if (usedTs) resetTurnstileWidget();
        if (!j || !j.ok) {
          if (j?.code === 'SESSION_CLOSED' && requested) {
            archive(owner, requested);
            if (!sess) showToast('对话已结束，草稿已保留，请重新发送');
            return;
          }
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
    function backOneLevel() {
      if (imgZoom.classList.contains('show')) closeZoom();
      else if (historyView) historyBack();
      else closeChat();
    }
    // Browsers can make a second native dialog cancel event non-cancelable.
    // Handle Escape inside the sheet first so it steps through the nested views.
    chatWrap.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.isComposing || endDialog.open) return;
      if (!historyView && !imgZoom.classList.contains('show')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) backOneLevel();
    });
    chatWrap.addEventListener('cancel', function (e) {
      if (endDialog.open) return;
      e.preventDefault();
      backOneLevel();
    });
    chatWrap.addEventListener('close', function () {
      if (!chatWrap.open && chatOpen) closeChat();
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
      var accept = !historyView && !endDialog.open && !sheet.inert && sheet.contains(event.target);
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
      if (historyView || endDialog.open || sheet.inert || !sheet.contains(event.target)) return;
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
      if (chatOpen && !historyView) { pollMessages(false); startChatPoll(); }
      else if (needsStatus()) { refreshStatus(true); startStatusPoll(); }
    }
    function onEntryChange() {
      syncProfile();
      syncPolling();
    }
    window.addEventListener('storage', function (e) {
      if (e.key !== profile.key && e.key !== null) return;
      var other = readSession(profile.key);
      if (other?.sessionId !== sess?.sessionId) changeSession(other);
    });
    document.addEventListener('visibilitychange', syncPolling);
    var entryObserver = new MutationObserver(onEntryChange);
    entryObserver.observe(login, { attributes: true, attributeFilter: ['open'] });
    entryObserver.observe(entryChat, { attributes: true, attributeFilter: ['hidden'] });
    onEntryChange();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
