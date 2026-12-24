// app.js: ties the model, the terrain and the map together.

import { River, Visits, describe, upperShare, STEP_YEARS, LAST_YEAR } from './sim.js';
import { choose, loadTerrain, prepare, flatField, wmsUrl, FLOOD_STEP } from './terrain.js';
import { Past, pastOf, NOW, FIRST } from './past.js';
import { detailSite, PARTS } from './detail.js';
import { Drawing } from './draw.js';
import { Near } from './ground.js';
import { coarser } from './rock.js';
import { readTerrain, shift, onGrid, findWay } from './own.js';
import * as cut from './section.js';

const YEARS_PER_SECOND = 40, COURSES = 60;
const SITES = ['linth', 'kander', 'aare', 'blatten'];
const query = new URLSearchParams(location.search), asked = query.get('place');
const menu = document.getElementById('examples'), list = document.getElementById('examples-list');
const openMenu = on => { list.hidden = !on; menu.setAttribute('aria-expanded', on); if (on) list.querySelector('a').focus(); };
menu.onclick = e => { e.stopPropagation(); openMenu(list.hidden); };
document.addEventListener('click', () => { if (!list.hidden) { list.hidden = true; menu.setAttribute('aria-expanded', false); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !list.hidden) { openMenu(false); menu.focus(); } });
document.getElementById('about').onclick = () => document.getElementById('about-box').showModal();
document.querySelector('#about-box [data-close]').onclick = () => document.getElementById('about-box').close();
if (asked === 'anywhere' && !query.get('river')) { await (await import('./chooser.js')).choosePlace(); await new Promise(() => {}); }
let site;
if (asked === 'own') site = await (await import('./own.js')).askForModel();
else if (asked === 'anywhere') {
  try {
    document.getElementById('status').textContent = 'Loading rivers and names from swisstopo and FOEN';
    site = await (await import('./sites/anywhere.js')).build(+query.get('e'), +query.get('n'), query.get('extent'), query.get('river'));
  } catch (e) { console.error(e); await (await import('./chooser.js')).choosePlace('This river could not be loaded. Choose a place again.'); await new Promise(() => {}); }
} else site = (await import(`./sites/${SITES.includes(asked) ? asked : 'linth'}.js`)).default;
// A part of the map on a finer grid, if the address asks for one.
const whole = site, NATIVE = site.cell || 10;
let lost = '';
if (PARTS[query.get('cell')] && +query.get('cell') < NATIVE && site.id !== 'own') {
  const part = detailSite(site, +query.get('cell'), +query.get('e2'), +query.get('n2'), pastOf(site));
  if (part) site = part; else lost = 'No river runs through that part, so the whole map is shown.';
}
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
const subtitle = () => { $('subtitle').textContent = `${past ? `Where the ${NAME} may have run before our time` : site.subtitle} | ${site.id === 'own' ? '' : 'model on swisstopo terrain | '}beta version`; };
if (site.local) for (const e of document.querySelectorAll('#under input[value^="ch."]')) e.parentElement.remove();
if (site.id === 'own') { $('upload').remove(); $('grid').remove(); }
if (site.local) $('year-map').remove();
for (const a of document.querySelectorAll('#places a')) if (a.dataset.place === site.id) a.setAttribute('aria-current', 'page');
if (SITES.includes(site.id)) $('examples').setAttribute('aria-current', 'page');
for (const e of document.querySelectorAll(lake ? '.only-river' : '.only-lake')) e.remove();
$('views').innerHTML = site.views.map(([n], i) => `<button type="button" data-fit="${i}">${n}</button>`).join('');
for (const [k, [a, b, c]] of Object.entries(site.ranges || {})) { $(k).min = a; $(k).max = b; $(k).step = c; }
for (const k of ['width', 'erosion', 'downhill', 'arms', 'bedload']) if ($(k)) $(k).value = site.defaults[k];
if (site.note) $('river-note').textContent = site.note; else $('river-note').remove();
if (lake) {
  $('lake-title').textContent = lake.name;
  $('rise').max = lake.max; $('sediment').value = lake.sediment / 1000;
  $('quick').innerHTML = lake.quick.map(([n, v]) => `<button type="button" data-rise="${v}">${n}</button>`).join('');
  $('w-rise').textContent = lake.why; $('w-natural').textContent = lake.whyNatural; $('w-sediment').textContent = lake.whySediment;
  $('route-title').textContent = `${NAME} below the fork`; $('route-old').textContent = site.old.label;
}

let river = new River(site, flatField(), {}, 4), past = false;
subtitle();
const visits = new Visits(site, Math.max(4, 2 * CELL));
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
  view.mpp = Math.min(50, Math.max(Math.min(.8, CELL * .08), view.mpp));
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
  if (!lake || !terrain || many || past) return [];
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
  if (!lake || !terrain || many || past) return false;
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
  pressed = local(e); grabbed = tool ? null : endAt(...pressed);
  if (grabbed) { map.classList.add('drag'); return; }
  if (!tool && !fingers.size && onShore(...local(e))) { shore = e.pointerId; play(false); map.classList.add('shore'); dirty = true; return; }
  fingers.set(e.pointerId, local(e)); map.classList.add('drag');
});
map.addEventListener('pointermove', e => {
  const p = local(e), q = fingers.get(e.pointerId);
  pointer = p; dirty = true;
  if (grabbed) { grabbed[0][grabbed[1]] = toWorld(...p); return; }
  if (shore === e.pointerId) { pull(p); return; }
  if (!q) { map.classList.toggle('shore', !tool && (!!endAt(...p) || onShore(...p))); return; }
  if (fingers.size === 2) {
    const o = [...fingers].find(f => f[0] !== e.pointerId)[1];
    zoomAt((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, Math.hypot(q[0] - o[0], q[1] - o[1]) / Math.max(1, Math.hypot(p[0] - o[0], p[1] - o[1])));
  }
  const k = 1 / fingers.size;
  view.x -= (p[0] - q[0]) * view.mpp * k; view.y += (p[1] - q[1]) * view.mpp * k;
  keepInside(); shown = null;
  fingers.set(e.pointerId, p);
});
for (const t of ['pointerup', 'pointercancel']) map.addEventListener(t, e => { if (grabbed) { grabbed = null; keepDrawn(); map.classList.remove('drag'); return; } if (tool && pressed && t === 'pointerup' && Math.hypot(local(e)[0] - pressed[0], local(e)[1] - pressed[1]) < 5) addPoint(toWorld(...local(e))); if (shore === e.pointerId) { shore = null; map.classList.remove('shore'); dirty = true; } fingers.delete(e.pointerId); if (!fingers.size) map.classList.remove('drag'); });
map.addEventListener('pointerleave', () => { pointer = null; dirty = true; });
map.addEventListener('wheel', e => { e.preventDefault(); zoomAt(...local(e), Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .012 : .004))); }, { passive: false });
map.addEventListener('dblclick', e => { if (tool || performance.now() - finished < 500) { if (tool && tool !== 'section') finish(); } else zoomAt(...local(e), .5); });
window.addEventListener('keydown', e => { if (tool && e.key === 'Escape') { setTool(null); } else if (tool && tool !== 'section' && e.key === 'Enter' && draft.length > 1) { finish(); e.preventDefault(); } });
map.addEventListener('keydown', e => {
  const s = 60 * view.mpp, m = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] }[e.key];
  if (m) { view.x += m[0]; view.y += m[1]; keepInside(); shown = null; dirty = true; e.preventDefault(); }
  else if (e.key === '+' || e.key === '=') zoomAt(size.w / 2, size.h / 2, .7);
  else if (e.key === '-') zoomAt(size.w / 2, size.h / 2, 1.43);
});
for (const b of document.querySelectorAll('[data-zoom]')) b.onclick = () => zoomAt(size.w / 2, size.h / 2, +b.dataset.zoom);
for (const b of document.querySelectorAll('[data-fit]')) b.onclick = () => fit(+b.dataset.fit);

