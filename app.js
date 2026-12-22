// app.js: ties the model, the terrain and the map together.

import { River, STEP_YEARS, lengthOf } from './sim.js';
import { CANAL, WATER, PLACES } from './data.js';
import { loadTerrain, wmsUrl, FRAME, FLAT } from './terrain.js';
import { Drawing } from './draw.js';

const YEARS_PER_SECOND = 40, LAST_YEAR = 1000;
// The model's erosion constant is a little below what fast bends reach.
const erosionConstant = v => v / 1.3;

const $ = id => document.getElementById(id);
const map = $('map'), labels = $('labels'), pen = labels.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

let drawing;
try { drawing = new Drawing(map); } catch (e) {
  console.error(e);
  $('status').textContent = 'This map needs WebGL 2, which this browser does not offer. A current Chrome, Firefox, Safari or Edge will show it.';
  throw e;
}

const river = new River(CANAL, FLAT, { width: 60, erosion: erosionConstant(2) }, 4);
const context = WATER.map(l => drawing.strip(Float32Array.from(l.flat()), 1));
const canal = drawing.strip(Float32Array.from(CANAL.flat()), 1);

let terrain = null, year = 0, playing = false, carry = 0, dirty = true, banks = null, banksOf = null, pointer = null;
const view = { x: 0, y: 0, mpp: 10 };      // here: metres per CSS pixel
let size = { w: 1, h: 1, dpr: 1 }, moved = false;

// ---- the view ------------------------------------------------------------

function fit() {
  const x0 = 13300, x1 = 26700, y0 = 20600, y1 = 31700, wide = size.w > 760;
  const right = wide ? 300 : 0, pad = wide ? 20 : 4;
  view.mpp = Math.max((x1 - x0) / (size.w - right - 2 * pad), (y1 - y0) / (size.h - 2 * pad));
  view.x = (x0 + x1) / 2 + right / 2 * view.mpp;
  view.y = (y0 + y1) / 2;
}
function keepInside() {
  view.mpp = Math.min(40, Math.max(0.8, view.mpp));
  view.x = Math.min(FRAME.x1, Math.max(FRAME.x0, view.x));
  view.y = Math.min(FRAME.y1, Math.max(FRAME.y0, view.y));
}
function resize() {
  const r = map.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!r.width || !r.height) return;
  size = { w: r.width, h: r.height, dpr };
  drawing.resize(Math.round(r.width * dpr), Math.round(r.height * dpr));
  labels.width = map.width; labels.height = map.height;
  if (!moved) fit();
  dirty = true;
}
new ResizeObserver(resize).observe(map);

const toWorld = (px, py) => [view.x + (px - size.w / 2) * view.mpp, view.y - (py - size.h / 2) * view.mpp];
const toScreen = (x, y) => [(x - view.x) / view.mpp + size.w / 2, (view.y - y) / view.mpp + size.h / 2];
function zoomAt(px, py, f) {
  const [x, y] = toWorld(px, py);
  view.mpp *= f; keepInside();
  view.x = x - (px - size.w / 2) * view.mpp; view.y = y + (py - size.h / 2) * view.mpp;
  keepInside(); moved = dirty = true;
}

const fingers = new Map();
const local = e => { const r = map.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
map.addEventListener('pointerdown', e => { map.setPointerCapture(e.pointerId); fingers.set(e.pointerId, local(e)); map.classList.add('drag'); });
map.addEventListener('pointermove', e => {
  const p = local(e), q = fingers.get(e.pointerId);
  pointer = p; dirty = true;
  if (!q) return;
  if (fingers.size === 2) {
    const o = [...fingers].find(f => f[0] !== e.pointerId)[1];
    zoomAt((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, Math.hypot(q[0] - o[0], q[1] - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])));
  }
  const k = 1 / fingers.size;
  view.x -= (p[0] - q[0]) * view.mpp * k; view.y += (p[1] - q[1]) * view.mpp * k;
  keepInside(); moved = true;
  fingers.set(e.pointerId, p);
});
for (const t of ['pointerup', 'pointercancel']) map.addEventListener(t, e => { fingers.delete(e.pointerId); if (!fingers.size) map.classList.remove('drag'); });
map.addEventListener('pointerleave', () => { pointer = null; dirty = true; });
map.addEventListener('wheel', e => { e.preventDefault(); zoomAt(...local(e), Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .012 : .004))); }, { passive: false });
map.addEventListener('dblclick', e => zoomAt(...local(e), .5));
map.addEventListener('keydown', e => {
  const s = 60 * view.mpp, m = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key];
  if (m) { view.x += m[0]; view.y += m[1]; keepInside(); moved = dirty = true; e.preventDefault(); }
  else if (e.key === '+' || e.key === '=') zoomAt(size.w / 2, size.h / 2, .7);
  else if (e.key === '-') zoomAt(size.w / 2, size.h / 2, 1.43);
  else if (e.key === '0') { moved = false; fit(); dirty = true; }
});

