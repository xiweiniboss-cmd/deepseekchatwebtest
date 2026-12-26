// The form is the HTML fallback. Only the first anonymous visit starts with the tour.
window.colaWelcome = (function () {
  const get = id => document.getElementById(id);
  const dialog = get('loginWrap');
  const tour = get('entryTour'), pages = get('entryPages'), auth = get('entryAuth');
  const skip = get('entrySkip'), back = get('entryBack'), reveal = get('entryReveal');
  const sections = [...pages.querySelectorAll('section')];
  const steps = [];
  const seenKey = 'ds_welcome_v1';
  let current = 0;

  function makeSteps() {
    const total = get('entryTotal');
    total.textContent = String(sections.length).padStart(2, '0');
    pages.setAttribute('aria-label', '网站介绍，共' + sections.length + '页');
    sections.forEach((page, i) => {
      const step = document.createElement('button');
      step.type = 'button';
      step.setAttribute('aria-label', '第 ' + (i + 1) + ' 页，' + page.dataset.label);
      step.addEventListener('click', () => go(i));
      total.before(step);
      steps.push(step);
    });
  }

  async function loadRates() {
    try {
      const response = await fetch('/api/pricing-period?rates=1', { credentials: 'omit' });
      if (!response.ok) return;
      const { rates } = await response.json();
      const cells = [...tour.querySelectorAll('[data-rate]')];
      if (!rates || !cells.every(el => Number.isFinite(rates[el.dataset.rate]) && rates[el.dataset.rate] >= 0)) return;
      const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
      for (const cell of cells) {
        const key = cell.dataset.rate;
        cell.textContent = key === 'peak_mult' || key === 'search' ? rates[key] : money.format(rates[key]);
      }
      get('entryUnit').textContent = '空闲价 · CNY';
    } catch {
      // Keep the labelled reference rates when the network is unavailable.
    }
  }

  function prepare(index) {
    const page = sections[index];
    if (!page || !page.dataset.art) return;
    page.style.setProperty('--scene', 'url("/welcome/' + page.dataset.art + '.webp")');
    delete page.dataset.art;
    if (page.classList.contains('entry-models')) loadRates();
  }

  function mark(index) {
    current = index;
    tour.toggleAttribute('data-first', index === 0);
    prepare(index);
    if (index > 0) prepare(index + 1);
    get('entryCount').textContent = String(index + 1).padStart(2, '0');
    steps.forEach((step, i) => {
      if (i === index) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      sections[i].querySelector('button').tabIndex = i === index ? 0 : -1;
    });
  }

  function go(index, instant = false) {
    const target = sections[index];
    if (!target) return;
    prepare(index);
    pages.scrollTo({ top: target.offsetTop, behavior: instant ? 'instant' : 'auto' });
  }

  // Native vertical scrolling owns the page position, including trackpad and wheel input.
  pages.addEventListener('scroll', () => {
    if (tour.hidden) return;
    const center = pages.scrollTop + pages.clientHeight / 2;
    const next = sections.findIndex(section => section.offsetTop + section.offsetHeight > center);
    if (next >= 0 && next !== current) mark(next);
  }, { passive: true });

  // A visitor who never leaves the first page only needs the first illustration.
  pages.addEventListener('scroll', () => prepare(1), { passive: true, once: true });
  pages.querySelectorAll('.entry-next').forEach((button, i) => {
    button.addEventListener('click', () => go(i + 1));
  });
  dialog.addEventListener('keydown', event => {
    if (tour.hidden || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = {
      ArrowDown: current + 1, ArrowRight: current + 1, PageDown: current + 1,
      ArrowUp: current - 1, ArrowLeft: current - 1, PageUp: current - 1,
      Home: 0, End: sections.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    go(target);
  });

  // Accept horizontal swipes too, without cancelling native vertical gestures.
  let touch;
  pages.addEventListener('touchstart', event => {
    touch = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  pages.addEventListener('touchend', event => {
    const start = touch;
    touch = null;
    if (!start || event.touches.length) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) > 52 && Math.abs(dx) > 1.6 * Math.abs(end.clientY - start.clientY)) {
      go(current + (dx < 0 ? 1 : -1));
    }
  }, { passive: true });

  function showTour() {
    auth.hidden = back.hidden = true;
    tour.hidden = skip.hidden = false;
    pages.autofocus = true;
    get('entryFormTitle').autofocus = false;
    if (!steps.length) makeSteps();
    mark(current);
    if (dialog.open) {
      go(current, true);
      pages.focus({ preventScroll: true });
    }
  }

  function showForm() {
    try { localStorage.setItem(seenKey, '1'); } catch {}
    tour.hidden = skip.hidden = true;
    auth.hidden = back.hidden = false;
    pages.autofocus = false;
    get('entryFormTitle').autofocus = true;
    auth.scrollTop = 0;
    get('entryFormTitle').focus({ preventScroll: true });
    ensureLoginTs().catch(() => {});
  }
  skip.addEventListener('click', showForm);
  get('entryJoin').addEventListener('click', showForm);
  back.addEventListener('click', () => { showPassword(false); showTour(); });

  function showPassword(visible) {
    get('loginPass').type = visible ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(visible));
  }
  reveal.addEventListener('click', () => showPassword(get('loginPass').type === 'password'));
  dialog.addEventListener('close', () => showPassword(false));
  back.hidden = reveal.hidden = false;

  return {
    start() {
      try { if (localStorage.getItem(seenKey)) return; } catch {}
      showTour();
    },
  };
})();
