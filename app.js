// app.js: ties the model, the terrain and the map together.

import { River, Visits, describe, upperShare, STEP_YEARS, LAST_YEAR } from './sim.js';
import { choose, loadTerrain, flatField, wmsUrl, FLOOD_STEP } from './terrain.js';
import { Drawing } from './draw.js';

const YEARS_PER_SECOND = 40, COURSES = 60;
const SITES = ['linth', 'kander', 'aare', 'blatten'];
const query = new URLSearchParams(location.search), asked = query.get('place');
if (asked === 'anywhere' && !query.get('river')) { await (await import('./chooser.js')).choosePlace(); await new Promise(() => {}); }
let site;
if (asked === 'anywhere') {
  try {
    document.getElementById('status').textContent = 'Loading rivers and names from swisstopo and FOEN';
    site = await (await import('./sites/anywhere.js')).build(+query.get('e'), +query.get('n'), query.get('extent'), query.get('river'));
  } catch (e) { console.error(e); await (await import('./chooser.js')).choosePlace('This river could not be loaded. Choose a place again.'); await new Promise(() => {}); }
} else site = (await import(`./sites/${SITES.includes(asked) ? asked : 'linth'}.js`)).default;
const FRAME = site.frame, lake = site.lake, K = upperShare(site), NAME = site.river, CELL = site.cell || 10;
choose(site);
const $ = id => document.getElementById(id);
const map = $('map'), labels = $('labels'), pen = labels.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const say = (t, kind) => { $('status').textContent = t; $('dot').className = 'status-dot' + (kind ? ' status-' + kind : ''); };

let drawing;
try { drawing = new Drawing(map, site); } catch (e) {
  console.error(e);
  say('This map needs WebGL 2, which this browser does not offer. A current Chrome, Firefox, Safari or Edge will show it.', 'error');
  throw e;
}

// Fit the page to the place.
document.title = `${NAME} Released`;
$('title').innerHTML = site.title.split('<br>').map(t => t.replace(/[<>&]/g, '')).join('<br>');
if (site.title.length > 24) $('title').style.fontSize = '27px';
$('subtitle').textContent = `${site.subtitle} | model on swisstopo terrain | beta version`;
for (const a of document.querySelectorAll('#places a')) if (a.dataset.place === site.id) a.setAttribute('aria-current', 'page');
for (const e of document.querySelectorAll(lake ? '.only-river' : '.only-lake')) e.remove();
$('views').innerHTML = site.views.map(([n], i) => `<button type="button" data-fit="${i}">${n}</button>`).join('');
for (const [k, [a, b, c]] of Object.entries(site.ranges || {})) { $(k).min = a; $(k).max = b; $(k).step = c; }
for (const k of ['width', 'erosion', 'downhill', 'arms']) if ($(k)) $(k).value = site.defaults[k];
if (site.note) $('river-note').textContent = site.note; else $('river-note').remove();
if (lake) {
  $('lake-title').textContent = lake.name;
  $('rise').max = lake.max; $('sediment').value = lake.sediment / 1000;
  $('quick').innerHTML = lake.quick.map(([n, v]) => `<button type="button" data-rise="${v}">${n}</button>`).join('');
  $('w-rise').textContent = lake.why; $('w-natural').textContent = lake.whyNatural; $('w-sediment').textContent = lake.whySediment;
  $('route-title').textContent = `${NAME} below the fork`; $('route-old').textContent = site.old.label;
}

const river = new River(site, flatField(), {}, 4);
const visits = new Visits(site, 2 * CELL);
const flat = l => Float32Array.from(l.flat());
const context = site.water.map(l => drawing.strip(flat(l), 1));
const canal = [site.upper && site.upper.line, site.before || site.lower.line].filter(Boolean).map(l => drawing.strip(flat(l), 1));

let terrain = null, year = 0, playing = false, carry = 0, dirty = true, many = false, pointer = null;
let banks = null, banksOf = null, deltaOf = null;

// ---- the view ------------------------------------------------------------