// ---- ground the river has been over, on a 20 m grid ----------------------

const cell = 20, gw = (FRAME.x1 - FRAME.x0) / cell, gh = (FRAME.y1 - FRAME.y0) / cell;
const first = new Uint8Array(gw * gh);        // number of the state that got there first, 0 = never
function survey(index) {
  for (let k = 0; k <= index; k++) {
    const s = river.states[k];
    if (s.fresh !== undefined) continue;
    let n = 0;
    const p = s.pts, r = s.width / 2;
    if (k && p === river.states[k - 1].pts) { s.fresh = 0; continue; }
    for (let i = 0; i < p.length - 2; i += 2) {
      const dx = p[i + 2] - p[i], dy = p[i + 3] - p[i + 1], l = Math.hypot(dx, dy) || 1;
      for (let a = 0; a < l; a += 12) for (let b = -r; b <= r; b += 12) {
        const x = p[i] + dx * a / l - dy * b / l, y = p[i + 1] + dy * a / l + dx * b / l;
        const c = Math.floor((FRAME.y1 - y) / cell) * gw + Math.floor((x - FRAME.x0) / cell);
        if (c >= 0 && c < first.length && !first[c]) { first[c] = k + 1; n++; }
      }
    }
    s.fresh = n;
  }
}

// Throw away what lies after the year shown, with everything drawn for it.
function rewrite(action) {
  const states = river.states, oxbows = river.oxbows;
  action();
  const keep = new Set([...river.states, ...river.oxbows]);
  for (const s of [...states, ...oxbows, ...gone]) if (!keep.has(s)) { drawing.free(s.band); s.band = null; }
  gone = [];
  for (let i = 0; i < first.length; i++) if (first[i] > river.states.length) first[i] = 0;
  drawing.done = null;
  dirty = true;
}
let gone = [];
const cut = t => { gone = river.states.slice(t / STEP_YEARS + 1).concat(river.oxbows.filter(o => o.t > t)); };

// ---- time ----------------------------------------------------------------

function show(t) {
  year = Math.max(0, Math.min(LAST_YEAR, Math.round(t / STEP_YEARS) * STEP_YEARS));
  river.advanceTo(year);
  dirty = true;
}
function play(on) {
  if (on && year >= LAST_YEAR) show(0);
  playing = on; carry = 0;
  $('play').textContent = on ? 'Pause' : 'Play';
}
$('play').onclick = () => {
  play(!playing);
  say(playing && river.heldAt(year) ? 'The banks are held, so the river stays where it is. Release them to let it move.' : '');
};
$('year').oninput = e => { play(false); show(+e.target.value); };

function setBanks(held) {
  cut(year);
  rewrite(() => river.setHeld(held, year));
}
$('banks').onclick = () => {
  const held = !river.heldAt(year);
  say('');
  setBanks(held);
  if (!held) { if (year >= LAST_YEAR) return; if (calm) show(year + 200); else play(true); }
};
$('width').oninput = e => change('width', +e.target.value);
$('erosion').oninput = e => change('erosion', erosionConstant(+e.target.value));
function change(name, v) {
  cut(year);
  const held = river.heldAt(year);
  // At year 0 the canal itself is redrawn in the new width.
  rewrite(() => { river.p[name] = v; if (year === 0) startOver(held); else { river.truncate(year); river.held = held; } });
}
function startOver(held) {
  gone.push(...river.states, ...river.oxbows);
  first.fill(0);
  river.reset();
  river.held = true;
  if (!held) river.setHeld(false, 0);
}
$('other').onclick = () => {
  rewrite(() => { river.seed = 1 + Math.floor(Math.random() * 1e6); startOver(false); });
  show(0); if (calm) show(300); else play(true);
};
$('restart').onclick = () => { play(false); rewrite(() => startOver(true)); show(0); };

