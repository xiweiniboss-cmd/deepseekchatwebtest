// 可乐站对话区增强。只在已登录时加载，不接触鉴权、发送、账单或历史保存队列。
const byId = id => document.getElementById(id);
const chat = byId('chat');
const field = byId('input');
const jump = byId('jumpLatest');
const motion = matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
const canMove = () => motion.matches && !document.hidden && !navigator.connection?.saveData;

function chatAvailable() {
  return authToken && byId('loginWrap').classList.contains('hide') &&
    !document.querySelector('dialog[open], #noticeWrap.show, .cl-pet-feedback-open') &&
    !byId('dsh-closure-pet-settings')?.getClientRects().length;
}

// 与 cmdk 一样允许用快捷键直接检索。原生 dialog 负责焦点边界和关闭后还原。
document.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented || event.altKey || event.shiftKey ||
      !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
  if (byId('histWrap').open) {
    event.preventDefault();
    byId('histSearch').select();
  } else if (chatAvailable()) {
    event.preventDefault();
    if (byId('thinkBox').classList.contains('open')) setEffortCard(false);
    if (!byId('siteLoadPanel').hidden) setSiteLoadOpen(false);
    openHist();
    byId('histSearch').focus();
  }
});

// 桌面版模型选择快捷键。输入法组词、其他弹窗及登录界面保持原有按键行为。
document.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey) ||
      !event.shiftKey || event.key.toLowerCase() !== 'm' || !chatAvailable()) return;
  event.preventDefault();
  if (!event.repeat) setEffortCard(!byId('thinkBox').classList.contains('open'), true);
});

// 图标是固定路径。示例只写入本地草稿，永不自动发送。
const starters = [
  [
    ['write', '润色文字', '改写得更自然', '请帮我润色下面这段话，保留原意，语气自然一些。\n'],
    ['code', '看懂代码', '逐步讲解思路', '请逐步解释这段代码，并举一个输入和输出的例子。\n'],
    ['map', '规划旅行', '安排两天一夜', '帮我规划一次两天一夜的周末旅行。请先问我出发地、预算和偏好。'],
    ['idea', '灵感碰撞', '打开新思路', '和我一起想 5 个有趣的创意，每个都给出可以马上尝试的第一步。主题是']
  ],
  [
    ['idea', '学习新知', '从一个比喻开始', '请用生活里的例子解释这个概念，再出一道小题帮我检查理解。\n'],
    ['write', '整理纪要', '梳理决定和待办', '请将下面的会议记录整理成关键决定和待办事项，标出缺失的信息。\n'],
    ['code', '排查报错', '找出可能的原因', '请帮我定位下面这段报错的原因，列出验证和修复步骤。\n'],
    ['map', '准备晚餐', '用冰箱里的食材', '请用我现有的食材设计一顿半小时内能完成的晚餐。食材有']
  ],
  [
    ['map', '制定计划', '拆成每天的小目标', '请帮我把下面的目标拆成一周计划，每天安排一个能完成的小任务。\n'],
    ['code', '写个网页', '从小工具开始', '请用一份可以直接打开的 HTML 文件制作一个番茄钟，支持暂停和重置。'],
    ['idea', '模拟面试', '逐题练习与反馈', '请做我的模拟面试官，每次只问一个问题，等我回答后再点评。我想应聘的岗位是'],
    ['write', '翻译文本', '地道的中英表达', '请把下面的文字翻译成自然的英文，并指出两个值得学习的表达。\n']
  ]
];
const symbols = {
  write: 'M4 20l5-1L21 7l-4-4L5 15l-1 5Zm10-14 4 4M4 20h15',
  code: 'm7 6-5 6 5 6M17 6l5 6-5 6M14 3l-4 18',
  map: 'm3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15',
  idea: 'M10 18h4m-3 3h2M9 15c0-2-4-3-4-7a7 7 0 0 1 14 0c0 4-4 5-4 7M12 15V9m-2 0 2 2 2-2',
  refresh: 'M3 5v6h6M3 11a9 9 0 0 1 16-5M21 19v-6h-6m6 0a9 9 0 0 1-16 5',
  arrow: 'M6 18 18 6M7 6h11v11'
};
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path = document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('viewBox','0 0 24 24');
  path.setAttribute('d',symbols[key]);
  svg.append(path);
  return svg;
}
let batch = 0;
function addStarters() {
  const host = chat.querySelector('.ds-welcome');
  if (!host || host.querySelector('.starters') || !host.querySelector('.ds-wl-logo')) return;
  host.removeAttribute('aria-hidden');
  host.querySelector('.ds-wl-line').setAttribute('aria-hidden','true');
  const panel = document.createElement('section');
  panel.className = 'starters';
  panel.setAttribute('aria-label','提问建议');
  const grid = document.createElement('div');
  grid.className = 'starter-grid';
  const shuffle = document.createElement('button');
  shuffle.type = 'button';
  shuffle.className = 'starter-shuffle';
  shuffle.append(icon('refresh'),'换一组');
  let previous = '';
  function draw() {
    const choices = starters[batch];
    grid.replaceChildren(...choices.map(([key,title,caption,prompt],i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'starter starter-' + key;
      button.title = prompt;
      button.style.setProperty('--i',i);
      const label = document.createElement('span');
      const note = document.createElement('small');
      note.textContent = caption;
      label.append(title,note);
      button.append(icon(key),label,icon('arrow'));
      button.addEventListener('click', () => {
        if (!chatAvailable() || !host.isConnected) return;
        // 未编辑的示例可以直接替换。用户自己输入的内容始终保留。
        if (!field.value || field.value === previous) {
          field.value = prompt;
          previous = prompt;
        } else {
          field.value += (field.value.endsWith('\n') ? '' : '\n') + prompt;
          previous = '';
        }
        field.focus({preventScroll:true});
        field.setSelectionRange(field.value.length,field.value.length);
        field.dispatchEvent(new Event('input',{bubbles:true}));
        field.scrollTop = field.scrollHeight;
      });
      return button;
    }));
  }
  shuffle.addEventListener('click', () => {
    batch = (batch+1) % starters.length;
    draw();
    if (canMove()) shuffle.firstChild.animate?.([{rotate:'-150deg'},{rotate:'0deg'}],
      {duration:310,easing:'cubic-bezier(.19,.91,.24,1)'});
  });
  draw();
  panel.append(grid,shuffle);
  host.append(panel);
}