// ---- sections, borders, own terrain --------------------------------------

let tool = null, draft = [], pressed = null, grabbed = null, finished = 0, shownSection = -1;
const drawn = { sections: [], borders: [], corridor: 0 }, KEY = 'released-rivers:' + (asked === 'anywhere' ? ['anywhere', query.get('e'), query.get('n'), query.get('river')].join(':') : site.id);
if (site.id !== 'own') try { Object.assign(drawn, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) { /* no storage here */ }
if (drawn.sections.length) shownSection = 0;
$('corridor').max = Math.round(site.defaults.width * 30 / 10) * 10; $('corridor').step = site.defaults.width > 30 ? 10 : 5; $('corridor').value = drawn.corridor;
const start = { a: site.upper && site.upper.line, b: site.lower.line };

function keepDrawn() { if (site.id !== 'own') try { localStorage.setItem(KEY, JSON.stringify(drawn)); } catch (e) { /* no storage here */ } dirty = true; }
function setTool(t) {
  tool = t; draft = [];
  map.classList.toggle('pen', !!t);
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === t);
  if (t === 'section') say('Click the two ends of the section.');
  else if (t === 'old') say('Click along the old river on the map, in either direction. Double-click or press Enter to finish, Esc to cancel.');
  else if (t === 'border') say('Click along the border. Double-click or press Enter to finish, Esc to cancel.');
  else news();
  dirty = true;
}
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(tool === b.dataset.tool ? null : b.dataset.tool);
function addPoint(p) {
  const l = draft[draft.length - 1];
  if (l && Math.hypot(l[0] - p[0], l[1] - p[1]) < 3 * view.mpp) return;
  draft.push(p);
  if (tool === 'section' && draft.length === 2) finish();
  dirty = true;
}
function finish() {
  const t = tool, pts = draft;
  if (pts.length > 1) {
    if (t === 'section') { drawn.sections.push(pts); shownSection = drawn.sections.length - 1; } else if (t === 'old') drawn.old = { pts, year: past ? calendar() : NOW }; else drawn.borders.push(pts);
  }
  finished = performance.now();
  setTool(null); keepDrawn(); listDrawn();
  if (t === 'border' && pts.length > 1) wallsChanged();
  if (t === 'old' && pts.length > 1) pastChanged();
}
const letterOf = i => String.fromCharCode(65 + i % 26);
function listDrawn() {
  $('drawn').replaceChildren(...drawn.sections.map((q, i) => item(`Section ${letterOf(i)}`, () => { shownSection = i; dirty = true; }, () => { drawn.sections.splice(i, 1); shownSection = Math.min(shownSection, drawn.sections.length - 1); })),
    ...drawn.borders.map((q, i) => item(`Border ${i + 1}`, null, () => { drawn.borders.splice(i, 1); wallsChanged(); })));
  if (drawn.old) {
    const row = item('Old course of', null, () => { drawn.old = null; pastChanged(); }), y = document.createElement('input');
    y.type = 'number'; y.min = 1000; y.max = NOW; y.value = drawn.old.year; y.setAttribute('aria-label', 'Year of the old course');
    y.onchange = () => { drawn.old.year = Math.max(1000, Math.min(NOW, Math.round(+y.value) || NOW)); y.value = drawn.old.year; keepDrawn(); pastChanged(); };
    row.children[0].after(y); $('drawn').append(row);
  }
}
function item(name, open, remove) {
  const row = document.createElement('div'), a = document.createElement(open ? 'button' : 'span'), b = document.createElement('button');
  a.textContent = name; if (open) { a.type = 'button'; a.onclick = open; }
  b.type = 'button'; b.textContent = 'Remove'; b.setAttribute('aria-label', 'Remove ' + name); b.onclick = () => { remove(); keepDrawn(); listDrawn(); };
  row.append(a, b);
  return row;
}
// The end of a section under the pointer, to drag it.
function endAt(px, py) {
  for (const q of drawn.sections) for (const k of [0, 1]) { const [x, y] = toScreen(...q[k]); if (Math.hypot(x - px, y - py) < 10) return [q, k]; }
  return null;
}
// Cells that borders run through, or that lie outside the corridor.
function walls() {
  const d = terrain.data, m = site.outside ? site.outside.slice() : new Uint8Array(d.w * d.h), half = drawn.corridor / 2;
  if (!drawn.borders.length && !half && !site.outside) return null;
  const paintLine = (l, r, v) => {
    for (let i = 1; i < l.length; i++) {
      const [ax, ay] = l[i - 1], [bx, by] = l[i], dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy || 1;
      for (let j = Math.max(0, Math.floor((FRAME.y1 - Math.max(ay, by) - r) / CELL)); j <= Math.min(d.h - 1, Math.floor((FRAME.y1 - Math.min(ay, by) + r) / CELL)); j++)
        for (let q = Math.max(0, Math.floor((Math.min(ax, bx) - r - FRAME.x0) / CELL)); q <= Math.min(d.w - 1, Math.floor((Math.max(ax, bx) + r - FRAME.x0) / CELL)); q++) {
          const x = FRAME.x0 + (q + .5) * CELL, y = FRAME.y1 - (j + .5) * CELL, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / ll));
          if (Math.hypot(ax + dx * t - x, ay + dy * t - y) <= r) m[j * d.w + q] = v;
        }
    }
  };
  if (half) {
    for (let i = 0; i < m.length; i++) m[i] = lake && !terrain.flood[i] ? 0 : 1;      // the delta may spread in the lake
    for (const l of [site.upper && site.upper.line, site.lower.line, site.old && river.p.route === 'old' && site.old.line].filter(Boolean)) paintLine(l, half, 0);
  }
  for (const l of drawn.borders) paintLine(l, 1.5 * CELL, 1);
  return m;
}
function wallsChanged() {
  if (!terrain) return;
  change(() => {
    const held = river.heldAt(year);
    terrain.data.walls = walls();
    if (year === 0) startOver(held); else { river.truncate(year); river.held = held; }
  });
  edges = null; recount();
  if (wanted === 'hold') ground('hold');
}
let edges = null;
function corridorEdges() {
  if (!drawn.corridor) return [];
  if (!edges) edges = [site.upper && site.upper.line, site.lower.line].filter(Boolean).flatMap(l => [1, -1].map(s => l.map((p, i) => { const a = l[Math.max(0, i - 1)], b = l[Math.min(l.length - 1, i + 1)], tx = b[0] - a[0], ty = b[1] - a[1], n = Math.hypot(tx, ty) || 1; return [p[0] - ty / n * s * drawn.corridor / 2, p[1] + tx / n * s * drawn.corridor / 2]; })));
  return edges;
}
$('corridor').oninput = e => { drawn.corridor = +e.target.value; edges = null; dirty = true; };
$('corridor').onchange = () => { keepDrawn(); wallsChanged(); };