const view = { x: 0, y: 0, mpp: 10 };      // here: metres per CSS pixel
let size = { w: 1, h: 1, dpr: 1 }, shown = 0;

function fit(name) {
  const [x0, x1, y0, y1] = site.views[name][1];
  view.mpp = Math.max((x1 - x0) / (size.w - 16), (y1 - y0) / (size.h - 16));
  view.x = (x0 + x1) / 2; view.y = (y0 + y1) / 2;
  shown = name; dirty = true;
}
function keepInside() {
  view.mpp = Math.min(50, Math.max(CELL * .08, view.mpp));
  view.x = Math.min(FRAME.x1, Math.max(FRAME.x0, view.x));
  view.y = Math.min(FRAME.y1, Math.max(FRAME.y0, view.y));
}
function resize() {
  const r = map.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!r.width || !r.height) return;
  size = { w: r.width, h: r.height, dpr };
  drawing.resize(Math.round(r.width * dpr), Math.round(r.height * dpr));
  labels.width = map.width; labels.height = map.height;
  if (shown !== null) fit(shown);
  dirty = true;
}
new ResizeObserver(resize).observe(map);

const toWorld = (px, py) => [view.x + (px - size.w / 2) * view.mpp, view.y - (py - size.h / 2) * view.mpp];
const toScreen = (x, y) => [(x - view.x) / view.mpp + size.w / 2, (view.y - y) / view.mpp + size.h / 2];
function zoomAt(px, py, f) {
  const [x, y] = toWorld(px, py);
  view.mpp *= f; keepInside();
  view.x = x - (px - size.w / 2) * view.mpp; view.y = y + (py - size.h / 2) * view.mpp;
  keepInside(); shown = null; dirty = true;
}

// ---- the shoreline can be taken hold of ----------------------------------

let shore = null, wish = null;             // being dragged; level asked for
const level = () => river.states[year / STEP_YEARS].level;
const floodAt = (px, py) => { const t = terrain && terrain.at(...toWorld(px, py)); return t && t.flood < 255 ? t.flood * FLOOD_STEP : null; };
// Where each handle's line meets the edge of the water.
function gripsAt() {
  if (!lake || !terrain || many) return [];
  return lake.handles.map(([a, b]) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10);
    let last = a;
    for (let i = 0; i <= n; i++) {
      const p = [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n], t = terrain.at(...p);
      if (t && t.flood * FLOOD_STEP <= Math.max(.02, level())) last = p;
    }
    return toScreen(...last);
  });
}
function onShore(px, py) {
  if (!lake || !terrain || many) return false;
  if (gripsAt().some(g => Math.hypot(g[0] - px, g[1] - py) < 18)) return true;
  let wet = 0, dry = 0;
  for (let k = 0; k < 8; k++) {
    const f = floodAt(px + 6 * Math.cos(k * .785), py + 6 * Math.sin(k * .785));
    if (f === null) dry++; else if (f <= Math.max(.02, level())) wet++; else dry++;
  }
  return wet > 1 && dry > 1;
}
function pull(p) {
  const f = floodAt(...p);
  if (f === null) return;
  const s = river.states[year / STEP_YEARS];
  wish = Math.round(Math.max(0, Math.min(lake.max, f < .03 ? 0 : f - (s.level - river.p.rise))) * 10) / 10;
}
function grips() {
  for (const [x, y] of gripsAt()) {
    pen.lineWidth = 1; pen.fillStyle = shore ? '#fff' : '#000'; pen.strokeStyle = '#fff';
    pen.fillRect(x - 8, y - 8, 16, 16); pen.strokeRect(x - 8.5, y - 8.5, 17, 17);
    pen.strokeStyle = shore ? '#000' : '#fff';
    pen.beginPath();
    for (const d of [-1, 1]) { pen.moveTo(x + 2.5 * d, y - 3); pen.lineTo(x + 5.5 * d, y); pen.lineTo(x + 2.5 * d, y + 3); }
    pen.stroke();
    pen.textAlign = 'left';
    halo(pen, `Lake +${Math.max(0, level()).toFixed(1)} m`, x + 14, y - 14, '#fff');
  }
}

