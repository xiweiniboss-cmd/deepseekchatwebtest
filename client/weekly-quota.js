// Presentation only. Account state and weekly boundaries live in account.js.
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
  document.getElementById('shortRow').appendChild(frame);
  let checkTimer, manual = false;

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
  function render(){
    if (manual) {
      manual = false;
      refresh.dataset.done = '';
      checkTimer = setTimeout(function(){ delete refresh.dataset.done; }, 1400);
    }
  }
  function clear(){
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
