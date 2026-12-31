// Adapted from setupPixelClicks in the parser sites' closure-motion.js.
// Rasterize the eight poses together so the hairline stays on one pixel grid.
const duration = 780, halfX = 84, halfY = 76, anchor = 60;
const density = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));
const stars = [[-37,-6,'#6afff1'], [35,10,'#ff82aa'], [25,-26,'#fff0a0'], [-29,21,'#b899ff']];

function prepare(walk, scale) {
  const w = Math.round(54 * scale), h = Math.round(65 * scale);
  const rim = Math.round(1.6 * scale);
  const width = w + rim * 2, height = h + rim * 2;
  const source = document.createElement('canvas');
  source.width = walk.naturalWidth * 2;
  source.height = walk.naturalHeight * 2;
  const full = source.getContext('2d');
  if (!full) return;
  full.drawImage(walk, 0, 0, source.width, source.height);

  const poses = document.createElement('canvas');
  poses.width = width * 8;
  poses.height = height;
  const pixels = poses.getContext('2d');
  if (!pixels) return;
  pixels.imageSmoothingEnabled = false;
  for (let i = 0; i < 8; i++) {
    pixels.drawImage(source, i * 240, [4,8,2,0][i % 4], 240, 288, i * width + rim, rim, w, h);
  }

  const sheet = poses.cloneNode();
  const ink = sheet.getContext('2d');
  if (!ink) return;
  const diag = Math.round(rim * Math.SQRT1_2);
  for (const [x,y] of [[-rim,0], [rim,0], [0,-rim], [0,rim],
                        [-diag,-diag], [-diag,diag], [diag,-diag], [diag,diag]]) {
    ink.drawImage(poses, x, y);
  }
  ink.globalCompositeOperation = 'source-in';
  ink.fillStyle = '#a5caff';
  ink.fillRect(0, 0, sheet.width, sheet.height);
  ink.globalCompositeOperation = 'source-over';
  ink.drawImage(poses, 0, 0);
  return { sheet, width, height, scale };
}

function draw({ ctx, above, sprite }, t) {
  const { sheet, width, height, scale } = sprite;
  const { canvas } = ctx;
  ctx.clearRect(-canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
  const x = Math.round(28 * t * scale) - Math.floor(width / 2);
  const hop = Math.round((136 * t * (1 - t) + 10 * t) * scale);
  const edge = Math.round(anchor * scale) - hop;
  const y = above ? edge - height : -edge;
  const fade = Math.min(1, (1 - t) * 3.5);
  ctx.globalAlpha = fade;
  const frame = Math.floor(t * 8);
  ctx.drawImage(sheet, frame * width, 0, width, height, x, y, width, height);
  const u = Math.round(2 * scale);
  for (const [i, [dx, dy, color]] of stars.entries()) {
    const phase = t * 1.25 - i * .1;
    if (phase <= 0 || phase >= 1) continue;
    const px = x + Math.round(width / 2 + dx * (.82 + phase * .45) * scale);
    const py = y + Math.round(height / 2 + (dy - phase * 18) * scale);
    const r = Math.round(2 * Math.sin(phase * Math.PI));
    ctx.globalAlpha = fade * Math.sin(phase * Math.PI);
    ctx.fillStyle = color;
    ctx.fillRect(px - r * u, py, (r * 2 + 1) * u, u);
    ctx.fillRect(px, py - r * u, u, (r * 2 + 1) * u);
    ctx.fillStyle = '#fff';
    ctx.fillRect(px, py, u, u);
  }
}

export function bind(dialog, walk, cache = {}) {
  const active = [];
  let ticker, idle;

  function sheet() {
    const scale = density();
    if (cache.atlas?.scale !== scale) cache.atlas = prepare(walk, scale);
    return cache.atlas;
  }

  // Prepare all eight poses outside the first click. Early taps and density
  // changes still have the synchronous fallback.
  if (!cache.atlas) {
    idle = window.requestIdleCallback
      ? requestIdleCallback(sheet, { timeout: 450 })
      : setTimeout(sheet, 80);
  }

  function tick(now) {
    // A long first paint on WebKit can otherwise consume the entire hop between two frames.
    for (const item of active) {
      const delta = Math.max(0, now - item.last);
      item.elapsed += Math.min(delta, 120);
      item.last += delta;
    }
    while (active.length && active[0].elapsed >= duration) active.shift().ctx.canvas.remove();
    for (const item of active) draw(item, item.elapsed / duration);
    if (active.length) ticker = requestAnimationFrame(tick);
  }

  function click(event) {
    if (!dialog.open || !event.detail || event.button !== 0) return;
    // Typing and revealing a password should never be covered by a sprite.
    // A label still produces one hop because its forwarded input click is ignored.
    if (event.target.closest('#loginBox input, #entryReveal')) return;
    const atlas = sheet();
    if (!atlas) return;
    const { scale } = atlas;
    const canvas = document.createElement('canvas');
    canvas.width = 2 * Math.round(halfX * scale);
    canvas.height = 2 * Math.round(halfY * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    // Form clicks hop beside the heading, clear of the verifier and validation message.
    const title = event.target.closest('#loginBox') && dialog.querySelector('#entryFormTitle').getBoundingClientRect();
    const above = !!title || event.clientY >= 116;
    const x = title ? title.right - 34 : Math.min(innerWidth - 32, Math.max(32, event.clientX));
    const y = title ? title.top + title.height / 2 : event.clientY + (above ? -anchor : anchor);
    canvas.className = 'cl-pixel-click';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      width: halfX * 2 + 'px', height: halfY * 2 + 'px',
      left: Math.round(x - halfX) + 'px', top: Math.round(y - halfY) + 'px'
    });
    if (title) canvas.style.transform = 'scale(.5)';
    ctx.imageSmoothingEnabled = false;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale(x > innerWidth / 2 ? -1 : 1, 1);
    if (active.length >= 6) active.shift().ctx.canvas.remove();
    dialog.append(canvas);
    active.push({ ctx, above, sprite: atlas, last: performance.now(), elapsed: 0 });
    if (active.length === 1) ticker = requestAnimationFrame(tick);
  }

  dialog.addEventListener('click', click, { capture: true, passive: true });
  return () => {
    if (idle !== undefined) {
      if (window.cancelIdleCallback) cancelIdleCallback(idle);
      else clearTimeout(idle);
    }
    dialog.removeEventListener('click', click, true);
    cancelAnimationFrame(ticker);
    for (const { ctx } of active) ctx.canvas.remove();
    active.length = 0;
  };
}