const fingers = new Map();
const local = e => { const r = map.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
map.addEventListener('pointerdown', e => {
  map.setPointerCapture(e.pointerId);
  if (!fingers.size && onShore(...local(e))) { shore = e.pointerId; play(false); map.classList.add('shore'); dirty = true; return; }
  fingers.set(e.pointerId, local(e)); map.classList.add('drag');
});
map.addEventListener('pointermove', e => {
  const p = local(e), q = fingers.get(e.pointerId);
  pointer = p; dirty = true;
  if (shore === e.pointerId) { pull(p); return; }
  if (!q) { map.classList.toggle('shore', onShore(...p)); return; }
  if (fingers.size === 2) {
    const o = [...fingers].find(f => f[0] !== e.pointerId)[1];
    zoomAt((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, Math.hypot(q[0] - o[0], q[1] - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])));
  }
  const k = 1 / fingers.size;
  view.x -= (p[0] - q[0]) * view.mpp * k; view.y += (p[1] - q[1]) * view.mpp * k;
  keepInside(); shown = null;
  fingers.set(e.pointerId, p);
});
for (const t of ['pointerup', 'pointercancel']) map.addEventListener(t, e => { if (shore === e.pointerId) { shore = null; map.classList.remove('shore'); dirty = true; } fingers.delete(e.pointerId); if (!fingers.size) map.classList.remove('drag'); });
map.addEventListener('pointerleave', () => { pointer = null; dirty = true; });
map.addEventListener('wheel', e => { e.preventDefault(); zoomAt(...local(e), Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .012 : .004))); }, { passive: false });
map.addEventListener('dblclick', e => zoomAt(...local(e), .5));
map.addEventListener('keydown', e => {
  const s = 60 * view.mpp, m = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key];
  if (m) { view.x += m[0]; view.y += m[1]; keepInside(); shown = null; dirty = true; e.preventDefault(); }
  else if (e.key === '+' || e.key === '=') zoomAt(size.w / 2, size.h / 2, .7);
  else if (e.key === '-') zoomAt(size.w / 2, size.h / 2, 1.43);
});
for (const b of document.querySelectorAll('[data-zoom]')) b.onclick = () => zoomAt(size.w / 2, size.h / 2, +b.dataset.zoom);
for (const b of document.querySelectorAll('[data-fit]')) b.onclick = () => fit(+b.dataset.fit);

// ---- time and changes ----------------------------------------------------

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
$('play').onclick = () => { play(!playing); news(); };
$('year').oninput = e => { play(false); show(+e.target.value); news(); };

// Run a change to the river from the year shown on, and throw away what was
// drawn for the years after it.
function change(action) {
  const before = [...river.states, ...river.oxbows];
  action();
  const keep = new Set([...river.states, ...river.oxbows]);
  for (const s of before) if (!keep.has(s)) {
    for (const k of ['band', 'bandA', 'bandB']) { drawing.free(s[k]); s[k] = null; }
    for (const m of s.arms || []) { drawing.free(m.band); m.band = null; }
  }
  // A rerouted or refilled year is a new state: draw and count it afresh.
  const l = river.last, isNew = !before.includes(l);
  if (isNew) { l.bandA = l.bandB = null; l.fresh = undefined; }
  visits.forgetAfter(river.states.length - (isNew ? 1 : 0));
  drawing.done = null; deltaOf = null;
  dirty = true;
}
function setting(name, value) {
  change(() => {
    const held = river.heldAt(year);
    river.p[name] = value;
    if (year === 0) { startOver(held); return; }
    river.truncate(year); river.held = held;
    if (name === 'rise' || name === 'natural') river.relevel(river.p.rise);
  });
  recount();
}
function startOver(held) {
  visits.first.fill(0);
  river.held = true; river.reset();
  if (!held) river.setHeld(false, 0);
}

