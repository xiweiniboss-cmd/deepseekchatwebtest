// The form is the HTML fallback. Only the first anonymous visit starts with the tour.
window.colaWelcome = (function () {
  const get = id => document.getElementById(id);
  const dialog = get('loginWrap');
  const tour = get('entryTour'), pages = get('entryPages'), auth = get('entryAuth');
  const chat = get('entryChat'), skip = get('entrySkip'), back = get('entryBack'), reveal = get('entryReveal');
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
      step.textContent = page.dataset.step;
      step.setAttribute('aria-label', page.dataset.step + '，第 ' + (i + 1) + ' 页，' + page.dataset.label);
      step.addEventListener('click', () => go(i));
      total.before(step);
      steps.push(step);
    });
    watchPages();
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

  // The first slide and the form use the same whale and are never visible together.
  let whale;
  function prepare(page) {
    if (!page) return;
    const art = page.querySelector('.entry-art');
    if (art.firstElementChild) return;
    if (page.dataset.art === 'whale' && whale) return move(whale, art);
    const frame = document.createElement('div');
    frame.className = 'entry-frame';
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.src = '/welcome/' + page.dataset.art + '.webp';
    frame.append(image);
    art.append(frame);
    if (page.dataset.art === 'whale') whale = frame;
    if (page.classList.contains('entry-models')) loadRates();
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-data: reduce)');
  const stillImages = () => reduced.matches || navigator.connection?.saveData;
  const dock = get('entryPet'), greeting = dock.querySelector('span');
  let pet, chatMount, greetingTimer;
  let scene, stopMotion, motionModule, scrolling = false;
  let clickSprite, stopClicks, clickCache = {};

  // Keep the playing media and the chat settings intact when crossing the modal boundary.
  function move(node, parent) {
    if (node.parentNode === parent) return;
    if (parent.moveBefore) parent.moveBefore(node, null);
    else parent.append(node);
  }

  function placePet(page) {
    if (!pet) return;
    if (!page || dock.parentNode !== page) {
      clearTimeout(greetingTimer);
      greeting.textContent = '';
    }
    if (page) move(dock, page);
    dock.hidden = !page;
    pet.inert = !!page;
    move(pet, page ? dock : chatMount);
  }

  dock.querySelector('button').addEventListener('click', () => {
    greeting.textContent = dock.parentElement.dataset.greeting;
    clearTimeout(greetingTimer);
    greetingTimer = setTimeout(() => { greeting.textContent = ''; }, 2600);
    if (!stillImages()) window.__dshClosurePet?.play('interact');
  });

  async function startClicks() {
    // Keep the decoded source, but only share the raster sheet within this login session.
    if (!clickSprite) {
      clickSprite = new Image();
      clickSprite.fetchPriority = 'low';
      clickSprite.src = '/welcome/closure-walk.svg';
    }
    try {
      const [clicks] = await Promise.all([import('/welcome/pixel-clicks.js?v=3'), clickSprite.decode()]);
      if (scene && !stopClicks) stopClicks = clicks.bind(dialog, clickSprite, clickCache);
    } catch {
      clickSprite = null;
    }
  }

  function syncScene() {
    const page = dialog.open ? (tour.hidden ? auth : sections[current]) : null;
    if (!page || stillImages()) clickCache = {};
    prepare(page);
    placePet(page);
    const next = page && !document.hidden && !get('clChatWrap')?.open && !stillImages() ? page.querySelector('.entry-frame') : null;
    if (tour.hidden || !next) scrolling = false;
    if (scene === next) return;
    // The click effect spans all login slides, but ends when the dialog is inactive.
    if (!scene && next) startClicks();
    if (!next) {
      stopClicks?.();
      stopClicks = null;
    }
    stopMotion?.();
    stopMotion = null;
    scene = next;
    playScene();
  }
  function playScene() {
    if (scrolling || !scene || stopMotion) return;
    const next = scene;
    // Loading or decoding may finish after the visitor has moved to a different page.
    motionModule ||= import('/welcome/motion.js?v=2');
    Promise.all([motionModule, next.firstElementChild.decode()])
      .then(([motion]) => {
        if (scene === next && !scrolling && !stopMotion) {
          stopMotion = motion.play(next, next.closest('[data-art]').dataset.art);
        }
      })
      .catch(() => {}); // The original illustration remains usable offline.
  }
  new MutationObserver(syncScene).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  document.addEventListener('visibilitychange', syncScene);
  reduced.addEventListener?.('change', syncScene);
  navigator.connection?.addEventListener?.('change', syncScene);

  function mark(index) {
    // Keep keyboard navigation on the new chapter after following a link.
    const leavingCopy = index !== current && sections[current].querySelector('.entry-copy').contains(document.activeElement);
    current = index;
    tour.toggleAttribute('data-first', index === 0);
    chat.hidden = index !== 0;
    syncScene();
    get('entryCount').textContent = String(index + 1).padStart(2, '0');
    steps.forEach((step, i) => {
      if (i === index) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
      sections[i].toggleAttribute('data-current', i === index);
      for (const button of sections[i].querySelectorAll('.entry-copy button')) {
        button.tabIndex = i === index ? 0 : -1;
      }
    });
    if (leavingCopy) {
      const heading = sections[index].querySelector('h2');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  let requested = null, idle, idleFrame;
  function go(index, instant = false) {
    const target = sections[index];
    if (!target) return;
    prepare(target);
    // Only animate adjacent links. A smooth CSS default also animates the
    // browser's own re-snap after changing scenes in Firefox.
    const smooth = !instant && Math.abs(index - current) === 1 && !stillImages();
    requested = index;
    pages.scrollTo({ top: target.offsetTop, behavior: smooth ? 'smooth' : 'instant' });
    waitForStop();
  }

  function cancelIdleCheck() {
    clearTimeout(idle);
    cancelAnimationFrame(idleFrame);
  }

  function waitForStop() {
    // An interrupted scroll may omit scrollend. Give the compositor a frame
    // to deliver any queued scroll events before treating a stall as a stop.
    cancelIdleCheck();
    idle = setTimeout(() => {
      idleFrame = requestAnimationFrame(() => settle(true));
    }, 200);
  }

  function settle(idleCheck = false) {
    const visible = !tour.hidden && dialog.open && pages.clientHeight > 0;
    const target = requested === null ? null : sections[requested];
    if (visible && target && Math.abs(pages.scrollTop - target.offsetTop) > 1) {
      // A previous scrollend can arrive while the next link is still moving.
      // Only the idle check may complete a missed snap, and only once.
      if (!idleCheck) return;
      pages.scrollTo({ top: target.offsetTop, behavior: 'instant' });
    }
    cancelIdleCheck();
    scrolling = false;
    requested = null;
    if (!visible) return;

    // Move focus and the pet after snapping. A tall chapter can fill the
    // viewport without ever reaching a 50% intersection ratio.
    const centre = pages.scrollTop + pages.clientHeight / 2;
    const next = sections.findIndex(page => page.offsetTop + page.offsetHeight > centre);
    if (next >= 0 && next !== current) mark(next);
    else playScene();
  }

  function watchPages() {
    for (const event of ['pointerdown', 'wheel', 'touchstart']) {
      pages.addEventListener(event, () => { requested = null; }, { passive: true });
    }
    pages.addEventListener('scroll', () => {
      if (tour.hidden) return;
      scrolling = true;
      waitForStop();
    }, { passive: true });
    pages.addEventListener('scrollend', () => settle());
    new ResizeObserver(() => { if (!scrolling) settle(); }).observe(pages);

    // Load artwork when it starts to enter the scroller, including native swipes.
    const art = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (tour.hidden || entry.intersectionRatio <= 0) continue;
        prepare(entry.target);
        art.unobserve(entry.target);
      }
    }, { root: pages, threshold: .001 });
    sections.forEach(page => art.observe(page));
  }

  const pricingPage = sections.indexOf(get('entryModels').closest('section'));
  get('entryPricing').addEventListener('click', () => go(pricingPage));
  const question = get('entryQuestion');
  const examples = [
    question.textContent,
    '帮我把这段会议记录整理成待办清单。',
    '用生活中的例子讲讲什么是相对论。',
    '给这张夜景照片配一句简短的文案。',
  ];
  let example = 0;
  get('entryShuffle').addEventListener('click', () => {
    example = (example + 1) % examples.length;
    question.textContent = examples[example];
    if (!stillImages()) {
      question.animate?.([{ opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 180, easing: 'cubic-bezier(.22,.72,.24,1)' });
    }
  });

  pages.querySelectorAll('.entry-next').forEach((button, i) => {
    button.addEventListener('click', () => go(i + 1));
  });
  dialog.addEventListener('keydown', event => {
    if (tour.hidden || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = requested ?? current;
    const target = {
      ArrowDown: index + 1, ArrowRight: index + 1, PageDown: index + 1,
      ArrowUp: index - 1, ArrowLeft: index - 1, PageUp: index - 1,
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
    // Restore the first illustration before it can scroll back into view.
    if (whale) prepare(sections[0]);
    mark(current);
    if (dialog.open) {
      go(current, true);
      pages.focus({ preventScroll: true });
    }
  }

  function showForm() {
    try { localStorage.setItem(seenKey, '1'); } catch {}
    tour.hidden = skip.hidden = chat.hidden = true;
    auth.hidden = back.hidden = false;
    pages.autofocus = false;
    get('entryFormTitle').autofocus = true;
    syncScene();
    get('entryFormTitle').focus({ preventScroll: true });
    auth.scrollTop = 0;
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
    refreshMotion: syncScene,
    bindPet(host) {
      pet = host;
      chatMount = pet.parentNode;
      syncScene();
    },
    start() {
      try { if (localStorage.getItem(seenKey)) return; } catch {}
      showTour();
    },
  };
})();
