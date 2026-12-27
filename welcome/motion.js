// The artwork shares a 750 × 422 design grid. Each moving plane follows a
// contour through the surrounding sky, with room for its full range of travel.
const W = 750, H = 422;
const scenes = {
  whale: {
    horizon: 325, reflection: 477,
    lights: [[395,141],[478,71],[550,103],[608,50],[684,230],[444,235]],
    layers: [
      // Lift clear of the splash, with the tail following the head.
      [[366,89,362,213], 'M383 169 L414 165 Q409 87 505 103 Q573 125 597 192 L610 204 Q602 142 627 144 L657 162 L717 165 Q730 222 653 231 Q624 305 510 282 Q481 275 445 228 L421 228 L404 216 L387 197 Q380 189 383 169Z', -4,-12,1.4,2200]
    ]
  },
  search: {
    horizon: 322, reflection: 326, island: true,
    lights: [[387,90],[517,94],[546,77],[578,85],[599,61]],
    layers: [
      // Pivot at the eyepiece, keeping the tripod planted on the rock.
      [[506,135,218,141], 'M524 174 Q540 117 611 155 L633 178 Q653 164 664 178 L711 180 Q709 230 676 229 Q632 294 524 238 L512 208 L537 203 L550 185Z', 0,0,-3.2,1970,'16% 40%']
    ]
  },
  cloud: {
    horizon: 345, reflection: 470,
    lights: [[377,107],[417,80],[564,42],[625,45],[364,182],[317,206],[603,71]],
    layers: [
      [[371,83,359,242], 'M410 187 Q404 147 468 150 Q520 97 568 122 L659 93 L690 137 L716 223 Q712 274 628 298 Q591 297 575 303 Q550 323 487 320 L448 304 L400 300 L391 287 L420 222 L387 217Z', -3,-9,-0.8,3100],
      [[302,199,123,103], 'M333 209 L418 232 L390 292 L312 270Z', 3,-7,4,1550],
      [[369,101,84,62], 'M395 109 L444 116 L433 155 L381 145Z', 4,-4,-5,1870],
      [[445,75,49,39], 'M455 78 L491 83 L482 111 L447 104Z', 1.5,-3,4,1350]
    ]
  },
  models: {
    horizon: 330, reflection: 531,
    lights: [[415,139],[454,92],[512,55],[701,27],[660,188],[438,224]],
    layers: [
      [[417,50,309,179], 'M426 218 Q430 175 449 163 Q431 103 504 76 L593 65 L625 57 L716 79 Q715 121 666 137 L638 198 L616 202 L589 201 L581 199 Q546 218 512 205 L480 201 L457 217Z', -1,-7,0.8,1960]
    ]
  },
  join: {
    horizon: 326, reflection: 510,
    lights: [[380,170],[476,117],[506,123],[624,132],[617,96],[451,133]],
    layers: [
      [[330,147,158,125], 'M342 199 L387 179 Q424 146 455 156 L484 160 L489 186 Q485 210 460 224 Q444 287 361 256 L339 232Z', -1,-5,-1.3,1670,'94% 25%'],
      [[485,102,252,177], 'M489 160 L505 151 Q515 74 640 138 L681 151 L731 162 Q721 211 691 219 Q657 331 526 216 L506 208 L492 199 L487 189Z', 2,-6,1.6,1670,'2% 42%']
    ]
  }
};

// Sample each sprite once at the native resolution of the already decoded image.
// Only transforms change during playback. The flat scene stays behind the sprites.
// Each entry supplies crop bounds, outline, displacement, tilt, half-cycle (ms) and optional pivot.
function floatLayer(frame, [box, contour, dx, dy, turn, duration, pivot = 'center']) {
  const image = frame.firstElementChild;
  const [x, y, w, h] = box;
  const layer = document.createElement('canvas');
  layer.width = Math.ceil(w * image.naturalWidth / W);
  layer.height = Math.ceil(h * image.naturalHeight / H);
  const g = layer.getContext('2d');
  g.scale(layer.width / w, layer.height / h);
  g.translate(-x, -y);
  g.shadowColor = '#000';
  g.shadowBlur = 8;
  g.fill(new Path2D(contour));
  g.shadowColor = 'transparent';
  g.globalCompositeOperation = 'source-in';
  g.drawImage(image, 0, 0, W, H);
  Object.assign(layer.style, {
    left: x / W * 100 + '%', top: y / H * 100 + '%',
    width: w / W * 100 + '%', height: h / H * 100 + '%', transformOrigin: pivot
  });
  const end = `translate(${dx / w * 100}%, ${dy / h * 100}%) rotate(${turn}deg)`;
  const animation = layer.animate([{ transform: 'none' }, { transform: end }], {
    duration, delay: -duration * .21, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out'
  });
  return { layer, animation };
}