// 不监听逐字输出。只有用户滚动、对话切换或视口改变时才检查位置。
let pendingFrame = 0;
function updateJump() {
  if (pendingFrame) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    jump.hidden = chatNearEnd() || !chat.querySelector('.msg');
  });
}
chat.addEventListener('scroll',updateJump,{passive:true});
if (window.ResizeObserver) new ResizeObserver(updateJump).observe(chat);
jump.addEventListener('click', () => {
  // 输出中的目标高度持续变化，用即时定位恢复跟随，避免停在旧的末尾。
  if (sending || !canMove()) scrollChatToEnd();
  else chat.scrollTo({top:chat.scrollHeight,behavior:'smooth'});
});
new MutationObserver(() => {
  addStarters();
  updateJump();
}).observe(chat,{childList:true});
document.addEventListener('visibilitychange', () => { if (!document.hidden) addStarters(); });
addStarters();
updateJump();

// 拖入或粘贴图片与“+”共用同一个选择、压缩及会话切换保护流程。
const dropArea = byId('inputWrap');
function hasFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}
function takeImage(files) {
  if (files.length !== 1 || !files[0].type.startsWith('image/')) {
    fbToast('请一次选择一张图片');
  } else if (pendingImage || imageBusy) {
    fbToast('已有图片，请先移除再添加');
  } else {
    selectImage(files[0]);
  }
}
function clearDrop() { dropArea.classList.remove('is-dropping'); }
function inComposer(event) {
  return !event.defaultPrevented && hasFiles(event) &&
    (chat.contains(event.target) || byId('inputBar').contains(event.target)) && chatAvailable();
}
document.addEventListener('dragover', event => {
  if (!inComposer(event)) { clearDrop(); return; }
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  dropArea.classList.add('is-dropping');
});
document.addEventListener('dragleave', event => { if (!event.relatedTarget) clearDrop(); });
window.addEventListener('blur',clearDrop);
document.addEventListener('dragend',clearDrop);
document.addEventListener('drop', event => {
  clearDrop();
  if (!inComposer(event)) return;
  event.preventDefault();
  takeImage(event.dataTransfer.files);
});
field.addEventListener('paste', event => {
  const data = event.clipboardData;
  if (!chatAvailable() || !data?.files.length || data.getData('text/plain')) return;
  event.preventDefault();
  takeImage(data.files);
});

// 压力面板只在可见且数值变化时滚动。真实文本即时更新，旧数字仅用于装饰。
for (const id of ['sitePressureScore','loadActiveTasks','loadOnline','registrationCount']) {
  const node = byId(id);
  let previous = node.textContent;
  new MutationObserver(() => {
    const next = node.textContent;
    if (previous === next) return;
    const old = previous;
    previous = next;
    if (byId('siteLoadPanel').hidden || !canMove() || !node.animate || !/^\d+$/.test(old) || !/^\d+$/.test(next)) return;
    const down = Number(old) > Number(next);
    const before = old.padStart(next.length).slice(-next.length);
    node.replaceChildren(...Array.from(next,(digit,i) => {
      if (before[i] === digit) return document.createTextNode(digit);
      const slot = document.createElement('span');
      const roll = document.createElement('span');
      slot.className = 'pressure-digit';
      roll.textContent = digit;
      const ghost = document.createElement('span');
      ghost.setAttribute('aria-hidden','true');
      ghost.dataset.old = before[i];
      ghost.style.top = down ? '100%' : '-100%';
      roll.append(ghost);
      slot.append(roll);
      roll.animate([{transform:'translateY('+(down?'-':'')+'100%)'},{transform:'none'}],
        {duration:280,easing:'cubic-bezier(.19,.91,.24,1)'}).onfinish = () => {
          if (slot.isConnected) slot.replaceWith(digit);
        };
      return slot;
    }));
  }).observe(node,{childList:true});
}