$('banks').onclick = () => {
  const held = many ? true : !river.heldAt(year);
  change(() => river.setHeld(held, year));
  if (many) { pick('view', 'one'); setView('one'); }
  if (!held && year < LAST_YEAR) { if (calm) show(year + 200); else play(true); }
  news();
};
$('other').onclick = () => {
  if (many) { pick('view', 'one'); setView('one'); }
  change(() => { river.seed = 1 + Math.floor(Math.random() * 1e6); startOver(false); });
  if (wanted === 'hold') ground('hold');
  show(0); if (calm) show(300); else play(true);
  news();
};
$('restart').onclick = () => { play(false); change(() => startOver(true)); show(0); news(); };

for (const [id, toModel] of [['width', v => v], ['erosion', v => v], ['downhill', v => v], ['arms', v => v], ['rise', v => v], ['sediment', v => v * 1000]]) {
  if ($(id)) $(id).oninput = e => setting(id, toModel(+e.target.value));
}
for (const b of document.querySelectorAll('[data-rise]')) b.onclick = () => { $('rise').value = b.dataset.rise; setting('rise', +b.dataset.rise); };
if (lake) $('natural').onchange = e => { setting('natural', e.target.value === 'natural'); };
if (lake) $('route').onchange = e => {
  const route = e.target.value;
  change(() => {
    const held = river.heldAt(year);
    river.truncate(year); river.held = held;
    if (year === 0) { river.p.route = route; startOver(held); } else river.reroute(route);
  });
  if (route === 'old') say(site.old.note);
  else news();
  recount();
};
const pick = (name, value) => { document.querySelector(`input[name="${name}"][value="${value}"]`).checked = true; };
for (const q of document.querySelectorAll('.q')) q.onclick = () => {
  const box = $(q.getAttribute('aria-controls')); box.hidden = !box.hidden; q.setAttribute('aria-expanded', !box.hidden);
};

function news() {
  if (!terrain) return;
  if (many) return progress();
  const s = river.states[year / STEP_YEARS], held = river.heldAt(year), k = river.states.findIndex(x => x.join && x.route === 'lake');
  if (k > 0 && year >= k * STEP_YEARS && s.join) say(`In year ${k * STEP_YEARS} the ${NAME} ${site.joinText}. It no longer flows through the ${lake.name}.`);
  else if (held) say(playing || year ? 'The banks are held, so the river stays where it is.' + (lake ? ' Only the delta grows.' : '') : 'Terrain loaded. Release the banks to let the river move.');
  else say('The banks are released. Drag the timeline to look at any year.');
}

// ---- likelihood: many courses at once ------------------------------------

let runs = [], job = 0, workers = [], waiting = 0, chanceOf = '';
const grid = { w: (FRAME.x1 - FRAME.x0) / (4 * CELL), h: (FRAME.y1 - FRAME.y0) / (4 * CELL) };