// ---- ground layer --------------------------------------------------------

const pictures = {};
let wanted = '';
$('under').onchange = async e => {
  const layer = wanted = e.target.value;
  if (!layer) { drawing.setUnder(null, 0); say(''); dirty = true; return; }
  const mode = layer.endsWith('swissimage') ? 2 : 1;
  try {
    if (!pictures[layer]) {
      say('Loading map from swisstopo');
      const r = await fetch(wmsUrl(layer, Math.min(4096, drawing.maxTex)));
      if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image')) throw new Error('WMS ' + r.status);
      pictures[layer] = await createImageBitmap(await r.blob());
    }
    if (wanted !== layer) return;
    drawing.setUnder(pictures[layer], mode); say('');
  } catch (err) {
    console.error(err);
    if (wanted === layer) say('swisstopo did not deliver this map. Choose it again to retry.');
  }
  dirty = true;
};
const say = t => { $('status').textContent = t; };

// ---- lettering -----------------------------------------------------------

function letter(g, k) {
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, size.w, size.h);
  g.textBaseline = 'middle'; g.lineJoin = 'round';
  const small = size.w < 760;
  g.font = `500 ${small ? 10 : 12}px "Geist Mono", monospace`;
  for (const [name, x, y, kind] of PLACES) {
    const [px, py] = toScreen(x, y);
    if (px < -60 || py < 0 || px > size.w + 60 || py > size.h) continue;
    if (small && view.mpp > 25 && !['Walensee', 'Obersee', 'Ziegelbrücke', 'Benken', 'Uznach'].includes(name)) continue;
    g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.75)';
    g.fillStyle = kind === 1 ? '#8fa9bd' : kind === 2 ? '#9b9b9b' : '#e4e4e4';
    g.textAlign = kind ? 'center' : 'left';
    const dx = kind ? 0 : 8;
    g.strokeText(name, px + dx, py); g.fillText(name, px + dx, py);
    if (!kind) { g.strokeRect(px - 2, py - 2, 4, 4); g.fillRect(px - 2, py - 2, 4, 4); }
  }
  // scale bar
  const target = 110 * view.mpp, p = Math.pow(10, Math.floor(Math.log10(target))), m = [5, 2, 1].find(f => f * p <= target) * p;
  const x = 24, y = size.h - 20, w = m / view.mpp;
  g.textAlign = 'left';
  g.strokeStyle = 'rgba(0,0,0,.75)'; g.lineWidth = 4;
  const label = m >= 1000 ? m / 1000 + ' km' : m + ' m';
  g.strokeText(label, x + w + 8, y);
  g.fillStyle = '#ededed'; g.fillText(label, x + w + 8, y);
  g.lineWidth = 1; g.strokeStyle = '#ededed';
  g.beginPath(); g.moveTo(x + .5, y - 4); g.lineTo(x + .5, y + .5); g.lineTo(x + w + .5, y + .5); g.lineTo(x + w + .5, y - 4); g.stroke();
  return x + w + 8 + g.measureText(label).width;
}

function readout(from) {
  if (!pointer || !terrain || fingers.size) return;
  const t = terrain.at(...toWorld(...pointer));
  if (!t || t.lake) return;
  const a = Math.abs(t.above) < 60 ? `, ${Math.abs(t.above).toFixed(1)} m ${t.above < 0 ? 'below' : 'above'} the canal` : '';
  const s = `${t.z.toFixed(1)} m a.s.l.${a}`;
  pen.lineWidth = 4; pen.strokeStyle = 'rgba(0,0,0,.75)'; pen.fillStyle = '#c4c4c4';
  pen.strokeText(s, from + 24, size.h - 20); pen.fillText(s, from + 24, size.h - 20);
}

// ---- one picture ---------------------------------------------------------