function overlay(g) {
  const path = l => { g.beginPath(); l.forEach((p, i) => { const q = toScreen(...p); if (i) g.lineTo(...q); else g.moveTo(...q); }); };
  const stroke = (l, c, w, dash) => { path(l); g.setLineDash([]); g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = w + 3; g.stroke(); g.setLineDash(dash || []); g.strokeStyle = c; g.lineWidth = w; g.stroke(); g.setLineDash([]); };
  for (const l of corridorEdges()) { path(l); g.strokeStyle = 'rgba(200,190,255,.6)'; g.lineWidth = 1; g.setLineDash([6, 4]); g.stroke(); g.setLineDash([]); }
  for (const l of drawn.borders) stroke(l, '#c8beff', 3);
  if (past && drawn.old) stroke(drawn.old.pts, '#dec9a1', 1.5, [2, 4]);
  if (chosen !== CELL && chosen !== NATIVE) {                    // the part that would be loaded
    const [w, h] = PARTS[chosen], [cx, cy] = middle(), a = toScreen(cx - w / 2, cy + h / 2), b = toScreen(cx + w / 2, cy - h / 2);
    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.7)'; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    g.lineWidth = 1; g.strokeStyle = '#fff'; g.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    g.textAlign = 'left'; halo(g, `${chosen} m grid`, a[0] + 6, a[1] + 13, '#fff');
  }
  drawn.sections.forEach(([a, b], i) => {
    const on = i === shownSection, p = toScreen(...a), q = toScreen(...b);
    stroke([a, b], on ? '#fff' : '#a5a5a5', on ? 1.5 : 1, [10, 3, 2, 3]);
    g.textAlign = 'center';
    for (const [u, t] of [[p, letterOf(i)], [q, letterOf(i) + "'"]]) { g.fillStyle = on ? '#fff' : '#a5a5a5'; g.beginPath(); g.arc(u[0], u[1], 4, 0, 7); g.fill(); halo(g, t, u[0], u[1] - 13, '#fff'); }
    if (on && hover !== null) { g.fillStyle = '#c8beff'; g.beginPath(); g.arc(p[0] + (q[0] - p[0]) * hover, p[1] + (q[1] - p[1]) * hover, 4, 0, 7); g.fill(); }
  });
  if (tool && (draft.length || pointer)) { const l = draft.concat(pointer ? [toWorld(...pointer)] : []); if (l.length > 1) stroke(l, '#c8beff', 2); for (const p of draft) { const q = toScreen(...p); g.fillStyle = '#c8beff'; g.fillRect(q[0] - 3, q[1] - 3, 6, 6); } }
}