const gold = '#ffe38d', ice = '#96edff';
const pulse = t => .5 - .5 * Math.cos(t * Math.PI * 2);

function glow(g, x, y, r, color, strength) {
  const gradient = g.createRadialGradient(x, y, 0, x, y, r);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, color + '00');
  g.fillStyle = gradient;
  g.globalAlpha = strength;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}

function star(g, x, y, radius, color, alpha) {
  const r = Math.round(radius);
  x = Math.round(x); y = Math.round(y);
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.fillRect(x - r, y, 2*r + 1, 1);
  g.fillRect(x, y - r, 1, 2*r + 1);
  if (r > 2) g.fillRect(x - 1, y - 1, 3, 3);
}

function sky(g, scene, t) {
  scene.lights.forEach(([x,y], i) => {
    const flash = pulse(t / (1.8 + i * .11) + i * .37) ** 3;
    glow(g, x, y, 7 + flash * 15, gold, flash * .64);
    star(g, x, y, 3 + flash * 6, '#fffde2', flash);
  });
  for (let i = 0; i < 42; i++) {
    const k = pulse(t / 3.3 + i * .261) ** 5;
    star(g, 24 + (i * 127) % 706, 8 + (i * 71) % 105, k * 2, ice, k * .82);
  }
  const trail = (t + 1) % 6.8;
  if (trail < 1.25) {
    const x = 564 - trail * 209, y = 2 + 91 * trail;
    const light = Math.sin(trail / 1.25 * Math.PI);
    for (let j = 0; j < 26; j++) {
      g.globalAlpha = light * (1 - j / 26);
      g.fillStyle = ice;
      g.fillRect(Math.round(x + j * 3), Math.round(y - j * 1.3), 3, 1);
    }
    star(g, x, y, 4, '#fff', light);
  }
}

function sea(g, { horizon, reflection, island }, t) {
  for (let i = 0; i < 94; i++) {
    const phase = t * .48 + i * .618;
    const depth = (i * 43) % 79;
    const x = i < 36 ? reflection + (i * 53 % 86) - 43 : (i * 107) % W;
    if (island && x > 370 && x < 700 && depth < 56) continue;
    const glint = pulse(phase);
    g.globalAlpha = .74 * glint ** 2;
    g.fillStyle = i < 36 ? '#fff1b9' : ice;
    g.fillRect(Math.round(x + 7 * Math.sin(phase * 4)), horizon + depth + 4, Math.ceil((5 + depth / 6) * glint), 1);
  }
}

// Individual drops rise and fall on ballistic arcs, then leave a short ripple.
function splash(g, x, t, spread) {
  for (let i = 0; i < 22; i++) {
    const p = (t * (.56 + (i % 5) * .08) + i * .617) % 1;
    const u = Math.min(1, p / .79);
    const dx = (i % 2 ? 1 : -1) * (24 + i * 3.65) * spread;
    const y = 334 - (24 + i * 37 % 64) * 4 * u * (1 - u);
    const px = Math.round(x + dx * u);
    g.fillStyle = i % 3 ? ice : '#fff';
    if (p < .79) {
      g.globalAlpha = .9;
      g.fillRect(px, Math.round(y), 2, 3);
      g.globalAlpha = .52;
      g.fillRect(px - Math.sign(dx), Math.round(y + 5 * (1 - 2*u)), 1, 2);
    } else {
      const size = (p - .79) * 60;
      g.globalAlpha = 1 - size / 13;
      g.fillRect(px - size, y, size * 2, 1);
    }
  }
}

function telescope(g, t) {
  const light = pulse(t / 2.4);
  glow(g, 428, 147, 15 + 15 * light, '#81e5ff', .68 * light);
  glow(g, 556, 293, 32, gold, .33 + .22 * pulse(t * 1.9) + .13 * pulse(t * 4));
  const path = scenes.search.lights;
  const step = (t * 1.6) % 6;
  const i = Math.floor(step);
  if (i > 0 && i < 4) {
    const [x,y] = path[i], [nx,ny] = path[i+1];
    star(g, x + (nx - x) * (step - i), y + (ny - y) * (step - i), 4, '#fff', 1);
  }
  for (let i = 0; i < 24; i++) {
    const f = (t * .76 + i / 24) % 1;
    star(g, 426 - 40*f, 127 - 37*f, i % 6 === 0 ? 2 : 0, gold, pulse(f + .2));
  }
}