function stopRuns() { clearTimeout(waiting); workers.forEach(w => w.terminate()); workers = []; }
function recount() { if (many) { stopRuns(); say('Calculating courses', 'loading'); waiting = setTimeout(startRuns, 500); } else runs = []; }
function startRuns() {
  stopRuns(); runs = []; chanceOf = ''; job++;
  const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)), p = river.p, now = job;
  const params = { width: p.width, erosion: p.erosion, downhill: p.downhill, sediment: p.sediment, rise: p.rise, natural: p.natural, arms: p.arms, route: lake ? $('route').querySelector('input:checked').value : 'lake' };
  for (let i = 0; i < n; i++) {
    const w = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => {
      if (data.job !== job || now !== job) return;
      const at = [], when = [];
      data.first.forEach((v, c) => { if (v) { at.push(c); when.push(v); } });
      runs.push({ at: Uint32Array.from(at), when: Uint8Array.from(when), stats: data.stats });
      dirty = true; progress();
      if (runs.length === COURSES) stopRuns();
    };
    w.onerror = e => { console.error(e); say('The likelihood map could not be calculated in this browser.', 'error'); };
    w.postMessage({ job, site, field: river.field.data, params, seeds: Array.from({ length: COURSES }, (_, k) => k + 1).filter(k => k % n === i) });
    workers.push(w);
  }
  progress(); dirty = true;
}
function progress() {
  if (runs.length < COURSES) say(`Calculating courses: ${runs.length} of ${COURSES}`, 'loading');
  else say(year < 100 ? 'All 60 courses calculated. Move the timeline to see how the picture spreads.' : `Share of ${COURSES} courses that have passed a place by year ${year}. Point at the map for the number.`);
}
let counts = null;
function chance() {
  const key = year + '|' + runs.length + '|' + job;
  if (key === chanceOf) return;
  chanceOf = key;
  counts = new Uint8Array(grid.w * grid.h);
  const upto = year / STEP_YEARS + 1;
  for (const r of runs) for (let i = 0; i < r.at.length; i++) if (r.when[i] <= upto) counts[r.at[i]]++;
  const n = Math.max(1, runs.length);
  drawing.setChance(grid.w, grid.h, counts.map(v => 255 * v / n));
}
function setView(v) {
  many = v === 'many';
  play(false);
  if (many) { if (year < 100) show(500); if (runs.length < COURSES) startRuns(); else progress(); } else { stopRuns(); if (runs.length < COURSES) runs = []; news(); }
  dirty = true;
}
$('view').onchange = e => setView(e.target.value);

// ---- ground layer --------------------------------------------------------

const pictures = {};
let wanted = '';
const GROUND = {
  '': 'Tint on the plain: height above or below the river nearby. Light is low. Old channels appear as threads.',
  hold: 'Light ground gives way, dark ground holds. The steps come from height above the river, the patches are random differences between banks. New random patches come with each new course.',
  'ch.swisstopo.geologie-geocover': 'Geological map for comparison. The model does not read it.',
  'ch.swisstopo.hiks-dufour': 'Dufour map, 19th century.',
  'ch.swisstopo.hiks-siegfried': 'Siegfried map, late 19th and early 20th century.',
  'ch.swisstopo.pixelkarte-grau': 'National map. The model ignores everything built.',
  'ch.swisstopo.swissimage': 'SWISSIMAGE.',
};
async function ground(layer) {
  wanted = layer;
  $('ground-text').textContent = GROUND[layer];
  $('sub-ground').textContent = document.querySelector(`#under input[value="${layer}"]`).nextElementSibling.textContent;
  dirty = true;
  if (!layer) { drawing.setUnder(null, 0); return; }
  if (layer === 'hold') { if (terrain) drawing.setUnder(terrain.resistance(river.seed), 3); return; }
  try {
    if (!pictures[layer]) {
      say('Loading map from swisstopo', 'loading');
      const r = await fetch(wmsUrl(layer, Math.min(4096, drawing.maxTex)));
      if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image')) throw new Error('WMS ' + r.status);
      pictures[layer] = await createImageBitmap(await r.blob());
    }
    if (wanted !== layer) return;
    drawing.setUnder(pictures[layer], layer.endsWith('swissimage') ? 2 : layer.endsWith('geocover') ? 4 : 1); news();
  } catch (err) {
    console.error(err);
    if (wanted === layer) say('swisstopo did not deliver this map. Choose it again to retry.', 'error');
  }
  dirty = true;
}
$('under').onchange = e => ground(e.target.value);

// ---- lettering -----------------------------------------------------------