// Heights along the section shown, at the start, now and every hundred years.
let hover = null, lastCut = null;
function sectionNow() {
  if (shownSection < 0 || !drawn.sections[shownSection] || !terrain || !river.ground || many) return null;
  const [a, b] = drawn.sections[shownSection], s = cut.sample(a, b, Math.max(.5, CELL * .75)), G = river.ground, index = year / STEP_YEARS, now = river.states[index], bed = lake ? river.bedAt(index) : null;
  const cells = s.pts.map(p => G.cell(...p)), lakes = s.pts.map(p => { const c = river._cell(...p); return c >= 0 && river.wasLake[c] ? c : -1; });
  const take = (z, bd) => Float32Array.from(cells, (c, i) => c < 0 ? NaN : lakes[i] >= 0 ? lake.surface + bd[lakes[i]] : z[c]);
  s.was = take(G.start, river.bed0); s.now = take(heights, bed); s.rock = Float32Array.from(cells, c => c < 0 ? NaN : terrain.data.rock[c]); s.steps = [];
  if (year > 100) {
    const find = new Map(); cells.forEach((c, i) => { if (c >= 0) { if (find.has(c)) find.get(c).push(i); else find.set(c, [i]); } });
    const z = s.was.slice();
    for (let k = 1; k < index; k++) {
      const d = river.states[k].dig;
      if (d) for (let i = 0; i < d.cells.length; i++) if (mask[d.cells[i]]) { const f = find.get(d.cells[i]); if (f) for (const q of f) z[q] = d.z[i]; }
      if (k * STEP_YEARS % 100 === 0) s.steps.push({ year: k * STEP_YEARS, z: z.slice() });
    }
  }
  s.water = new Float32Array(s.n).fill(NaN);
  if (now.zb) for (const [l, z, w, d] of [[now.b, now.zb, now.width, river.depth[1]], [now.a, now.za, now.width * K, river.depth[0]]]) if (l.length) { const near = new Near(l, z, w); s.pts.forEach((p, i) => { const k = near.find(...p, 1); if (k >= 0 && near.d <= w * .55) s.water[i] = z[k] + .55 * d; }); }
  if (lake) s.pts.forEach((p, i) => { if (lakes[i] >= 0 && lake.surface + now.level > s.now[i]) s.water[i] = lake.surface + now.level; });
  return s;
}
const mask = new Uint8Array(Math.round((FRAME.x1 - FRAME.x0) / CELL) * Math.round((FRAME.y1 - FRAME.y0) / CELL));
function showSection() {
  const box = $('section'), on = shownSection >= 0 && !!drawn.sections[shownSection] && !many && !!terrain;
  if (box.hidden === on) { box.hidden = !on; document.body.classList.toggle('with-section', on); }
  if (!on) return;
  mask.fill(0);
  { const [a, b] = drawn.sections[shownSection]; for (const p of cut.sample(a, b, Math.max(.5, CELL * .75)).pts) { const c = river.ground.cell(...p); if (c >= 0) mask[c] = 1; } }
  const s = lastCut = sectionNow(), cv = $('section-map'), W = cv.clientWidth, H = cv.clientHeight, d = size.dpr;
  if (!s || !W) return;
  if (cv.width !== Math.round(W * d) || cv.height !== Math.round(H * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); }
  const g = cv.getContext('2d'), p = cut.plan(s, W, H), m = cut.areas(s);
  g.setTransform(d, 0, 0, d, 0, 0); cut.draw(g, p, W, H);
  if (hover !== null) { const i = Math.round(hover * (s.n - 1)), x = p.x0 + hover * p.w; g.strokeStyle = 'rgba(200,190,255,.8)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 10); g.lineTo(x, H - 22); g.stroke(); g.textAlign = hover > .7 ? 'right' : 'left'; const v = s.now[i] - s.was[i]; halo(g, `${s.now[i].toFixed(1)} m, ${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(1)} m`, x + (hover > .7 ? -8 : 8), 20, '#fff'); }
  setHtml($('section-title'), `Section ${letterOf(shownSection)} <small>${yearName()}</small>`);
  setHtml($('section-text'), past ? `The ground is today’s, only the river moves. <span>height ×${p.over.toFixed(1)}</span>` : `<i style="background:#c46246"></i>eroded ${m.cut.toFixed(0)} m² <i style="background:#dec9a1"></i>laid down ${m.fill.toFixed(0)} m² <span>height ×${p.over.toFixed(1)}</span>`);
}
$('section-map').onpointermove = e => { const r = e.currentTarget.getBoundingClientRect(); hover = Math.max(0, Math.min(1, (e.clientX - r.left - 58) / (r.width - 74))); dirty = true; };
$('section-map').onpointerleave = () => { hover = null; dirty = true; };
$('section-close').onclick = () => { shownSection = -1; dirty = true; };
$('section-save').onclick = () => { if (lastCut) save(new Blob([cut.toSvg(lastCut, `${NAME} Released, section ${letterOf(shownSection)}, year ${year}`)], { type: 'image/svg+xml' }), `${site.id}-section-${letterOf(shownSection)}-year-${year}.svg`); };
function save(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

// A design or a survey laid over the terrain of this place.
let design = null;
if ($('upload')) {
  $('design').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      say('Reading ' + file.name, 'loading');
      design = await readTerrain(file);
      $('design-place').hidden = design.swiss;
      if (design.swiss) lay(); else { const c = [Math.round(view.x + site.origin[0]), Math.round(view.y + site.origin[1])]; $('design-e').value = c[0]; $('design-n').value = c[1]; say('This file has no Swiss coordinates. Enter where its origin lies.'); }
    } catch (err) { console.error(err); say(err.message, 'error'); }
  };
  $('design-lay').onclick = () => { const t = { ...design, p: design.p && design.p.slice(), box: design.box.slice() }; shift(t, +$('design-e').value, +$('design-n').value); lay(t); };
  $('design-off').onclick = () => { $('design').value = ''; $('design-off').hidden = $('design-place').hidden = true; $('design-text').textContent = ''; site.lower.line = start.b; if (site.upper) site.upper.line = start.a; rebuild(raw.z, raw.before); };
}
function lay(t = design) {
  const over = onGrid(shifted(t), FRAME.x0, FRAME.y1, CELL, terrain.w, terrain.h);
  let n = 0;
  for (const v of over) if (v === v) n++;
  if (n < 20) { say('This terrain lies outside the map. Check its coordinates, or open the place under Anywhere.', 'error'); return; }
  const z = raw.z.slice(), has = p => { const c = river.ground.cell(...p); return c >= 0 && over[c] === over[c]; };
  for (let i = 0; i < z.length; i++) if (over[i] === over[i]) z[i] = over[i];
  let found = 0;
  const lead = l => { const i = l.findIndex(has); if (i < 0) return l; let j = l.length - 1; while (!has(l[j])) j--; found++; const a = Math.max(0, i - 1), b = Math.min(l.length - 1, j + 1); return b > a ? l.slice(0, a).concat(findWay(z, FRAME, CELL, terrain.w, terrain.h, l[a], l[b]), l.slice(b + 1)) : l; };
  if ($('design-river').checked) { site.lower.line = lead(start.b); if (site.upper) site.upper.line = lead(start.a); } else { site.lower.line = start.b; if (site.upper) site.upper.line = start.a; }
  $('design-off').hidden = false;
  $('design-text').textContent = `${t.name} covers ${(n * CELL * CELL / 1e4).toFixed(1)} ha.` + (found ? ' The river found a new way across it.' : ' The river does not touch it at the start.');
  rebuild(z, raw.z);
  say('Your terrain is in place. Release the banks to see what the river does with it.');
}
const shifted = t => { const c = { ...t, p: t.p && t.p.slice(), box: t.box.slice() }; shift(c, -site.origin[0], -site.origin[1]); return c; };
function rebuild(z, before) { play(false); year = past ? year : 0; laidOver = z === raw.z ? null : [z, before]; use({ ...prepare(z, before, raw.cover, raw.geology), got: raw.got }); recount(); news(); }

// ---- the ground as it is in the year shown -------------------------------