function scene() {
  const index = year / STEP_YEARS, s = river.states[index], held = river.heldAt(year);
  if (held && banksOf !== s.pts) {
    if (banks) banks.forEach(b => drawing.free(b));
    const d = s.width / 2 + 45;
    banks = [drawing.strip(s.pts, 1, d), drawing.strip(s.pts, 1, -d)];
    banksOf = s.pts;
  }
  return { river, index, context, canal, dpr: size.dpr, banks: held ? banks : null };
}

let ticksOf = '';
function report() {
  const index = year / STEP_YEARS, s = river.states[index], held = river.heldAt(year);
  survey(index);
  let area = 0;
  for (let i = 1; i <= index; i++) area += river.states[i].fresh;
  $('s-length').textContent = (lengthOf(s.pts) / 1000).toFixed(1) + ' km';
  $('s-cuts').textContent = river.oxbows.filter(o => o.t <= year).length;
  $('s-area').textContent = (area * cell * cell / 1e6).toFixed(1) + ' km²';
  $('banks').setAttribute('aria-checked', held);
  $('banks-text').textContent = held ? (year && river.events.length ? 'Banks held here' : 'Banks held') : 'Banks released';
  $('o-width').textContent = $('width').value + ' m';
  $('o-erosion').textContent = (+$('erosion').value).toFixed(2).replace(/0$/, '') + ' m a year';
  $('year').value = year;
  $('year').setAttribute('aria-valuetext', `Year ${year}`);
  $('o-year').textContent = 'Year ' + year;
  // Timeline: a bar while the banks are held, a tick for every cut-off.
  const key = river.oxbows.length + '|' + JSON.stringify(river.events) + river.last.t;
  if (key !== ticksOf) {
    ticksOf = key;
    let html = '', from = 0;
    for (const e of [...river.events, { t: LAST_YEAR, held: null }]) {
      if (river.heldAt(from) && e.t > from) html += `<b style="left:${from / 10}%;width:${(e.t - from) / 10}%"></b>`;
      from = e.t;
    }
    for (const t of new Set(river.oxbows.map(o => o.t))) html += `<i style="left:${t / 10}%"></i>`;
    $('ticks').innerHTML = html;
  }
}

function paint() {
  drawing.render({ x: view.x, y: view.y, mpp: view.mpp / size.dpr }, scene());
  readout(letter(pen, size.dpr));
  report();
}

let before = 0;
function frame(now) {
  const dt = Math.min(.1, (now - before) / 1000); before = now;
  if (playing) {
    carry += dt * YEARS_PER_SECOND;
    if (carry >= STEP_YEARS) {
      show(year + Math.floor(carry / STEP_YEARS) * STEP_YEARS); carry %= STEP_YEARS;
      if (year >= LAST_YEAR) play(false);
    }
  }
  if (dirty) { dirty = false; paint(); }
  requestAnimationFrame(frame);
}

// ---- the rest ------------------------------------------------------------

$('save').onclick = () => {
  paint();
  const c = document.createElement('canvas'), k = size.dpr;
  c.width = map.width; c.height = map.height;
  const g = c.getContext('2d');
  g.drawImage(map, 0, 0);
  const t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
  const was = pointer; pointer = null; letter(t.getContext('2d'), k); pointer = was;
  g.drawImage(t, 0, 0);
  g.setTransform(k, 0, 0, k, 0, 0);
  g.fillStyle = '#ededed'; g.textAlign = 'right';
  g.font = '500 12px "Geist Mono", monospace';
  g.fillText(`Linth Released, model year ${year}. Data © swisstopo`, size.w - 24, size.h - 16);
  c.toBlob(b => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = `linth-released-year-${year}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
};
$('about-open').onclick = () => $('about').showModal();

if (document.fonts) document.fonts.ready.then(() => { dirty = true; });
resize();
requestAnimationFrame(frame);

$('banks').disabled = $('other').disabled = $('play').disabled = $('year').disabled = true;
loadTerrain().then(t => {
  terrain = t; river.field = t.field;
  drawing.setGround(t);
  say('');
}).catch(e => {
  console.error(e);
  say('The terrain could not be loaded from swisstopo. The river now runs on flat ground. Reload the page to try again.');
}).finally(() => {
  $('banks').disabled = $('other').disabled = $('play').disabled = $('year').disabled = false;
  dirty = true;
});
