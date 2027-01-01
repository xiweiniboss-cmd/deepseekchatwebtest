// Presentation only. Account state and weekly boundaries live in account.js.
window.colaQuota = (function(){
  'use strict';
  const modal = document.getElementById('userModal');
  const panel = document.getElementById('balancePanel');
  const price = document.getElementById('balancePrice');
  const amount = document.getElementById('balanceAmount');
  const refresh = document.getElementById('balanceRefresh');
  const countdown = document.getElementById('quotaCountdown');
  const motion = matchMedia('(prefers-reduced-motion:no-preference) and (forced-colors:none)');
  let flow, loadingFlow, expires, tick, checkTimer;
  let manual = false, lastRender = 0;

  // The exact, localized balance is always available as text. Do not load
  // the optional rolling digits on the login screen or in reduced motion.
  function prepareDigits(){
    if (!motion.matches || loadingFlow || !window.customElements) return;
    loadingFlow = import('/vendor/number-flow.0.6.2.js').then(function(){
      if (!modal.open || !panel.dataset.level || panel.closest('[hidden]')) return;
      // Never rewind an amount the user has already had time to read.
      updateDigits(document.getElementById('balanceMeter').value, performance.now() - lastRender < 100);
    }).catch(function(){ loadingFlow = null; });
  }
  function clearDigits(){
    if (flow) {
      flow.animated = false;
      flow.remove();
      flow = null;
    }
    price.classList.remove('has-flow');
  }
  function updateDigits(micros, enter){
    if (!motion.matches || !window.customElements?.get('number-flow')) return;
    try {
      if (!flow) {
        flow = document.createElement('number-flow');
        flow.setAttribute('aria-hidden','true');
        flow.locales = 'zh-CN';
        flow.numberPrefix = '¥';
        flow.format = { minimumFractionDigits:2, maximumFractionDigits:6 };
        flow.transformTiming = { duration:790, easing:'cubic-bezier(.28,.76,.22,1)' };
        flow.spinTiming = { duration:940, easing:'cubic-bezier(.33,.58,.21,1)' };
        flow.opacityTiming = { duration:300, easing:'ease-out' };
        price.appendChild(flow);
        price.classList.add('has-flow');
        if (enter && micros > 0) flow.update(0);
      }
      // An exhausted quota must be unambiguous, including during a transition.
      flow.animated = micros > 0;
      if (flow.value !== micros / 1000000) flow.update(micros / 1000000);
    } catch {
      clearDigits();
    }
  }
  motion.addEventListener?.('change', function(){
    if (!motion.matches) clearDigits();
    else if (modal.open) prepareDigits();
  });

  function updateTime(){
    clearTimeout(tick);
    if (!modal.open || document.hidden || !expires || panel.closest('[hidden]')) return;
    const left = expires - performance.now();
    if (left <= 0) { countdown.textContent = ''; return; }
    const minutes = Math.ceil(left / 60000);
    const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24;
    const time = (days ? days + '天' : '') + (hours ? hours + '时' : '') +
      (minutes % 60 ? minutes % 60 + '分' : '');
    countdown.textContent = left < 60000 ? '不到 1 分钟' : time + '后';
    // The display follows the server sample. Only account.js can unlock a new week.
    tick = setTimeout(updateTime, left % 60000 + 50);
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
    prepareDigits();
  }
  function render(data){
    const size = amount.textContent.length;
    price.dataset.size = size <= 6 ? 'short' : size <= 9 ? 'normal' : 'long';
    panel.querySelector('progress').setAttribute('aria-valuetext',
      document.getElementById('balancePercent').textContent + '，剩余 ' + amount.textContent);
    expires = performance.now() + (data.resetsAt - data.serverTime);
    updateTime();
    lastRender = performance.now();
    updateDigits(data.balanceMicros, true);
    if (manual) {
      manual = false;
      refresh.dataset.done = '';
      checkTimer = setTimeout(function(){ delete refresh.dataset.done; }, 1400);
    }
  }
  function clear(){
    manual = false;
    clearTimeout(tick);
    clearTimeout(checkTimer);
    expires = 0;
    countdown.textContent = '';
    delete refresh.dataset.done;
    delete price.dataset.size;
    panel.querySelector('progress').removeAttribute('aria-valuetext');
    clearDigits();
    if (!modal.open) document.getElementById('accountInitial').textContent = '';
  }
  refresh.addEventListener('click', function(){
    if (!modal.open || refresh.getAttribute('aria-busy') === 'true' || cardHold || deletion) return;
    manual = true;
    refreshUserBalance();
  });
  return {open, busy, render, clear};
})();