let heights = null, applied = [], raw = null;
const TILE = 128;
function syncGround(index) {
  const G = river.ground;
  if (!G || !terrain) return;
  const touched = new Set(), tw = Math.ceil(terrain.w / TILE), note = d => { for (let i = 0; i < d.cells.length; i++) { const c = d.cells[i]; touched.add(((c / terrain.w | 0) / TILE | 0) * tw + ((c % terrain.w) / TILE | 0)); } };
  let same = 0;
  while (same < applied.length && same <= index && applied[same] === (river.states[same].dig || null)) same++;
  if (same < applied.length) { applied.forEach(d => { if (d) note(d); }); heights.set(G.start); applied = []; same = 0; }
  for (let k = same; k <= index; k++) { const d = river.states[k].dig || null; applied.push(d); if (d) { note(d); for (let i = 0; i < d.cells.length; i++) heights[d.cells[i]] = d.z[i]; } }
  if (!touched.size) return;
  drawing.changeGround([...touched].map(t => { const x = t % tw * TILE, y = (t / tw | 0) * TILE, w = Math.min(TILE, terrain.w - x), h = Math.min(TILE, terrain.h - y); return [x, y, w, h, terrain.picture(heights, x, y, w, h)]; }));
}
// Take a prepared terrain into use, from year 0.
function use(t) {
  terrain = t;
  terrain.data.walls = walls();
  change(() => { river.held = true; river.events = []; river.setField(t.field, t.data); });
  visits.first.fill(0);
  heights = river.ground.start.slice(); applied = [];
  t.tex = t.picture(heights, 0, 0, t.w, t.h);
  drawing.setGround(t); t.tex = null;
  edges = null; dirty = true;
}

// ---- into the past -------------------------------------------------------

let future = null, laidOver = null;        // settings to come back to; a design in place
const calendar = () => FIRST + year;        // in the past the timeline runs from 1026 to today
const yearName = () => past ? String(calendar()) : 'year ' + year;
function setTime(back) {
  if (back === past || !terrain) return;
  if (back && !back.ready) { say('Working out a possible past', 'loading'); setTimeout(() => setTime({ ready: true }), 60); return; }
  back = !!back;
  play(false); stopRuns(); runs = []; chanceOf = '';
  for (const s of [...river.states, ...river.oxbows]) { for (const k of ['band', 'bandA', 'bandB']) drawing.free(s[k]); for (const m of s.arms || []) drawing.free(m.band); }
  const p = river.p, keep = { width: p.width, erosion: p.erosion, downhill: p.downhill, bedload: p.bedload };
  past = back; year = 0; drawing.done = null; deltaOf = banksOf = null;
  document.body.classList.toggle('past', past);
  pick('time', past ? 'past' : 'future');
  subtitle();
  // Before the landslide the ground was another one.
  const slide = site.before && raw.before, base = slide && past ? { ...site, lower: { ...site.lower, line: site.before }, base: [site.before], before: null } : site;
  choose(base);
  if (past) {
    future = { rise: p.rise, natural: p.natural, sediment: p.sediment, route: p.route, arms: p.arms };
    river = new Past(base, terrain.field, { ...keep, arms: 0, wind: +$('wind').value, past: pastOf(base, drawn.old) }, river.seed);
  } else river = new River(site, terrain.field, { ...keep, ...future }, river.seed);
  if (laidOver) use({ ...prepare(...laidOver, raw.cover, raw.geology), got: raw.got });
  else if (slide) use({ ...(past ? prepare(raw.before, null, raw.cover, raw.geology) : prepare(raw.z, raw.before, raw.cover, raw.geology)), got: raw.got });
  else use(terrain);
  if (past && $('year-map')) { pick('under', 'year'); ground('year'); } else if (wanted === 'year') { pick('under', ''); ground(''); } else if (wanted === 'hold') ground('hold');
  const q = new URLSearchParams(location.search);
  if (past) q.set('time', 'past'); else q.delete('time');
  try { history.replaceState(null, '', '?' + q); } catch (e) { /* the address stays as it is */ }
  show(past ? LAST_YEAR : 0); news(); if (many) startRuns();
}
function pastChanged() {
  if (!past) return;
  play(false);
  again(() => { river.p.past = pastOf(river.site, drawn.old); });
}

// ---- the grid of the terrain ---------------------------------------------

let chosen = CELL;
const middle = () => [Math.max(whole.frame.x0, Math.min(whole.frame.x1, view.x)), Math.max(whole.frame.y0, Math.min(whole.frame.y1, view.y))];
if ($('grid')) {
  $('cells').innerHTML = [...new Set([NATIVE, 2, .5])].filter(c => c <= NATIVE).map(c => `<label><input type="radio" name="cell" value="${c}"${c === CELL ? ' checked' : ''}><span>${c} m</span></label>`).join('');
  const tellGrid = () => {
    $('cell-text').textContent = chosen === CELL ? (CELL === NATIVE ? 'This is the whole map. A finer grid shows a part of it.' : 'This is a part of the map. Choose the coarsest grid to go back to the whole.') : chosen === NATIVE ? 'The whole map.' : `Covers ${PARTS[chosen].map(v => (v / 1000).toFixed(1)).join(' × ')} km. Move the map until the frame lies where you want it.`;
    $('cell-load').hidden = chosen === CELL; $('cell-load').textContent = chosen === NATIVE ? 'Load the whole map' : 'Load this part';
    dirty = true;
  };
  $('cells').onchange = e => {
    chosen = +e.target.value;
    // Zoom so that the frame can be seen and is not tiny.
    if (PARTS[chosen] && chosen !== CELL) { const s = Math.max(PARTS[chosen][0] / size.w, PARTS[chosen][1] / size.h); if (view.mpp < 1.1 * s || view.mpp > 8 * s) { view.mpp = 1.1 * s > view.mpp ? 1.4 * s : 5 * s; keepInside(); shown = null; } }
    tellGrid();
  };
  $('cell-load').onclick = () => {
    const q = new URLSearchParams(location.search);
    for (const k of ['cell', 'e2', 'n2']) q.delete(k);
    if (chosen !== NATIVE) { const [x, y] = middle(); q.set('cell', chosen); q.set('e2', Math.round(x + site.origin[0])); q.set('n2', Math.round(y + site.origin[1])); }
    location.search = q;
  };
  tellGrid();
}

// ---- time and changes ----------------------------------------------------