function halo(g, s, x, y, color) { g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.75)'; g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y); }
function letter(g, k) {
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, size.w, size.h);
  g.textBaseline = 'middle'; g.lineJoin = 'round';
  const small = size.w < 700;
  g.font = `500 ${small ? 10 : 12}px "Geist Mono", monospace`;
  for (const [name, x, y, kind] of site.places) {
    const [px, py] = toScreen(x, y);
    if (px < -60 || py < 0 || px > size.w + 60 || py > size.h) continue;
    if (view.mpp > 25 && site.minor.includes(name)) continue;
    if (small && view.mpp > 25 && !site.major.includes(name)) continue;
    const turn = !kind && px + 10 + g.measureText(name).width > size.w;
    g.textAlign = kind ? 'center' : turn ? 'right' : 'left';
    halo(g, name, px + (kind ? 0 : turn ? -8 : 8), py, kind === 1 ? '#8fa9bd' : kind === 2 ? '#9b9b9b' : '#e4e4e4');
    if (!kind) { g.strokeRect(px - 2, py - 2, 4, 4); g.fillRect(px - 2, py - 2, 4, 4); }
  }
  const target = 110 * view.mpp, p = Math.pow(10, Math.floor(Math.log10(target))), m = [5, 2, 1].find(f => f * p <= target) * p;
  const x = 16, y = size.h - 20, w = m / view.mpp, label = m >= 1000 ? m / 1000 + ' km' : m + ' m';
  g.textAlign = 'left';
  halo(g, label, x + w + 8, y, '#ededed');
  g.lineWidth = 1; g.strokeStyle = '#ededed';
  g.beginPath(); g.moveTo(x + .5, y - 4); g.lineTo(x + .5, y + .5); g.lineTo(x + w + .5, y + .5); g.lineTo(x + w + .5, y - 4); g.stroke();
}

function readout() {
  if (!pointer || !terrain || fingers.size || shore) return;
  const [x, y] = toWorld(...pointer), t = terrain.at(x, y);
  if (!t) return;
  const lines = [];
  if (many && counts && !t.lake) {
    const n = counts[Math.floor((FRAME.y1 - y) / (4 * CELL)) * grid.w + Math.floor((x - FRAME.x0) / (4 * CELL))];
    lines.push(`${n} of ${runs.length} courses by year ${year}`);
  } else if (!many && !t.lake) {
    const f = visits.first[Math.floor((FRAME.y1 - y) / (2 * CELL)) * visits.w + Math.floor((x - FRAME.x0) / (2 * CELL))];
    if (f > 1 && f <= year / STEP_YEARS + 1) lines.push(`River first here in year ${(f - 1) * STEP_YEARS}`);
  }
  if (!t.lake) {
    lines.push(`${t.z.toFixed(1)} m a.s.l.` + (Math.abs(t.above) < 60 ? `, ${Math.abs(t.above).toFixed(1)} m ${t.above < 0 ? 'below' : 'above'} the river` : ''));
    if (t.flood < 125) lines.push(`Under water when the lake is ${(t.flood * FLOOD_STEP).toFixed(1)} m higher`);
  }
  pen.textAlign = pointer[0] > size.w - 330 ? 'right' : 'left';
  lines.forEach((s, i) => halo(pen, s, pointer[0] + (pen.textAlign === 'left' ? 16 : -16), pointer[1] + 18 + i * 16, '#e0e0e0'));
}

// ---- one picture ---------------------------------------------------------

function scene() {
  const index = year / STEP_YEARS, s = river.states[index], held = river.heldAt(year);
  if (held && banksOf !== s) {
    if (banks) banks.forEach(b => drawing.free(b));
    banks = [];
    for (const [line, w] of [[s.a, s.width * K], [s.b, s.width]]) for (const side of [1, -1]) { const b = drawing.strip(line, 1, side * (w / 2 + Math.min(45, .75 * site.defaults.width))); if (b) banks.push(b); }
    banksOf = s;
  }
  if (lake && deltaOf !== s) {
    deltaOf = s;
    const bed = river.bedAt(index), m = new Uint8Array(bed.length), { w, h } = lake.grid, first = river.bed0;
    for (let i = 0; i < bed.length; i++) if (bed[i] !== first[i] && bed[i] === bed[i]) m[i] = Math.max(0, Math.min(255, 128 + (bed[i] - s.level + .6) * 40));
    // Close the seam between new land and the old shore.
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) { const c = j * w + i; if (!(bed[c] < s.level)) for (const d of [-1, 1, -w, w]) if (bed[c + d] !== first[c + d] && bed[c + d] > s.level - .3) m[c] = 255; }
    const soft = m.slice();
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) { const c = j * w + i; if (m[c] || m[c + 1] || m[c - 1] || m[c + w] || m[c - w]) soft[c] = (4 * m[c] + 2 * (m[c - 1] + m[c + 1] + m[c - w] + m[c + w]) + m[c - w - 1] + m[c - w + 1] + m[c + w - 1] + m[c + w + 1]) / 16; }
    drawing.setDelta(soft);
  }
  if (many) chance();
  return { river, index, context, canal, dpr: size.dpr, banks: held ? banks : null, likely: many };
}