// Horizontal samples at equal height intervals along the painted mail trail.
const trail = [431, 341, 308, 293, 300, 339, 355, 335, 330, 342, 372, 406, 425, 442, 464, 491, 539, 553, 564];
function letters(g, t) {
  for (let i = 0; i < 12; i++) {
    const u = (t * .22 - i * .006 + 1) % 1;
    const at = u * (trail.length - 1);
    const i0 = Math.floor(at);
    const x = trail[i0] + (trail[i0 + 1] - trail[i0]) * (at - i0);
    star(g, x, 304 - u * 262, i ? 1 : 4, '#fff5c2', (1 - i/12) * Math.min(1, 8 * (1-u)));
  }
  const y = 265 + 42 * pulse(t / 4.8);
  g.globalAlpha = .22;
  const beam = g.createLinearGradient(706, 284, 596, y);
  beam.addColorStop(0, gold);
  beam.addColorStop(1, '#ffe38d00');
  g.fillStyle = beam;
  g.beginPath(); g.moveTo(705,284); g.lineTo(596,y-12); g.lineTo(596,y+12); g.fill();
}

function book(g, t) {
  const light = pulse(t / 2.8);
  glow(g, 534, 278, 42, '#fff6b7', .45 + .36 * light);
  glow(g, 498, 226, 36, gold, .8 * light);
  glow(g, 584, 225, 36, '#61ffec', .8 * (1 - light));
  for (let i = 0; i < 22; i++) {
    const p = (t * .53 + i * .618) % 1;
    const side = i % 2 ? 1 : -1;
    const x = 534 + side * (23 + (i*37 % 112)) * Math.sin(1.58 * p);
    star(g, x, 277 - p * (69 + i%7 * 6), i % 5 ? 1 : 3, side > 0 ? '#79fff5' : gold, Math.sin(p * Math.PI));
  }
}

function heart(g, t) {
  const beat = pulse(t / 1.67);
  glow(g, 481, 145, 17 + beat * 14, '#ff79a2', .33 + .64 * beat);
  for (let i = 0; i < 3; i++) {
    const p = (t / 3 + i / 3) % 1;
    const x = Math.round(481 + Math.sin(p * 4 + i * 2) * 36 * p);
    const y = Math.round(133 - 71 * p);
    g.globalAlpha = Math.sin(Math.PI * p);
    g.fillStyle = i === 1 ? '#fff1c4' : '#ff93c0';
    g.fillRect(x - 3, y, 2, 1); g.fillRect(x + 1, y, 2, 1);
    g.fillRect(x - 4, y+1, 8, 2); g.fillRect(x - 3, y+3, 6, 1);
    g.fillRect(x - 2, y+4, 4, 1); g.fillRect(x - 1, y+5, 2, 1);
  }
}

export function play(frame, name) {
  const scene = scenes[name];
  const fx = document.createElement('canvas');
  fx.width = W;
  fx.height = H;
  const g = fx.getContext('2d');
  if (!g || !scene || !frame.animate || !window.Path2D) return;
  const layers = scene.layers.map(data => floatLayer(frame, data));
  frame.append(...layers.map(item => item.layer), fx);
  const start = performance.now();
  let tick, last = -Infinity;
  function paint(now) {
    tick = requestAnimationFrame(paint);
    // Limit the particle canvas to about 30 fps, even on high refresh rate phones.
    if (now - last < 32) return;
    last = now;
    const t = (now - start) / 1000;
    g.clearRect(0, 0, W, H);
    sky(g, scene, t);
    sea(g, scene, t);
    if (name === 'whale') splash(g, 606, t, 1);
    if (name === 'search') telescope(g, t);
    if (name === 'cloud') letters(g, t);
    if (name === 'models') book(g, t);
    if (name === 'join') {
      splash(g, 391, t, .68);
      splash(g, 636, t + .3, .78);
      heart(g, t);
    }
  }
  paint(start);
  return () => {
    cancelAnimationFrame(tick);
    for (const { layer, animation } of layers) {
      animation.cancel();
      layer.remove();
    }
    fx.remove();
  };
}