function show(t) {
  year = Math.max(0, Math.min(LAST_YEAR, Math.round(t / STEP_YEARS) * STEP_YEARS));
  river.advanceTo(year);
  if (wanted === 'year') yearMap();
  dirty = true;
}
let way = 1;                                // 1: forwards, -1: backwards (past only)
function play(on, to = 1) {
  if (on && to > 0 && year >= LAST_YEAR) show(0);
  if (on && to < 0 && year <= 0) show(LAST_YEAR);
  playing = on; carry = 0; way = to;
  $('play').textContent = on && to > 0 ? 'Pause' : past ? 'Play forward' : 'Play';
  $('play-back').textContent = on && to < 0 ? 'Pause' : 'Play back';
}
$('play').onclick = () => { play(!playing || way < 0, 1); news(); };
$('play-back').onclick = () => { play(!playing || way > 0, -1); news(); };

// A past is worked out from its beginning, so wait until the slider rests.
let againWait = 0;
function again(action, then) {
  clearTimeout(againWait);
  if (action) action();
  play(false); stopRuns(); say('Working out a possible past', 'loading');
  againWait = setTimeout(() => {
    if (!past) return;
    change(() => { visits.first.fill(0); river.reset(); river.advanceTo(year); });
    recount(); if (then) then(); if (!many) news();
  }, 250);
}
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
  if (past) { again(() => { river.p[name] = value; dirty = true; }); return; }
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
  const seed = 1 + Math.floor(Math.random() * 1e6);
  if (past) { again(() => { river.seed = seed; }, () => { show(0); if (!calm) play(true); }); return; }
  change(() => { river.seed = seed; startOver(false); });
  if (wanted === 'hold') ground('hold');
  show(0); if (calm) show(300); else play(true);
  news();
};
$('restart').onclick = () => { play(false); if (past) { show(LAST_YEAR); news(); return; } change(() => startOver(true)); show(0); news(); };

for (const [id, toModel] of [['width', v => v], ['erosion', v => v], ['downhill', v => v], ['arms', v => v], ['bedload', v => v], ['wind', v => v], ['rise', v => v], ['sediment', v => v * 1000]]) {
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
  if (past) {
    const y = calendar(), turn = river.turn;
    if (year >= LAST_YEAR) say(river.p.past.note + ' Drag the timeline or press Play back.');
    else if (year > turn) say(`${y}. The river lies where it lies today` + (y >= 1844 && $('year-map') ? ', the map shows that year.' : '.'));
    else if (year > turn - 10) say(river.p.past.note);
    else say(`${y}. One possible course. ` + (y >= 1844 ? 'Compare it with the map of that year.' : 'The maps used here begin in 1844.'));
    return;
  }
  const s = river.states[year / STEP_YEARS], held = river.heldAt(year), k = river.states.findIndex(x => x.join && x.route === 'lake');
  if (k > 0 && year >= k * STEP_YEARS && s.join) say(`In year ${k * STEP_YEARS} the ${NAME} ${site.joinText}. It no longer flows through the ${lake.name}.`);
  else if (held) say(playing || year ? 'The banks are held, so the river stays where it is.' + (lake ? ' Only the delta grows.' : '') : 'Terrain loaded. Release the banks to let the river move.');
  else say('The banks are released. Drag the timeline to look at any year.');
}

// ---- likelihood: many courses at once ------------------------------------

let runs = [], job = 0, workers = [], waiting = 0, chanceOf = '';
const FC = river.field.data.cell, grid = { w: (FRAME.x1 - FRAME.x0) / FC, h: (FRAME.y1 - FRAME.y0) / FC };

function stopRuns() { clearTimeout(waiting); workers.forEach(w => w.terminate()); workers = []; }
function recount() { if (many) { stopRuns(); say('Calculating courses', 'loading'); waiting = setTimeout(startRuns, 500); } else runs = []; }
function startRuns() {
  stopRuns(); runs = []; chanceOf = ''; job++;
  let small = coarser(terrain.data);
  while (small.cell < 4) small = coarser(small);
  const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)), p = river.p, now = job;
  const params = { width: p.width, erosion: p.erosion, downhill: p.downhill, sediment: p.sediment, rise: p.rise, natural: p.natural, arms: p.arms, bedload: p.bedload, route: lake && !past ? $('route').querySelector('input:checked').value : 'lake' };
  if (past) { params.past = p.past; params.wind = p.wind; params.arms = 0; }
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
    w.postMessage({ job, past, site: { ...river.site, z: null, outside: null }, field: river.field.data, ground: small, params, seeds: Array.from({ length: COURSES }, (_, k) => k + 1).filter(k => k % n === i) });
    workers.push(w);
  }
  progress(); dirty = true;
}
function progress() {
  if (runs.length < COURSES) say(`Calculating courses: ${runs.length} of ${COURSES}`, 'loading');
  else if (past) say(`Share of ${COURSES} possible pasts that lay here between ${FIRST} and ${Math.min(calendar(), FIRST + river.turn)}. Point at the map for the number.`);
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
  if (many) { if (past) { if (year < 100 || year >= river.turn) show(river.turn - STEP_YEARS); } else if (year < 100) show(500); if (runs.length < COURSES) startRuns(); else progress(); } else { stopRuns(); if (runs.length < COURSES) runs = []; news(); }
  dirty = true;
}
$('view').onchange = e => setView(e.target.value);

// ---- ground layer --------------------------------------------------------