const rows = list => list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
const swatch = (list, title) => `<b>${title}</b>` + list.map(([c, t, line]) => `<div><i style="background:${c}"${line ? ' class="line"' : ''}></i>${t}</div>`).join('');
const setHtml = (el, html) => { if (el.html !== html) { el.html = html; el.innerHTML = html; } };

function report() {
  const index = year / STEP_YEARS, s = river.states[index], held = !many && river.heldAt(year);
  for (let i = 0; i <= index; i++) { const q = river.states[i]; if (q.fresh === undefined) q.fresh = visits.mark(q, i + 1); }
  let area = 0;
  for (let i = 1; i <= index; i++) area += river.states[i].fresh;
  if (many && runs.length > 4) {
    const col = k => runs.map(r => r.stats[index * 7 + k]).sort((a, b) => a - b), q = (v, f) => v[Math.min(v.length - 1, Math.floor(f * v.length))];
    const range = (k, d, u) => { const v = col(k); return `${q(v, .5).toFixed(d)}${u} <small>${q(v, .1).toFixed(d)}–${q(v, .9).toFixed(d)}</small>`; };
    const past = col(5).filter(v => v).length;
    setHtml($('stats'), rows([['River length', range(0, 0, ' km')], ['Loops cut off', range(1, 0, '')], ['Ground reworked', range(2, 1, ' km²')], ...(lake ? [['New land in the lake', range(3, 2, ' km²')], [`${NAME} bypasses the lake`, `${past} of ${runs.length}`]] : [])]));
  } else if (!many) {
    const d = describe(s, river);
    setHtml($('stats'), rows([['River length', d.length.toFixed(1) + ' km'], ['Loops cut off', d.cuts], ['Ground reworked', area.toFixed(1) + ' km²'], ...(lake ? [['New land in the lake', d.land.toFixed(2) + ' km²'], [`${NAME} flows`, d.join ? 'past the lake' : 'into the lake']] : [['Side arms', d.arms]])]));
  }
  $('banks').setAttribute('aria-checked', held);
  $('banks-text').textContent = held ? 'Banks held' : 'Banks released';
  $('sub-view').textContent = many ? `Median of ${runs.length} courses, small: 10th to 90th percentile` : 'One possible course of many';
  setHtml($('view-text'), many
    ? 'Sixty courses with different banks. Width, erosion and sediment vary around your settings, because nobody knows them exactly. All start at year 0 with released banks. This is likelihood within the model, not in reality. <a href="method.html#likelihood" style="color:var(--link)">How far to trust it</a>'
    : 'This exact course will almost certainly never happen: small differences in the banks lead elsewhere. Press Another course to see that, or Likelihood for what the courses share.');
  if (lake) {
    const plus = v => (v < -.05 ? '−' : '+') + Math.abs(v).toFixed(1);
    $('sub-lake').textContent = `Level ${plus(s.level)} m, about ${(lake.mean + s.level).toFixed(1)} m a.s.l.` + (river.p.natural ? ` High water ${plus(s.high)} m` : '');
    $('o-rise').textContent = plus(river.p.rise) + ' m';
    $('o-sediment').textContent = $('sediment').value === '0' ? 'none' : $('sediment').value + ',000 m³ a year';
  }
  if ($('arms')) $('o-arms').textContent = $('arms').value;
  $('o-width').textContent = $('width').value + ' m';
  $('o-erosion').textContent = (+$('erosion').value).toFixed(2).replace(/0$/, '') + ' m a year';
  $('o-downhill').textContent = (+$('downhill').value).toFixed(1);
  $('year').value = year;
  $('year').setAttribute('aria-valuetext', `Year ${year}`);
  $('o-year').textContent = 'Year ' + year;
  setHtml($('legend'), many
    ? swatch([['#f2deae', 'over 80 %'], ['#baa878', '60 to 80 %'], ['#7d8c7d', '40 to 60 %'], ['#476978', '20 to 40 %'], ['#293d4f', '5 to 20 %'], ['#999', site.before ? 'river before 2025' : 'river today', 1]], 'Courses passing here')
    : swatch([['#dbedf7', 'river', 1], ['#6694b3', 'cut-off channel'], ['#dec9a1', 'left just now'], ['#9e825c', 'left 90 years ago'], ['#5c5c4f', 'left 300 years ago'], ...(lake ? [['#998563', 'delta, new land']] : []), ...(lake && river.p.natural ? [['#38566b', 'high water']] : [])], 'River and ground'));
  // Timeline: a bar while the banks are held, a tick for every cut-off, a mark
  // where the river leaves the lake.
  let html = '', from = 0;
  if (!many) {
    for (const e of [...river.events, { t: LAST_YEAR }]) {
      if (river.heldAt(from) && e.t > from) html += `<b style="left:${from / 10}%;width:${(e.t - from) / 10}%"></b>`;
      from = e.t;
    }
    for (const t of new Set(river.oxbows.filter(o => o.loop).map(o => o.t))) html += `<i style="left:${t / 10}%"></i>`;
    const k = river.states.findIndex(x => x.join && x.route === 'lake');
    if (k > 0) html += `<u style="left:${k * STEP_YEARS / 10}%"></u>`;
  }
  setHtml($('ticks'), html);
}

