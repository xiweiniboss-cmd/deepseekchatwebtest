// 消息渲染、代码卡片、用量与回复操作
var $ = function(id){ return document.getElementById(id); };
var messages = []; // {role, content}
var aborter = null;
var sending = false;
var chatWorkMode = 'idle';
function setChatWorkMode(mode){
  if (chatWorkMode === mode) return;
  chatWorkMode = mode;
  window.dispatchEvent(new Event('cola-chat-work'));
}

// 简单 markdown：代码块（AI 消息渲染为文件卡片）+ 行内代码 + 换行
function escHtml(t){ return String(t||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
function escAttr(t){ return escHtml(t).replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }
var CODE_LANG_EXT = {
  js:'js', javascript:'js', mjs:'mjs', cjs:'cjs',
  ts:'ts', typescript:'ts', jsx:'jsx', tsx:'tsx',
  py:'py', python:'py', py3:'py',
  html:'html', htm:'html', css:'css', scss:'scss', sass:'sass', less:'less',
  json:'json', jsonc:'jsonc', xml:'xml', svg:'svg',
  md:'md', markdown:'md', txt:'txt', text:'txt', plaintext:'txt',
  sh:'sh', bash:'sh', zsh:'sh', shell:'sh',
  ps1:'ps1', powershell:'ps1', bat:'bat', cmd:'bat',
  sql:'sql', yaml:'yml', yml:'yml', toml:'toml', ini:'ini', conf:'conf', env:'env',
  java:'java', c:'c', h:'h', cpp:'cpp', cc:'cpp', cxx:'cpp', 'c++':'cpp', hpp:'hpp',
  cs:'cs', csharp:'cs', go:'go', golang:'go', rs:'rs', rust:'rs',
  php:'php', rb:'rb', ruby:'rb', swift:'swift', kt:'kt', kotlin:'kt',
  dart:'dart', lua:'lua', r:'r', vue:'vue', svelte:'svelte',
  dockerfile:'dockerfile', docker:'dockerfile', makefile:'mk', nginx:'conf', graphql:'graphql', gql:'graphql'
};
var CODE_LANG_DEF = {
  html:'index.html', css:'style.css', js:'script.js', ts:'index.ts',
  py:'main.py', json:'data.json', sh:'script.sh', sql:'query.sql',
  md:'README.md', yml:'config.yml', dockerfile:'Dockerfile', vue:'App.vue', svelte:'App.svelte'
};
function fmtFileSize(bytes){
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}
function sanitizeFileName(name){
  var s = String(name || '').trim().replace(/^['"`(\[]+|['"`)\]:：,，。;；]+$/g, '');
  s = s.replace(/\\/g, '/').split('/').pop() || '';
  s = s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '');
  return s.slice(0, 80);
}
function extractNameFromComment(firstLine){
  var line = String(firstLine || '').trim();
  if (!line) return '';
  var m = line.match(/^(?:\/\/|#|\/\*|<!--|--|;)\s*(?:file(?:name)?|文件(?:名)?)\s*[:：]?\s*([A-Za-z0-9_.\-\/]+\.[A-Za-z0-9]{1,10})\b/i);
  if (m) return sanitizeFileName(m[1]);
  m = line.match(/^(?:\/\/|#|\/\*|<!--|--|;)\s*([A-Za-z0-9_.\-\/]+\.[A-Za-z0-9]{1,10})\s*(?:\*\/|-->)?$/);
  if (m) return sanitizeFileName(m[1]);
  return '';
}
function extractNameFromBefore(beforeText){
  var lines = String(beforeText || '').trim().split('\n');
  var last = (lines[lines.length - 1] || '').trim();
  if (!last || last.length > 140) return '';
  var m = last.match(/`([A-Za-z0-9_.\-\/]+\.[A-Za-z0-9]{1,10})`/);
  if (m) return sanitizeFileName(m[1]);
  m = last.match(/(?:文件名?|保存为|创建|写入|file)\s*[:：]?\s*\*?\*?([A-Za-z0-9_.\-\/]+\.[A-Za-z0-9]{1,10})\*?\*?/i);
  if (m) return sanitizeFileName(m[1]);
  m = last.match(/^\*\*([A-Za-z0-9_.\-\/]+\.[A-Za-z0-9]{1,10})\*\*[:：]?$/);
  if (m) return sanitizeFileName(m[1]);
  return '';
}
function guessCodeFileName(info, code, beforeText, usedNames){
  var rawInfo = String(info || '').trim();
  var lang = '', fname = '';
  if (rawInfo) {
    var parts = rawInfo.split(/[\s:]+/).filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      if (!fname && /\.[A-Za-z0-9]{1,10}$/.test(parts[i]) && parts[i].indexOf('=') < 0) {
        fname = sanitizeFileName(parts[i]);
      } else if (!lang) {
        lang = parts[i].toLowerCase();
      }
    }
    var fm = rawInfo.match(/(?:filename|file|title)=["']?([^"'\s]+)["']?/i);
    if (fm) fname = sanitizeFileName(fm[1]);
  }
  if (!fname) {
    var firstLine = String(code || '').split('\n')[0] || '';
    fname = extractNameFromComment(firstLine);
  }
  if (!fname) fname = extractNameFromBefore(beforeText);
  var ext = CODE_LANG_EXT[lang] || '';
  if (!fname) {
    if (ext && CODE_LANG_DEF[ext]) fname = CODE_LANG_DEF[ext];
    else if (ext) fname = 'code.' + ext;
    else fname = 'code.txt';
  }
  var base = fname, suffix = '';
  var dot = fname.lastIndexOf('.');
  if (dot > 0) { base = fname.slice(0, dot); suffix = fname.slice(dot); }
  var finalName = fname, n = 2;
  while (usedNames[finalName.toLowerCase()]) {
    finalName = base + '-' + (n++) + suffix;
  }
  usedNames[finalName.toLowerCase()] = true;
  var badge = (suffix ? suffix.slice(1) : (ext || lang || 'TXT')).toUpperCase().slice(0, 6);
  var langLabel = lang ? lang.toUpperCase() : (suffix ? suffix.slice(1).toUpperCase() : 'CODE');
  return { name: finalName, badge: badge, langLabel: langLabel };
}
function renderCodeFileCard(info, rawCode, beforeText, usedNames, generating){
  var clean = String(rawCode || '').replace(/^\n+|\n+$/g, '');
  var meta = guessCodeFileName(info, clean, beforeText, usedNames);
  var lineCount = clean ? clean.split('\n').length : 0;
  var byteSize = 0;
  try { byteSize = new Blob([clean]).size; } catch(e) { byteSize = clean.length; }
  var sub = meta.langLabel + ' · ' + lineCount + ' 行 · ' + fmtFileSize(byteSize) + (generating ? ' · 生成中…' : '');
  var isSvg = /\.svg$/i.test(meta.name) || meta.badge === 'SVG';
  var isHtml = !isSvg && (/\.html?$/i.test(meta.name) || meta.badge === 'HTML' || meta.badge === 'HTM');
  var previewKind = isHtml ? 'html' : (isSvg ? 'svg' : '');
  var infoAct = previewKind && !generating ? 'preview' : 'toggle';
  var infoTitle = previewKind ? '点击预览网页内容' : '点击预览或收起代码';
  var dis = generating ? ' disabled' : '';
  var btns = previewKind
    ? '<button type="button" class="cf-btn cf-run" data-cf-act="preview"' + dis + '>预览网页</button>' +
      '<button type="button" class="cf-btn" data-cf-act="toggle">源码</button>' +
      '<button type="button" class="cf-btn" data-cf-act="copy"' + dis + '>复制</button>' +
      '<button type="button" class="cf-btn cf-dl" data-cf-act="download"' + dis + '>下载</button>'
    : '<button type="button" class="cf-btn" data-cf-act="toggle">预览</button>' +
      '<button type="button" class="cf-btn" data-cf-act="copy"' + dis + '>复制</button>' +
      '<button type="button" class="cf-btn cf-dl" data-cf-act="download"' + dis + '>下载</button>';
  var previewHtml = previewKind
    ? '<div class="code-file-preview">' +
        '<div class="code-file-pbar">' +
          '<span>' + (isSvg ? 'SVG 预览' : '网页预览') + '（沙箱隔离）</span>' +
          '<div class="pbar-acts">' +
            '<button type="button" data-cf-act="refresh">刷新</button>' +
            '<button type="button" data-cf-act="expand">放大</button>' +
            '<button type="button" data-cf-act="preview">收起</button>' +
          '</div>' +
        '</div>' +
        '<iframe class="code-file-frame" sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerpolicy="no-referrer"></iframe>' +
      '</div>'
    : '';
  return '<div class="code-file' + (generating ? ' generating' : '') + '" data-filename="' + escAttr(meta.name) + '"' + (previewKind ? ' data-preview-kind="' + previewKind + '"' : '') + '>' +
    '<div class="code-file-head">' +
      '<div class="code-file-badge">' + escHtml(meta.badge) + '</div>' +
      '<div class="code-file-info" data-cf-act="' + infoAct + '" title="' + infoTitle + '">' +
        '<div class="code-file-name">' + escHtml(meta.name) + '</div>' +
        '<div class="code-file-meta">' + escHtml(sub) + '</div>' +
      '</div>' +
      '<div class="code-file-btns">' + btns + '</div>' +
    '</div>' +
    previewHtml +
    '<div class="code-file-body"><pre><code>' + escHtml(clean) + '</code></pre></div>' +
  '</div>';
}
function downloadTextFile(filename, content){
  var blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = filename || 'code.txt';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
}
function copyPlainText(text, btn, successLabel, delay){
  if (!text) return;
  function done(){
    if (!btn) return;
    clearTimeout(btn._copyTimer);
    if (btn.classList.contains('copy-reply')) {
      var feedback = function(copied){
        btn.replaceChildren(chatGlyph(copied ? 'check' : 'copy'));
        btn.classList.toggle('copied',copied);
        btn.title = copied ? '已复制' : '复制';
        btn.setAttribute('aria-label',btn.title);
      };
      feedback(true);
      btn._copyTimer = setTimeout(function(){ feedback(false); },delay || 1500);
    } else {
      if (!btn._copyLabel) btn._copyLabel = btn.textContent;
      btn.textContent = successLabel || '已复制';
      btn._copyTimer = setTimeout(function(){ btn.textContent = btn._copyLabel; delete btn._copyLabel; }, delay || 1400);
    }
  }
  function fallback(){
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    try { if (document.execCommand('copy')) done(); } catch(e){}
    ta.remove();
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, fallback);
  } else fallback();
}
// 只在回答正文中排版标题和粗体。先转义原文，代码、用户输入和复制内容独立处理。
function chatProse(text, answer, lineStart){
  var safe = escHtml(text);
  if (!answer) return safe.replace(/\x60([^\x60\n]+)\x60/g, '<code>$1</code>');
  safe = safe.replace(/\x60([^\x60\n]+)\x60|\*\*([^*\x60\n\u0000]+)\*\*/g,function(_, code, bold){
    return code !== undefined ? '<code>' + code + '</code>' : '<strong>' + bold + '</strong>';
  });
  return safe.replace(/(^|\n)#{1,4}[ \t]+([^\n\u0000]+)(?:\n(?=\n))?/g,function(match, br, label){
    return !br && !lineStart ? match : br + '<strong class="answer-title">' + label + '</strong>';
  });
}
function md(t, opts){
  var raw = String(t || '');
  var asFiles = !!(opts && opts.asFiles);
  var streaming = !!(opts && opts.streaming);
  var blocks = [];
  var usedNames = Object.create(null);
  function putBlock(html){
    var token = '\u0000CB' + blocks.length + '\u0000';
    blocks.push(html);
    return token;
  }
  var work = raw.replace(/```([^\n`]*)\n([\s\S]*?)```/g, function(m, info, code, offset){
    if (asFiles) {
      var before = raw.slice(Math.max(0, offset - 200), offset);
      return putBlock(renderCodeFileCard(info, code, before, usedNames, false));
    }
    return putBlock('<pre><code>' + escHtml(code.replace(/^\n+|\n+$/g,'')) + '</code></pre>');
  });
  if (asFiles && streaming) {
    var openMatch = work.match(/```([^\n`]*)\n([\s\S]*)$/);
    if (openMatch) {
      var idx = openMatch.index;
      var beforeOpen = work.slice(Math.max(0, idx - 200), idx);
      work = work.slice(0, idx) + putBlock(renderCodeFileCard(openMatch[1], openMatch[2], beforeOpen, usedNames, true));
    }
  }
  var esc = chatProse(work,asFiles,true);
  esc = esc.replace(/\u0000CB(\d+)\u0000/g, function(m, idx){ return blocks[Number(idx)] || ''; });
  return esc;
}
function makeStreamingRenderer(container){
  var usedNames = Object.create(null);
  var openMarker = new RegExp(String.fromCharCode(96).repeat(3) + '([^\n\x60]*)\n', 'g');
  var closeMarker = String.fromCharCode(96).repeat(3);
  var draft = document.createElement('div');
  draft.style.display = 'contents';
  container.appendChild(draft);
  var cursor = 0, current = null, draftValue = null, complete = false;
  var lineStart = true;
  function plain(text){ return chatProse(text,true,lineStart); }
  function insert(html){
    if (!html) return null;
    var template = document.createElement('template');
    template.innerHTML = html;
    var first = template.content.firstElementChild;
    container.insertBefore(template.content, draft);
    return first;
  }
  function showPlain(value){
    if (value === draftValue) return;
    draftValue = value;
    draft.innerHTML = plain(value);
  }
  return { render: function(raw, final){
    if (complete) return;
    while (cursor < raw.length || current) {
      if (current) {
        var end = raw.indexOf(closeMarker, current.search);
        if (end !== -1) {
          var opened = draft.firstElementChild && draft.firstElementChild.classList.contains('open');
          var card = insert(renderCodeFileCard(current.info, raw.slice(current.body, end), current.before, usedNames, false));
          if (card && opened) {
            card.classList.add('open');
            var toggle = card.querySelector('[data-cf-act="toggle"]:not(.code-file-info)');
            if (toggle) toggle.textContent = '收起';
          }
          cursor = end + closeMarker.length;
          lineStart = false;
          current = null;
          draftValue = null;
          showPlain('');
          continue;
        }
        if (final) {
          insert(plain(raw.slice(cursor)));
          current = null;
          cursor = raw.length;
          break;
        }
        current.search = Math.max(current.body, raw.length - closeMarker.length + 1);
        if (!current.node) {
          draft.innerHTML = renderCodeFileCard(current.info, '', current.before, Object.assign(Object.create(null), usedNames), true);
          current.node = document.createTextNode('');
          draft.querySelector('.code-file-body code').appendChild(current.node);
          draftValue = null;
        }
        if (raw.length > current.painted) {
          var addition = raw.slice(current.painted);
          if (!current.node.length) addition = addition.replace(/^\n+/, '');
          current.node.appendData(addition);
          current.painted = raw.length;
        }
        return;
      }
      openMarker.lastIndex = cursor;
      var opener = openMarker.exec(raw);
      if (!opener) {
        var lastLine = final ? raw.length : Math.max(cursor, raw.lastIndexOf('\n') + 1);
        if (!final) {
          // 标题之后的空行只留一份间距，等下一片到达再提交最后一个换行。
          if (lastLine === raw.length && raw.endsWith('\n')) {
            var prior = raw.lastIndexOf('\n',lastLine - 2) + 1;
            if (prior >= cursor && raw[prior] === '#') lastLine = prior;
          }
          // 只保留一个可能尚未闭合的行尾，已提交的文字和文件节点不再重建。
          var suffix = raw.slice(lastLine);
          var marker = suffix.search(/[\x60*]/);
          if (suffix[0] === '#' && (lastLine === 0 || raw[lastLine - 1] === '\n')) marker = 0;
          lastLine = marker < 0 ? raw.length : lastLine + marker;
          // Don't split a UTF-16 surrogate pair between two DOM text nodes.
          var endCode = raw.charCodeAt(lastLine - 1);
          if (lastLine > cursor && endCode >= 0xd800 && endCode <= 0xdbff) lastLine--;
        }
        insert(plain(raw.slice(cursor, lastLine)));
        cursor = lastLine;
        lineStart = !cursor || raw[cursor - 1] === '\n';
        showPlain(raw.slice(cursor));
        break;
      }
      insert(plain(raw.slice(cursor, opener.index)));
      cursor = opener.index;
      lineStart = !cursor || raw[cursor - 1] === '\n';
      var body = openMarker.lastIndex;
      current = { info: opener[1], body: body, painted: body, search: body,
        before: raw.slice(Math.max(0, cursor - 200), cursor), node: null };
      showPlain('');
    }
    if (final) { complete = true; draft.remove(); }
  } };
}
function buildPreviewDoc(kind, code){
  if (kind === 'svg') {
    return '<!DOCTYPE html><html><head><meta charset="UTF-8"><style>html,body{margin:0;height:100%;display:grid;place-items:center;background:#12131c;overflow:auto}svg{max-width:100%;max-height:100%}</style></head><body>' + code + '</body></html>';
  }
  return code;
}
$('chat').addEventListener('click', function(e){
  var actEl = e.target && e.target.closest ? e.target.closest('[data-cf-act]') : null;
  if (!actEl) return;
  var card = actEl.closest('.code-file');
  if (!card) return;
  e.stopPropagation();
  var act = actEl.getAttribute('data-cf-act');
  var codeEl = card.querySelector('.code-file-body code');
  var code = codeEl ? codeEl.textContent : '';
  var fname = card.getAttribute('data-filename') || 'code.txt';
  var kind = card.getAttribute('data-preview-kind') || '';
  var frame = card.querySelector('.code-file-frame');
  var tbtn = card.querySelector('button[data-cf-act="toggle"]');
  var pbtn = card.querySelector('.code-file-btns button[data-cf-act="preview"]');
  if (act === 'toggle') {
    if (card.classList.contains('preview-open')) {
      card.classList.remove('preview-open');
      if (frame) frame.removeAttribute('srcdoc');
      if (pbtn) pbtn.textContent = '预览网页';
    }
    var open = card.classList.toggle('open');
    if (tbtn) tbtn.textContent = open ? '收起' : (kind ? '源码' : '预览');
  } else if (act === 'preview') {
    if (!kind || !frame || card.classList.contains('generating')) return;
    if (card.classList.contains('open')) {
      card.classList.remove('open');
      if (tbtn) tbtn.textContent = '源码';
    }
    var popen = card.classList.toggle('preview-open');
    if (popen) {
      frame.srcdoc = buildPreviewDoc(kind, code);
      if (pbtn) pbtn.textContent = '收起预览';
    } else {
      frame.removeAttribute('srcdoc');
      if (pbtn) pbtn.textContent = '预览网页';
    }
  } else if (act === 'refresh') {
    if (kind && frame && card.classList.contains('preview-open')) {
      frame.srcdoc = buildPreviewDoc(kind, code);
    }
  } else if (act === 'expand') {
    var tall = card.classList.toggle('preview-tall');
    actEl.textContent = tall ? '还原' : '放大';
  } else if (act === 'copy') {
    copyPlainText(code, actEl);
  } else if (act === 'download') {
    downloadTextFile(fname, code);
  }
});
function fmtTokRate(toks, ms){
  toks = Number(toks); ms = Number(ms);
  if (!isFinite(toks) || !isFinite(ms) || toks <= 0 || ms < 50) return '';
  var r = toks / (ms / 1000);
  if (!isFinite(r) || r <= 0) return '';
  var label = (r >= 100 ? String(Math.round(r)) : r >= 10 ? r.toFixed(1) : r.toFixed(2)) + ' tok/s';
  return label;
}
var lastTokRateDetail = null;
function publishTokRate(detail){
  lastTokRateDetail = detail || null;
  try { window.dispatchEvent(new CustomEvent('cola-tok-rate', { detail: lastTokRateDetail })); } catch(e){}
}
window.colaTokRate = function(){ return lastTokRateDetail; };
// 桌宠仍可读取速率，顶栏不再展示重复数据。
function setDialogRate(toks, ms, approx){
  var label = fmtTokRate(toks, ms);
  var text = label ? (approx ? '约 ' : '速率 ') + label : '';
  if (text === (lastTokRateDetail ? lastTokRateDetail.label : '')) return;
  publishTokRate(label ? {label:text, approx:!!approx} : null);
}
function refreshDialogRate(){
  for (var i = messages.length - 1; i >= 0; i--) {
    var m = messages[i];
    if (m && m.role === 'assistant' && m.toks && m.ms && fmtTokRate(m.toks, m.ms)) {
      setDialogRate(m.toks, m.ms);
      return;
    }
  }
  setDialogRate();
}
function setMsgSpeed(div, toks, ms, silent){
  if (!div) return;
  var label = fmtTokRate(toks, ms);
  if (!label) return;
  var tm = div.querySelector('.mtime');
  if (!tm) return;
  var el = tm.querySelector('.mspeed');
  if (!el) {
    el = document.createElement('span');
    el.className = 'mspeed';
    el.title = '生成速度';
    tm.appendChild(el);
  }
  el.textContent = label;
  if (!silent) setDialogRate(toks, ms);
}
function validChatReceipt(receipt){
  return receipt && Number.isSafeInteger(receipt.inputTokens) && receipt.inputTokens >= 0 &&
    Number.isSafeInteger(receipt.costMicros) && receipt.costMicros >= 0;
}
function formatReceiptCost(receipt){
  return '¥' + (receipt.costMicros / 1000000).toLocaleString('zh-CN', { minimumFractionDigits:2, maximumFractionDigits:6 });
}
// 图形固定在页面内，消息内容和文件名不能参与构造图标。
var chatPaths = {
  conversation:'M7 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 3v-3Z',
  current:'M7 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 3v-3ZM8 11h.1m3.9 0h.1m3.9 0h.1',
  trash:'M4 6.5h16M9 6V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6m-9.5.5.9 12.2A2.4 2.4 0 0 0 8.8 21h6.4a2.4 2.4 0 0 0 2.4-2.3l.9-12.2M10 10v7m4-7v7',
  search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  signal:'M2 12h3m3-4v8m4-13v18m4-14v10m3-5h3',
  copy:'M6 8h8a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 14 21H6a2.5 2.5 0 0 1-2.5-2.5v-8A2.5 2.5 0 0 1 6 8ZM8.5 8V5A2.5 2.5 0 0 1 11 2.5h7.5A2.5 2.5 0 0 1 21 5v8a2.5 2.5 0 0 1-2.5 2.5h-2',
  vote:'M4 14H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1l3-5c1-1.5 3-.3 2.5 2L9 6.5h2.5A2 2 0 0 1 13.4 9l-1 3.5A2 2 0 0 1 10.5 14H4V7m16 3h1a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-1l-3 5c-1 1.5-3 .3-2.5-2l.5-2.5h-3M20 17v-7h-4',
  listen:'M2 9a1.5 1.5 0 0 1 1.5-1.5H7l5-4v17l-5-4H3.5A1.5 1.5 0 0 1 2 15ZM16 8a6 6 0 0 1 0 8m4-10a9 9 0 0 1 0 12',
  stop:'M6 6h12v12H6z',
  more:'M5 12h.01M12 12h.01M19 12h.01',
  check:'m4 12 5 5L20 6',
  retry:'M3 4v6h6M3.4 10a9 9 0 1 1 .9 7',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  chevron:'m6 9 6 6 6-6',
  web:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18',
  forward:'M4 12h15m-6-6 6 6-6 6',
  warning:'M12 8v5m0 3v.1M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0'
};
function chatGlyph(name){
  var svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  var path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',chatPaths[name]);
  svg.appendChild(path);
  return svg;
}
function chatAction(icon, label, showLabel){
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'act-btn';
  button.appendChild(chatGlyph(icon));
  if (showLabel) button.append(label);
  else {
    button.title = label;
    button.setAttribute('aria-label',label);
  }
  return button;
}
function addMsgReceipt(div, receipt){
  var bar = div.querySelector('.reply-more');
  if (!bar) return;
  if (!validChatReceipt(receipt)) {
    var missing = document.createElement('span');
    missing.className = 'musage';
    missing.textContent = '用量和费用未返回';
    bar.appendChild(missing);
    return;
  }
  var cost = formatReceiptCost(receipt);
  var input = receipt.inputTokens.toLocaleString('zh-CN') + ' tokens';
  var hasTotal = Number.isSafeInteger(receipt.totalTokens) && receipt.totalTokens >= receipt.inputTokens;
  var total = hasTotal ? receipt.totalTokens.toLocaleString('zh-CN') + ' tokens' : '';
  var more = document.createElement('button');
  more.type = 'button';
  more.className = 'musage';
  more.title = '查看用量详情';
  more.setAttribute('aria-expanded','false');
  more.setAttribute('aria-label','用量详情，' + (hasTotal ? '总用量 ' + total : '上下文 ' + input) + '，额度消耗 ' + cost);
  more.append((hasTotal ? total : '上下文 ' + input) + ' · ' + cost,chatGlyph('chevron'));
  var detail = document.createElement('dl');
  detail.className = 'usage-detail';
  detail.hidden = true;
  function row(label, value){
    var key = document.createElement('dt'), data = document.createElement('dd');
    key.textContent = label;
    data.textContent = value;
    detail.append(key,data);
  }
  row('上下文',input);
  if (hasTotal) row('总用量',total);
  row('额度消耗',cost);
  more.onclick = function(){
    var follow = chatNearEnd();
    detail.hidden = !detail.hidden;
    more.setAttribute('aria-expanded',String(!detail.hidden));
    more.title = detail.hidden ? '查看用量详情' : '收起用量详情';
    if (follow) scrollChatToEnd();
  };
  bar.appendChild(more);
  bar.appendChild(detail);
}
function addMsg(role, html, ts, msgIdx, meta, batch){
  var d = document.createElement('article');
  d.className = 'msg ' + role;
  d.setAttribute('aria-label',role === 'ai' ? 'DeepSeek 回复' : '我的消息');
  if (html) {
    var content = document.createElement('div');
    content.className = 'msg-body';
    content.innerHTML = html;
    d.appendChild(content);
  }
  if (role === 'ai' || ts) {
    var tm = document.createElement('div');
    tm.className = 'mtime';
    if (role === 'ai') {
      var name = document.createElement('strong');
      name.append(chatGlyph('signal'),'DeepSeek');
      var modelLabel = modelNameFor(meta?.model);
      if (modelLabel) {
        var tag = document.createElement('span');
        tag.className = 'msg-model';
        tag.textContent = modelLabel;
        name.appendChild(tag);
        d.setAttribute('aria-label','DeepSeek ' + modelLabel + ' 回复');
      }
      tm.appendChild(name);
    }
    if (ts) {
      var clock = document.createElement('span');
      clock.className = 'mclock';
      clock.textContent = fmtTime(ts);
      tm.appendChild(clock);
    }
    if (role === 'ai') d.prepend(tm);
    else d.appendChild(tm);
  }
  if (role === 'ai' && typeof msgIdx === 'number') attachActions(d, msgIdx);
  if (meta?.toks && meta.ms) setMsgSpeed(d, meta.toks, meta.ms, !!batch);
  if (!batch) d.classList.add('arriving');
  (batch || $('chat')).appendChild(d);
  if (!batch) scrollChatToEnd();
  return d;
}
function chatNearEnd(){
  var chat = $('chat');
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 44;
}
function scrollChatToEnd(){ var chat = $('chat'); chat.scrollTop = chat.scrollHeight; }
var replyVotes = new WeakMap();
var readingReply = null;
function stopReading(){
  if (!readingReply) return;
  readingReply.reset();
  window.speechSynthesis.cancel();
}
window.addEventListener('pagehide',stopReading);
function readReply(idx, button){
  var same = readingReply && readingReply.button === button;
  stopReading();
  if (same) return;
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
    fbToast('当前浏览器不支持朗读');
    return;
  }
  var text = msgText(idx).trim();
  if (!text) return;
  // Long replies can exceed the browser's utterance limit.
  var chunks = text.match(/.{1,180}(?:[。！？.!?，,；;\s]|$)|.{1,180}/gsu);
  var lang = /[一-鿿]/.test(text) ? 'zh-CN' : 'en-US';
  var next = 0;
  var session = {button, reset};
  function speakNext(){
    if (readingReply !== session) return;
    if (next === chunks.length) return reset();
    var speech = new SpeechSynthesisUtterance(chunks[next++]);
    session.speech = speech;
    speech.lang = lang;
    speech.onend = speakNext;
    speech.onerror = function(){
      if (readingReply !== session) return;
      reset();
      fbToast('无法朗读，请检查设备的语音设置');
    };
    window.speechSynthesis.speak(speech);
  }
  function reset(){
    if (readingReply !== session) return;
    readingReply = null;
    button.replaceChildren(chatGlyph('listen'));
    button.setAttribute('aria-label',button.title = '朗读');
  }
  readingReply = session;
  button.replaceChildren(chatGlyph('stop'));
  button.setAttribute('aria-label',button.title = '停止朗读');
  speakNext();
}
var pendingVotes = new WeakSet();
async function submitReplyVote(conv,message,label){
  var token = authToken;
  if (!token) throw new Error('请登录后评价');
  // A fresh reply may still be waiting for the debounced history save.
  if (conv.flight) await conv.flight;
  if (conv.pending && !conv.conflict && token === authToken) await flushConversation(conv);
  if (token !== authToken || conv.deleted) return;
  if (!conv.id || conv.pending || conv.conflict || !Number.isInteger(conv.cloudVersion))
    throw new Error('对话未同步，请稍后重试或重新打开对话');
  var index = conv.messages.slice(-60).indexOf(message);
  if (index < 0) throw new Error('这条回复已不在云端历史中');
  var value = replyVotes.get(message) === label ? 0 : label === '点赞' ? 1 : -1;
  var controller = new AbortController();
  var timer = setTimeout(function(){controller.abort();},15000);
  try {
    var res = await fetch('/api/reply-vote',{method:'POST',headers:authHeaders(),signal:controller.signal,
      body:JSON.stringify({id:conv.id,version:conv.cloudVersion,index,t:message.t,vote:value})});
    var result = await res.json();
    if (token !== authToken || conv.deleted) return;
    if (!res.ok || !result.ok || result.vote !== value) throw new Error(result.error || '评价未确认，请重试');
    if (value) replyVotes.set(message,label);
    else replyVotes.delete(message);
    if (conv === activeConv) fbToast(value ? '已' + label : '已撤销评价');
  } finally { clearTimeout(timer); }
}
function attachActions(div, idx){
  if (!div || div.querySelector('.msg-actions')) return;
  var bar = document.createElement('div');
  bar.className = 'msg-actions';
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label','回复操作');
  var cb = chatAction('copy','复制');
  cb.classList.add('copy-reply');
  cb.onclick = function(){ copyMsg(idx, cb); };
  var vote = chatAction('vote','评价回复');
  var listen = chatAction('listen','朗读');
  listen.onclick = function(){ readReply(idx,listen); };
  var more = chatAction('more','更多');
  more.classList.add('reply-dots');
  bar.append(cb,vote,listen,more);

  var choices = document.createElement('div');
  choices.className = 'reply-choices';
  var extra = document.createElement('div');
  extra.className = 'reply-more';
  function expand(target){
    var follow = bar.isConnected && chatNearEnd();
    choices.hidden = target !== choices;
    extra.hidden = target !== extra;
    vote.setAttribute('aria-expanded',String(!choices.hidden));
    more.setAttribute('aria-expanded',String(!extra.hidden));
    if (follow) scrollChatToEnd();
  }
  expand(null);
  vote.onclick = function(){ expand(choices.hidden ? choices : null); };
  more.onclick = function(){ expand(extra.hidden ? extra : null); };
  bar.onkeydown = function(e){
    if (e.key !== 'Escape' || (extra.hidden && choices.hidden)) return;
    (extra.hidden ? vote : more).focus();
    expand(null);
    e.stopPropagation();
  };
  function showVote(){
    var selected = replyVotes.get(messages[idx]);
    vote.classList.toggle('rated',!!selected);
    vote.setAttribute('aria-label',vote.title = selected ? '已' + selected + '，修改评价' : '评价回复');
    for (var option of choices.querySelectorAll('button')) option.setAttribute('aria-pressed',String(option.textContent === selected));
  }
  ['点赞','点踩'].forEach(function(label){
    var option = document.createElement('button');
    option.type = 'button';
    option.className = 'act-btn';
    option.textContent = label;
    option.onclick = async function(){
      var conv = activeConv, message = messages[idx];
      if (!message || pendingVotes.has(message)) return;
      pendingVotes.add(message);
      for (const button of choices.querySelectorAll('button')) button.disabled = true;
      try {
        await submitReplyVote(conv,message,label);
        if (conv === activeConv && bar.isConnected) {
          showVote();
          expand(null);
          vote.focus({preventScroll:true});
        }
      } catch (err) {
        if (conv === activeConv) fbToast(err instanceof TypeError || err.name === 'AbortError' ? '网络异常，评价未确认，请重试' : err.message);
      } finally {
        pendingVotes.delete(message);
        for (const button of choices.querySelectorAll('button')) button.disabled = false;
      }
    };
    choices.appendChild(option);
  });
  var notice = document.createElement('small');
  notice.textContent = '管理员可查看你的评价及本轮问答，再次点选可撤销。';
  choices.appendChild(notice);
  showVote();
  bar.append(choices,extra);
  var rb = chatAction('retry','重新回答',true);
  rb.onclick = function(){ regenMsg(idx); };
  extra.appendChild(rb);
  var cards = div.querySelectorAll('.code-file');
  if (cards.length >= 2) {
    var db = chatAction('download','下载全部 (' + cards.length + ')',true);
    db.onclick = function(){
      cards.forEach(function(card, k){
        var cEl = card.querySelector('.code-file-body code');
        var fn = card.getAttribute('data-filename') || ('code-' + (k + 1) + '.txt');
        setTimeout(function(){ downloadTextFile(fn, cEl ? cEl.textContent : ''); }, k * 140);
      });
    };
    extra.appendChild(db);
  }
  div.appendChild(bar);
}
function msgText(idx){
  var m = messages[idx];
  if (!m) return '';
  if (Array.isArray(m.content)) {
    return m.content.map(function(p){ return p.type === 'text' ? String(p.text || '') : '[图片]'; }).join('\n');
  }
  return String(m.content || '');
}
function copyMsg(idx, btn){
  copyPlainText(msgText(idx), btn);
}
function regenMsg(idx){
  if (sending || balancePauseTimer) return;
  var ai = messages[idx];
  if (ai?.role !== 'assistant' || messages[idx - 1]?.role !== 'user') return;
  if (confirm('重新生成这条回答？')) doSend({replaceIndex:idx, replaceMessage:ai});
}
function fmtTime(t){
  var d = new Date(t);
  var now = new Date();
  var hm = d.getHours() + ':' + ('0'+d.getMinutes()).slice(-2);
  if (d.toDateString() === now.toDateString()) return hm;
  return (d.getMonth()+1) + '-' + d.getDate() + ' ' + hm;
}
function showErr(t){
  var d = document.createElement('div');
  d.className = 'err'; d.textContent = t;
  var follow = chatNearEnd();
  $('chat').appendChild(d);
  if (follow) scrollChatToEnd();
}