const pictures = {};
let wanted = '';
const GROUND = {
  '': 'Tint on the plain: height above or below the river nearby. Light is low. Old channels appear as threads.',
  year: 'swisstopo map of the year on the timeline, from 1844 on.',
  hold: 'Light ground gives way, dark ground holds: rock near the surface, steep slopes, high banks and your borders. The faint patches are random differences between banks.',
  'ch.swisstopo.geologie-geocover': 'GeoCover. On maps with 2 m terrain the model reads it: rock holds, moraine and scree give way slowly.',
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
  if (layer === 'year') { mapShown = 0; yearMap(); return; }
  if (layer === 'hold') { if (terrain) drawing.setUnder(terrain.resistance(river.seed, river.depth ? river.depth[1] : 1), 3); return; }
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

// The map of the year on the timeline. While playing, every ten years.
let mapAsked = 0, mapShown = 0, mapWait = 0;
const yearMaps = new Map();
function yearMap() {
  const y = Math.min(2021, calendar()), n = ++mapAsked;
  clearTimeout(mapWait);
  if (y < 1844) { drawing.setUnder(null, 0); mapShown = n; $('ground-text').textContent = 'No map: the maps used here begin in 1844.'; return; }
  if (playing && year % 10) return;
  mapWait = setTimeout(async () => {
    try {
      if (!yearMaps.has(y)) {
        const r = await fetch(wmsUrl('ch.swisstopo.zeitreihen', Math.round(Math.min(2400, drawing.maxTex) * Math.min(1, (FRAME.x1 - FRAME.x0) / (FRAME.y1 - FRAME.y0))), y));
        if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image')) throw new Error('WMS ' + r.status);
        yearMaps.set(y, await createImageBitmap(await r.blob()));
        if (yearMaps.size > 14) { const k = yearMaps.keys().next().value; yearMaps.get(k).close(); yearMaps.delete(k); }
      }
      if (wanted !== 'year' || n < mapShown || calendar() < 1844 || !yearMaps.has(y)) return;
      mapShown = n; drawing.setUnder(yearMaps.get(y), 1); dirty = true;
      $('ground-text').textContent = `Map as of ${y}, swisstopo. Not every place was mapped from the start.`;
    } catch (e) { console.error(e); if (wanted === 'year') $('ground-text').textContent = `The map of ${y} did not arrive. Move the timeline to retry.`; }
  }, playing ? 0 : 200);
}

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
  const x = 16, y = size.h - 20 - ($('section').hidden ? 0 : 230), w = m / view.mpp, label = m >= 1000 ? m / 1000 + ' km' : m + ' m';
  g.textAlign = 'left';
  halo(g, label, x + w + 8, y, '#ededed');
  g.lineWidth = 1; g.strokeStyle = '#ededed';
  g.beginPath(); g.moveTo(x + .5, y - 4); g.lineTo(x + .5, y + .5); g.lineTo(x + w + .5, y + .5); g.lineTo(x + w + .5, y - 4); g.stroke();
}

function readout() {
  if (!pointer || !terrain || fingers.size || shore) return;
  const [x, y] = toWorld(...pointer), t = terrain.at(x, y, heights);
  if (!t || tool) return;
  const lines = [];
  if (many && counts && !t.lake) {
    const n = counts[Math.floor((FRAME.y1 - y) / FC) * grid.w + Math.floor((x - FRAME.x0) / FC)];
    lines.push(past ? `${n} of ${runs.length} possible pasts, ${FIRST} to ${calendar()}` : `${n} of ${runs.length} courses by year ${year}`);
  } else if (!many && !t.lake) {
    const f = visits.first[Math.floor((FRAME.y1 - y) / visits.cell) * visits.w + Math.floor((x - FRAME.x0) / visits.cell)];
    if (f > (past ? 0 : 1) && f <= year / STEP_YEARS + 1) lines.push(past ? f === 1 ? `River here in ${FIRST} or before` : `River first here around ${FIRST + (f - 1) * STEP_YEARS}` : `River first here in year ${(f - 1) * STEP_YEARS}`);
  }
  if (!t.lake) {
    lines.push(`${t.z.toFixed(1)} m a.s.l.` + (Math.abs(t.above) < 60 ? `, ${Math.abs(t.above).toFixed(1)} m ${t.above < 0 ? 'below' : 'above'} the river` : ''));
    const now = heights[river.ground.cell(x, y)] - river.ground.start[river.ground.cell(x, y)];
    if (Math.abs(now) > .1) lines.push(now < 0 ? `${(-now).toFixed(1)} m eroded` : `${now.toFixed(1)} m laid down`);
    lines.push(t.z - t.rock < .3 ? 'Rock at the surface' : `Rock about ${(t.z - t.rock).toFixed(0)} m down (estimate)`);
    if (t.flood < 125) lines.push(`Under water when the lake is ${(t.flood * FLOOD_STEP).toFixed(1)} m higher`);
  }
  pen.textAlign = pointer[0] > size.w - 330 ? 'right' : 'left';
  lines.forEach((s, i) => halo(pen, s, pointer[0] + (pen.textAlign === 'left' ? 16 : -16), pointer[1] + 18 + i * 16, '#e0e0e0'));
}

// ---- one picture ---------------------------------------------------------

function scene() {
  const index = year / STEP_YEARS, s = river.states[index], held = river.heldAt(year);
  syncGround(index);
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
  return { river, index, context, canal, dpr: size.dpr, banks: held ? banks : null, likely: many, past };
}

const rows = list => list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
const swatch = (list, title) => `<b>${title}</b>` + list.map(([c, t, line]) => `<div><i style="background:${c}"${line ? ' class="line"' : ''}></i>${t}</div>`).join('');
const setHtml = (el, html) => { if (el.html !== html) { el.html = html; el.innerHTML = html; } };

const volume = v => !v ? '0 m³' : v >= 1e6 ? (v / 1e6).toFixed(1) + ' million m³' : Math.round(v / 1000).toLocaleString('en').replace(/,/g, ' ') + ' 000 m³';