function paint() {
  drawing.render({ x: view.x, y: view.y, mpp: view.mpp / size.dpr }, scene());
  letter(pen, size.dpr); grips(); readout();
  report();
}

let before = 0;
function frame(now) {
  const dt = Math.min(.1, (now - before) / 1000); before = now;
  if (playing) {
    carry += dt * YEARS_PER_SECOND;
    if (carry >= STEP_YEARS) {
      const was = river.states[year / STEP_YEARS].join;
      show(year + Math.floor(carry / STEP_YEARS) * STEP_YEARS); carry %= STEP_YEARS;
      if (!many && river.states[year / STEP_YEARS].join !== was) news();
      if (year >= LAST_YEAR) play(false);
    }
  }
  if (wish !== null) { if (wish !== river.p.rise) { $('rise').value = wish; setting('rise', wish); } wish = null; }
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
  letter(t.getContext('2d'), k);
  g.drawImage(t, 0, 0);
  g.setTransform(k, 0, 0, k, 0, 0);
  g.textAlign = 'right'; g.lineJoin = 'round';
  g.font = '500 12px "Geist Mono", monospace';
  halo(g, `${NAME} Released, ${many ? `share of ${runs.length} courses by` : 'model'} year ${year}. Data © swisstopo`, size.w - 16, size.h - 16, '#ededed');
  c.toBlob(b => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = `${site.id}-released-${many ? 'likelihood-' : ''}year-${year}.png`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
};

const controls = [...document.querySelectorAll('.side input, .side button, .time input, .time button')];
controls.forEach(c => { c.disabled = true; });
if (document.fonts) document.fonts.ready.then(() => { dirty = true; });
$('ground-text').textContent = GROUND[''];
resize();
requestAnimationFrame(frame);

loadTerrain().then(t => {
  terrain = t;
  change(() => river.setField(t.field));
  visits.first.fill(0);
  drawing.setGround(t);
  controls.forEach(c => { c.disabled = false; });
  news();
}).catch(e => {
  console.error(e);
  say('The terrain could not be loaded from swisstopo. Reload the page to try again.', 'error');
});
