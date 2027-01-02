// Presentation only. Account state and quota boundaries live in account.js.
window.colaQuota = (function(){
  'use strict';
  const modal = document.getElementById('userModal');
  const refresh = document.getElementById('balanceRefresh');
  // Share the original glass tube artwork and SVG definitions.
  const frame = document.querySelector('#balanceRow .credit-frame').cloneNode(true);
  frame.querySelector('defs').remove();
  frame.querySelector('progress').id = 'shortMeter';
  frame.querySelector('progress').setAttribute('aria-label','5 小时剩余比例');
  frame.querySelector('.quota-fill').id = 'shortFill';
  frame.querySelector('progress').setAttribute('aria-describedby','shortSchedule');
  document.getElementById('shortSchedule').before(frame);
  let checkTimer, manual = false;

  const rows = ['shortNext','shortFull','weekReset'].map(id=>document.getElementById(id));
  const dateOptions = {
    timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  };
  const dateFormat = new Intl.DateTimeFormat('zh-CN',dateOptions);
  const preciseFormat = new Intl.DateTimeFormat('zh-CN',{...dateOptions,second:'2-digit'});
  let tick;

  function remaining(ms) {
    if (ms <= 60000) return Math.ceil(ms/1000)+' 秒';
    const minutes = Math.ceil(ms/60000);
    const hours = Math.floor(minutes/60);
    return [hours && hours+' 小时', minutes%60 && minutes%60+' 分'].filter(Boolean).join(' ');
  }

  function clearTimes(){
    clearTimeout(tick);
    for (const row of rows) {
      row.parentElement.hidden = true;
      row.hidden = true;
      row.querySelector('span').textContent = '';
      const time = row.querySelector('time');
      time.textContent = '';
      time.removeAttribute('datetime');
      time.removeAttribute('title');
    }
  }

  function showTimes(data, stamp){
    clearTimes();
    const deadlines = [];
    function add(row, target, action, format=dateFormat){
      if (!Number.isSafeInteger(target) || target <= data.serverTime) return;
      const time = row.querySelector('time');
      time.dateTime = new Date(target).toISOString();
      time.title = '北京时间 '+preciseFormat.format(target);
      time.textContent = format.format(target);
      row.parentElement.hidden = false;
      row.hidden = false;
      deadlines.push({label:row.querySelector('span'),target,action});
    }
    const short = data.fiveHour;
    if (short && short.balanceMicros < short.limitMicros) {
      const multiple = short.fullAt !== short.nextAt;
      // Show seconds if two different recoveries would have the same label.
      const format = multiple && Math.floor(short.fullAt/60000) === Math.floor(short.nextAt/60000)
        ? preciseFormat : dateFormat;
      if (multiple) add(rows[0],short.nextAt,'恢复一笔',format);
      add(rows[1],short.fullAt,'全部恢复',format);
    }
    if (data.balanceMicros < data.limitMicros) add(rows[2],data.resetsAt,'重置');
    if (!deadlines.length) return;

    // Use the same server clock bounds as admission. Local time zone and
    // wall clock changes cannot alter either absolute reset time.
    const offset = stamp.reset - (stamp.earliest+stamp.latest)/2;
    function update(){
      if (!modal.open || document.hidden || refresh.closest('[hidden]')) return;
      const now = performance.now()+offset;
      let delay = Infinity;
      for (const {label,target,action} of deadlines) {
        const left = target-now;
        if (left<=0) { label.textContent = '正在核对用量…'; continue; }
        label.textContent = remaining(left)+'后'+action;
        const unit = left<=60000 ? 1000 : 60000;
        delay = Math.min(delay,(left%unit || unit)+10);
      }
      if (Number.isFinite(delay)) tick=setTimeout(update,delay);
    }
    update();
  }

  function busy(active){
    refresh.setAttribute('aria-busy', String(active));
    refresh.setAttribute('aria-disabled', String(active));
    if (active) {
      delete refresh.dataset.done;
      clearTimeout(checkTimer);
    }
  }
  function open(user){
    document.getElementById('accountInitial').textContent = Array.from(user || '可')[0].toUpperCase();
  }
  function render(data, stamp){
    showTimes(data, stamp);
    if (manual) {
      manual = false;
      refresh.dataset.done = '';
      checkTimer = setTimeout(function(){ delete refresh.dataset.done; }, 1400);
    }
  }
  function clear(){
    clearTimes();
    manual = false;
    clearTimeout(checkTimer);
    delete refresh.dataset.done;
    if (!modal.open) document.getElementById('accountInitial').textContent = '';
  }
  refresh.addEventListener('click', function(){
    if (!modal.open || refresh.getAttribute('aria-busy') === 'true' || cardHold || deletion) return;
    manual = true;
    refreshUserBalance();
  });
  return {open, busy, render, clear};
})();