function report() {
  const index = year / STEP_YEARS, s = river.states[index], held = !many && river.heldAt(year);
  for (let i = 0; i <= index; i++) { const q = river.states[i]; if (q.fresh === undefined) q.fresh = past && q.held ? 0 : visits.mark(q, i + 1); }
  let area = 0;
  for (let i = 1; i <= index; i++) area += river.states[i].fresh;
  if (past && !many) {
    const d = describe(s, river);
    setHtml($('stats'), rows([['River length', d.length.toFixed(1) + ' km'], ['Loops cut off since ' + FIRST, d.cuts], ['Ground crossed since ' + FIRST, area.toFixed(area < 1 ? 2 : 1) + ' km²']]));
  } else if (many && runs.length > 4) {
    const col = k => runs.map(r => r.stats[index * 7 + k]).sort((a, b) => a - b), q = (v, f) => v[Math.min(v.length - 1, Math.floor(f * v.length))];
    const range = (k, d, u) => { const v = col(k); return `${q(v, .5).toFixed(d)}${u} <small>${q(v, .1).toFixed(d)}–${q(v, .9).toFixed(d)}</small>`; };
    const bypass = col(5).filter(v => v).length;
    setHtml($('stats'), rows([['River length', range(0, 0, ' km')], ['Loops cut off' + (past ? ' since ' + FIRST : ''), range(1, 0, '')], [past ? 'Ground crossed since ' + FIRST : 'Ground reworked', range(2, site.defaults.width < 40 ? 2 : 1, ' km²')], ...(lake && !past ? [['New land in the lake', range(3, 2, ' km²')], [`${NAME} bypasses the lake`, `${bypass} of ${runs.length}`]] : [])]));
  } else if (!many) {
    const d = describe(s, river);
    setHtml($('stats'), rows([['River length', d.length.toFixed(1) + ' km'], ['Loops cut off', d.cuts], ['Ground reworked', area.toFixed(area < 1 ? 2 : 1) + ' km²'], ['Eroded', volume(s.cut)], ['Laid down', volume(s.fill)], ...(lake ? [['New land in the lake', d.land.toFixed(2) + ' km²'], [`${NAME} flows`, d.join ? 'past the lake' : 'into the lake']] : [['Side arms', d.arms]])]));
  }
  $('banks').setAttribute('aria-checked', held);
  $('banks-text').textContent = held ? 'Banks held' : 'Banks released';
  $('sub-view').textContent = many ? `Median of ${runs.length} courses, small: 10th to 90th percentile` : 'One possible course of many';
  $('o-wind').textContent = (+$('wind').value).toFixed(1) + ' × the valley';
  $('other').textContent = past ? 'Another past' : 'Another course';
  setHtml($('view-text'), past ? (many
    ? 'Sixty possible pasts, each with other banks. Bright ground lay in the way of many of them. This is likelihood within the model: old channels in the terrain and drillings would have to confirm it. <a href="method.html#past" style="color:var(--link)">How the past is calculated</a>'
    : 'From the correction on the course is known. Before it, this is one of many that could have led to the old bed. Press Another past to see others.')
    : many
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
  $('o-bedload').textContent = $('bedload').value === '0' ? 'none' : (+$('bedload').value).toLocaleString('en') + ' m³ a year';
  $('o-corridor').textContent = $('corridor').value === '0' ? 'off' : $('corridor').value + ' m';
  $('o-downhill').textContent = (+$('downhill').value).toFixed(1);
  $('year').value = year;
  $('year').setAttribute('aria-valuetext', past ? String(calendar()) : `Year ${year}`);
  $('o-year').textContent = past ? calendar() : 'Year ' + year;
  setHtml($('legend'), many
    ? swatch([['#f2deae', 'over 80 %'], ['#baa878', '60 to 80 %'], ['#7d8c7d', '40 to 60 %'], ['#476978', '20 to 40 %'], ['#293d4f', '5 to 20 %'], ['#999', site.before ? 'river before 2025' : 'river today', 1]], past ? 'Possible pasts here' : 'Courses passing here')
    : past ? swatch([['#dbedf7', 'river in ' + calendar(), 1], ['#6694b3', 'cut-off channel'], ['#999', 'river today', 1], ['#dec9a1', 'left just then'], ['#9e825c', 'left 90 years before'], ['#5c5c4f', 'left 300 years before']], 'River and ground')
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
    const k = past ? -1 : river.states.findIndex(x => x.join && x.route === 'lake');
    if (past) html += `<em style="left:${(1844 - FIRST) / 10}%">1844</em>`;
    if (k > 0) html += `<u style="left:${k * STEP_YEARS / 10}%"></u>`;
  }
  setHtml($('ticks'), html);
}

function paint() {
  drawing.render({ x: view.x, y: view.y, mpp: view.mpp / size.dpr }, scene());
  letter(pen, size.dpr); overlay(pen); grips(); readout();
  report(); showSection();
}

let before = 0;
function frame(now) {
  const dt = Math.min(.1, (now - before) / 1000); before = now;
  if (playing) {
    carry += dt * (past && calendar() + way > 1844 ? 16 : YEARS_PER_SECOND);
    if (carry >= STEP_YEARS) {
      const was = river.states[year / STEP_YEARS].join;
      show(year + way * Math.floor(carry / STEP_YEARS) * STEP_YEARS); carry %= STEP_YEARS;
      if (past) { if (!many) news(); } else if (!many && river.states[year / STEP_YEARS].join !== was) news();
      if (way > 0 ? year >= LAST_YEAR : year <= 0) { play(false); news(); }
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
  letter(t.getContext('2d'), k); overlay(t.getContext('2d'));
  g.drawImage(t, 0, 0);
  g.setTransform(k, 0, 0, k, 0, 0);
  g.textAlign = 'right'; g.lineJoin = 'round';
  g.font = '500 12px "Geist Mono", monospace';
  halo(g, `${NAME} Released, ${many ? `share of ${runs.length} courses by` : 'model'} ${yearName()}. Data © swisstopo`, size.w - 16, size.h - 16, '#ededed');
  c.toBlob(b => save(b, `${site.id}-released-${many ? 'likelihood-' : ''}${past ? 'in-' + calendar() : 'year-' + year}.png`));
};

const controls = [...document.querySelectorAll('.side input, .side button, .time input, .time button')];
controls.forEach(c => { c.disabled = true; });
if (document.fonts) document.fonts.ready.then(() => { dirty = true; });
$('ground-text').textContent = GROUND[''];
resize();
requestAnimationFrame(frame);

loadTerrain(t => say(t, 'loading')).then(t => {
  raw = { z: t.z, before: t.before, cover: t.cover, geology: t.geology, got: t.got };
  use(t);
  controls.forEach(c => { c.disabled = false; });
  listDrawn(); news();
  $('rock-note').textContent = t.cover ? `swissBEDROCK covers ${Math.round(t.cover.share * 100)} % of this map.` + (t.cover.share < .9 ? ` In the gaps ${t.geology ? 'mapped rock (GeoCover) and ' : ''}the slope decide${t.geology ? '' : 's'}.` : '') : t.geology ? 'Rock from GeoCover and the slope.' : 'Rock is estimated from the slope.';
  $('time').onchange = e => setTime(e.target.value === 'past');
  if (query.get('time') === 'past') setTime(true);
  if (lost) say(lost); else if (t.got.missing.length) say(`Terrain loaded, but ${t.got.missing.join(' and ')} could not be read. ${t.got.missing.some(m => /BEDROCK|GeoCover/.test(m)) ? 'Rock is estimated from what is left, mainly the slopes.' : 'The coarser terrain fills in.'}`);
}).catch(e => {
  console.error(e);
  say('The terrain could not be loaded from swisstopo. Reload the page to try again.', 'error');
});
