// own.js: reads terrain files and finds the way of a river across them.
// Nothing leaves the browser.
//
// GeoTIFF, ESRI ASCII grid (.asc), points (.xyz, .csv, .txt), meshes (.obj, .stl).

const GEOTIFF = 'https://cdn.jsdelivr.net/npm/geotiff@3.0.5/+esm';

// Returns { kind: 'grid' | 'points' | 'mesh', box: [x0, y0, x1, y1], swiss, ... }
export async function readTerrain(file) {
  const ext = file.name.toLowerCase().split('.').pop();
  let t;
  if (ext === 'tif' || ext === 'tiff') t = await tif(await file.arrayBuffer());
  else if (ext === 'asc' || ext === 'grd') t = asc(await file.text());
  else if (ext === 'obj') t = obj(await file.text());
  else if (ext === 'stl') t = stl(await file.arrayBuffer());
  else if (['xyz', 'csv', 'txt', 'pts'].includes(ext)) t = points(await file.text());
  else throw new Error('Use a GeoTIFF, .asc, .xyz, .csv, .obj or .stl file.');
  const [x0, y0, x1, y1] = t.box;
  if (!(x1 > x0 && y1 > y0)) throw new Error('No terrain found in this file.');
  if (x0 > 2.4e6 && x1 < 2.9e6 && y0 > 1.05e6 && y1 < 1.35e6) t.swiss = true;
  else if (x0 > 4e5 && x1 < 9e5 && y0 > 5e4 && y1 < 3.5e5) { shift(t, 2e6, 1e6); t.swiss = true; }      // LV03
  t.name = file.name;
  return t;
}
export function shift(t, dx, dy) {
  t.box = [t.box[0] + dx, t.box[1] + dy, t.box[2] + dx, t.box[3] + dy];
  if (t.kind === 'grid') { t.x0 += dx; t.y1 += dy; } else for (let i = 0; i < t.p.length; i += 3) { t.p[i] += dx; t.p[i + 1] += dy; }
}
const bounds = p => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.length; i += 3) { b[0] = Math.min(b[0], p[i]); b[1] = Math.min(b[1], p[i + 1]); b[2] = Math.max(b[2], p[i]); b[3] = Math.max(b[3], p[i + 1]); } return b; };

async function tif(buffer) {
  const { fromArrayBuffer } = await import(GEOTIFF);
  const image = await (await fromArrayBuffer(buffer)).getImage(), [x0, y0, x1, y1] = image.getBoundingBox(), w = image.getWidth(), h = image.getHeight(), none = image.getGDALNoData();
  const [d] = await image.readRasters({ samples: [0] }), z = Float32Array.from(d, v => v === none || v < -1000 || v > 9000 ? NaN : v);
  return { kind: 'grid', x0, y1, cx: (x1 - x0) / w, cy: (y1 - y0) / h, w, h, z, box: [x0, y0, x1, y1] };
}
function asc(text) {
  const head = {}, re = /^\s*([a-z_]+)\s+(-?[\d.eE+-]+)\s*$/i, lines = text.split(/\r?\n/);
  let k = 0;
  for (; k < lines.length; k++) { const m = re.exec(lines[k]); if (!m) break; head[m[1].toLowerCase()] = +m[2]; }
  const w = head.ncols, h = head.nrows, c = head.cellsize, z = new Float32Array(w * h).fill(NaN), none = head.nodata_value;
  if (!(w > 0 && h > 0 && c > 0)) throw new Error('This grid has no complete header.');
  let i = 0;
  for (; k < lines.length; k++) for (const s of lines[k].trim().split(/\s+/)) if (s && i < z.length) { const v = +s; z[i++] = v === none ? NaN : v; }
  const x0 = head.xllcorner !== undefined ? head.xllcorner : head.xllcenter - c / 2, y0 = head.yllcorner !== undefined ? head.yllcorner : head.yllcenter - c / 2;
  return { kind: 'grid', x0, y1: y0 + h * c, cx: c, cy: c, w, h, z, box: [x0, y0, x0 + w * c, y0 + h * c] };
}
function points(text) {
  const p = [];
  for (const l of text.split(/\r?\n/)) { const v = l.trim().split(/[\s,;]+/); if (v.length > 2) { const x = +v[0], y = +v[1], z = +v[2]; if (x === x && y === y && z === z && v[0] !== '') p.push(x, y, z); } }
  if (p.length < 30) throw new Error('No points found. Each line needs x, y and z.');
  return { kind: 'points', p: Float64Array.from(p), box: bounds(p) };
}
// Rhino writes the height into y by default. The flatter axis is taken as height.
function upright(p) {
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (let i = 0; i < p.length; i += 3) { a = Math.min(a, p[i + 1]); b = Math.max(b, p[i + 1]); c = Math.min(c, p[i + 2]); d = Math.max(d, p[i + 2]); }
  if (b - a < d - c) for (let i = 0; i < p.length; i += 3) { const y = p[i + 1]; p[i + 1] = -p[i + 2]; p[i + 2] = y; }
  return p;
}
function obj(text) {
  const p = [], t = [];
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('v ')) { const v = l.trim().split(/\s+/); p.push(+v[1], +v[2], +v[3]); }
    else if (l.startsWith('f ')) { const f = l.trim().split(/\s+/).slice(1).map(s => { const i = parseInt(s, 10); return i < 0 ? p.length / 3 + i : i - 1; }); for (let k = 2; k < f.length; k++) t.push(f[0], f[k - 1], f[k]); }
  }
  if (!t.length) throw new Error('This OBJ file holds no mesh.');
  const q = upright(Float64Array.from(p));
  return { kind: 'mesh', p: q, t: Uint32Array.from(t), box: bounds(q) };
}
function stl(buffer) {
  const v = new DataView(buffer), n = buffer.byteLength > 84 ? v.getUint32(80, true) : 0, p = [];
  if (n && 84 + n * 50 === buffer.byteLength) for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) p.push(v.getFloat32(84 + i * 50 + 12 + k * 4, true));
  else for (const m of new TextDecoder().decode(buffer).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) p.push(+m[1], +m[2], +m[3]);
  if (!p.length) throw new Error('This STL file holds no mesh.');
  const q = upright(Float64Array.from(p));
  return { kind: 'mesh', p: q, t: Uint32Array.from({ length: q.length / 3 }, (_, i) => i), box: bounds(q) };
}

// Heights on a grid: west edge x0, north edge y1, cell c. NaN where the file has none.
export function onGrid(t, x0, y1, c, w, h) {
  const out = new Float32Array(w * h).fill(NaN);
  if (t.kind === 'mesh') {
    const { p, t: tri } = t;
    for (let k = 0; k < tri.length; k += 3) {
      const [a, b, d] = [tri[k] * 3, tri[k + 1] * 3, tri[k + 2] * 3], ax = (p[a] - x0) / c, ay = (y1 - p[a + 1]) / c, bx = (p[b] - x0) / c, by = (y1 - p[b + 1]) / c, dx = (p[d] - x0) / c, dy = (y1 - p[d + 1]) / c;
      const det = (by - dy) * (ax - dx) + (dx - bx) * (ay - dy);
      if (!det) continue;
      for (let j = Math.max(0, Math.ceil(Math.min(ay, by, dy) - .5)); j <= Math.min(h - 1, Math.floor(Math.max(ay, by, dy) - .5)); j++) for (let i = Math.max(0, Math.ceil(Math.min(ax, bx, dx) - .5)); i <= Math.min(w - 1, Math.floor(Math.max(ax, bx, dx) - .5)); i++) {
        const u = ((by - dy) * (i + .5 - dx) + (dx - bx) * (j + .5 - dy)) / det, v = ((dy - ay) * (i + .5 - dx) + (ax - dx) * (j + .5 - dy)) / det;
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
        const z = u * p[a + 2] + v * p[b + 2] + (1 - u - v) * p[d + 2], q = j * w + i;
        if (!(out[q] >= z)) out[q] = z;
      }
    }
    return out;
  }
  let g = t;
  if (t.kind === 'points') {                       // points: average on a grid no finer than they are
    const [a, b, d, e] = t.box, s = Math.max(c, Math.sqrt((d - a) * (e - b) / (t.p.length / 3)) * 1.05), gw = Math.ceil((d - a) / s) + 1, gh = Math.ceil((e - b) / s) + 1, sum = new Float64Array(gw * gh), n = new Uint32Array(gw * gh);
    const gx = a - s / 2, gy = e + s / 2;
    for (let i = 0; i < t.p.length; i += 3) { const q = Math.min(gh - 1, Math.floor((gy - t.p[i + 1]) / s)) * gw + Math.min(gw - 1, Math.floor((t.p[i] - gx) / s)); sum[q] += t.p[i + 2]; n[q]++; }
    let z = Float32Array.from(sum, (v, i) => n[i] ? v / n[i] : NaN);
    for (let r = 0; r < 6; r++) {                  // close small gaps
      const o = z.slice();
      for (let j = 1; j < gh - 1; j++) for (let i = 1; i < gw - 1; i++) { const q = j * gw + i; if (z[q] === z[q]) continue; let m = 0, k = 0; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const f = z[q + v * gw + u]; if (f === f) { m += f; k++; } } if (k > 3) o[q] = m / k; }
      z = o;
    }
    g = { x0: gx, y1: gy, cx: s, cy: s, w: gw, h: gh, z };
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (x0 + (i + .5) * c - g.x0) / g.cx, y = (g.y1 - y1 + (j + .5) * c) / g.cy;
    if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue;
    const u = Math.max(0, Math.min(g.w - 1.001, x - .5)), v = Math.max(0, Math.min(g.h - 1.001, y - .5)), a = u | 0, b = v | 0, p = u - a, q = v - b, k = b * g.w + a, k1 = a + 1 < g.w ? k + 1 : k, d = b + 1 < g.h ? g.w : 0;
    const s = (g.z[k] * (1 - p) + g.z[k1] * p) * (1 - q) + (g.z[k + d] * (1 - p) + g.z[k1 + d] * p) * q;
    out[j * w + i] = s === s ? s : g.z[(y | 0) * g.w + (x | 0)];
  }
  return out;
}

// The way water takes from a to b: short, in the hollows, and climbing only
// where nothing else is left. f: frame, c: cell.
export function findWay(z, f, c, w, h, a, b) {
  const k = Math.max(1, Math.round(4 / c)), C = c * k, W = Math.floor(w / k), H = Math.floor(h / k), g = new Float32Array(W * H).fill(Infinity);
  for (let j = 0; j < H * k; j++) for (let i = 0; i < W * k; i++) { const q = (j / k | 0) * W + (i / k | 0), v = z[j * w + i]; if (v < g[q]) g[q] = v; }
  // lowest ground within some distance
  const r = Math.max(2, Math.round(40 / C)), low = new Float32Array(W * H), tmp = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let m = Infinity; for (let u = Math.max(0, i - r); u <= Math.min(W - 1, i + r); u++) m = Math.min(m, g[j * W + u]); tmp[j * W + i] = m; }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let m = Infinity; for (let v = Math.max(0, j - r); v <= Math.min(H - 1, j + r); v++) m = Math.min(m, tmp[v * W + i]); low[j * W + i] = m; }
  const at = p => Math.max(0, Math.min(H - 1, Math.floor((f.y1 - p[1]) / C))) * W + Math.max(0, Math.min(W - 1, Math.floor((p[0] - f.x0) / C)));
  const s = at(a), e = at(b), cost = new Float64Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), heap = [[0, s]];
  cost[s] = 0;
  const push = x => { let i = heap.push(x) - 1; while (i) { const p = i - 1 >> 1; if (heap[p][0] <= x[0]) break; heap[i] = heap[p]; i = p; } heap[i] = x; };
  const pop = () => { const t = heap[0], x = heap.pop(); if (heap.length) { let i = 0; for (;;) { let q = 2 * i + 1; if (q >= heap.length) break; if (q + 1 < heap.length && heap[q + 1][0] < heap[q][0]) q++; if (heap[q][0] >= x[0]) break; heap[i] = heap[q]; i = q; } heap[i] = x; } return t; };
  while (heap.length) {
    const [d, q] = pop();
    if (q === e) break;
    if (d > cost[q]) continue;
    const i = q % W, j = q / W | 0;
    for (const [u, v] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const x = i + u, y = j + v, n = y * W + x;
      if (x < 0 || y < 0 || x >= W || y >= H || !(g[n] < Infinity)) continue;
      const t = d + C * (u && v ? 1.414 : 1) * (.05 + .03 * (g[n] - low[n])) + Math.max(0, g[n] - g[q]) * 30;
      if (t < cost[n]) { cost[n] = t; from[n] = q; push([t, n]); }
    }
  }
  if (from[e] < 0) return [a, b];
  let p = [];
  for (let q = e; q !== s; q = from[q]) p.push([f.x0 + (q % W + .5) * C, f.y1 - ((q / W | 0) + .5) * C]);
  p.push(a); p.reverse(); p.push(b);
  for (let n = 0; n < 4; n++) p = p.map((v, i) => i && i < p.length - 1 ? [.25 * p[i - 1][0] + .5 * v[0] + .25 * p[i + 1][0], .25 * p[i - 1][1] + .5 * v[1] + .25 * p[i + 1][1]] : v);
  return p.filter((v, i) => i % 2 === 0 || i === p.length - 1);
}

// The dialog for a model that stands on its own: choose a file, then click
// where the river enters and leaves. Returns a site.
export function askForModel() {
  const $ = id => document.getElementById(id), box = $('own'), cv = $('own-map'), g = cv.getContext('2d'), say = s => { $('own-say').textContent = s; };
  document.querySelector('#places [data-place="own"]').setAttribute('aria-current', 'page');
  $('title').innerHTML = 'Your<br>terrain'; $('subtitle').textContent = 'The river on your own model | beta version'; $('status').textContent = 'Choose a file'; $('dot').className = 'status-dot';
  let model = null, marks = [], picture = null;
  const paint = () => {
    g.putImageData(picture, 0, 0);
    marks.forEach(([x, y], i) => { g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 6, 0, 7); g.stroke(); g.fill(); g.font = '600 13px "Geist Mono", monospace'; g.strokeText(i ? 'out' : 'in', x + 11, y + 4); g.fillText(i ? 'out' : 'in', x + 11, y + 4); });
    $('own-go').disabled = marks.length < 2;
    say(['Click where the river enters.', 'Click where it leaves.', 'Ready. Click again to start over.'][marks.length]);
  };
  $('own-file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    say('Reading ' + file.name); marks = []; $('own-go').disabled = true;
    try {
      const t = await readTerrain(file), [x0, y0, x1, y1] = t.box, big = Math.max(x1 - x0, y1 - y0), c = Math.max(.5, Math.ceil(big / 2000 * 2) / 2), w = Math.floor((x1 - x0) / c / 8) * 8, h = Math.floor((y1 - y0) / c / 8) * 8;
      if (w < 64 || h < 64) throw new Error(`The model is only ${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} m. Is it in metres?`);
      const z = onGrid(t, x0, y1, c, w, h);
      model = { t, x0, y1, c, w, h, z };
      const k = Math.min(620 / w, 380 / h); cv.width = Math.round(w * k); cv.height = Math.round(h * k); cv.hidden = false;
      picture = g.createImageData(cv.width, cv.height);
      const at = (i, j) => z[Math.max(0, Math.min(h - 1, j)) * w + Math.max(0, Math.min(w - 1, i))], n = Math.max(1, Math.round(1 / k));
      for (let j = 0, q = 0; j < cv.height; j++) for (let i = 0; i < cv.width; i++, q += 4) { const a = Math.floor(i / k), b = Math.floor(j / k), sx = (at(a + n, b) - at(a - n, b)) / (2 * n * c) * 2, sy = (at(a, b - n) - at(a, b + n)) / (2 * n * c) * 2, l = Math.max(0, (.5 * sx - .5 * sy + .707) / Math.sqrt(1 + sx * sx + sy * sy)), v = l === l ? 30 + 190 * l : 0; picture.data.set([v, v, v, 255], q); }
      paint();
    } catch (err) { console.error(err); say(err.message); cv.hidden = true; }
  };
  cv.onclick = e => { const r = cv.getBoundingClientRect(), p = [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; if (marks.length > 1) marks = []; marks.push(p); paint(); };
  box.showModal();
  return new Promise(done => {
    $('own-go').onclick = () => {
      const { t, x0, y1, c, w, h, z } = model, origin = t.swiss ? [Math.floor(x0 / 1e5) * 1e5, Math.floor((y1 - h * c) / 1e5) * 1e5] : [0, 0], frame = { x0: x0 - origin[0], x1: x0 - origin[0] + w * c, y1: y1 - origin[1], y0: y1 - origin[1] - h * c };
      let sum = 0, n = 0;
      const outside = new Uint8Array(w * h);
      for (const v of z) if (v === v) { sum += v; n++; }
      for (let i = 0; i < z.length; i++) if (z[i] !== z[i]) { z[i] = sum / n; outside[i] = 1; }
      const spot = p => [frame.x0 + p[0] / cv.width * w * c, frame.y1 - p[1] / cv.height * h * c], open = z.map((v, i) => outside[i] ? Infinity : v);
      const line = findWay(open, frame, c, w, h, spot(marks[0]), spot(marks[1])), q = Math.max(.05, +$('own-q').value || 5), width = Math.max(3 * c, Math.min(200, Math.round(8 * Math.sqrt(q)))), name = t.name.replace(/\.[^.]+$/, '').slice(0, 22);
      box.close();
      done({
        id: 'own', river: name, title: 'Your<br>terrain', subtitle: `The river on ${name}`, origin, frame, cell: c, z, outside, local: !t.swiss,
        upper: null, old: null, lake: null, rings: [], lower: { line, q, slope: .005 }, base: [line], water: [], places: [], minor: [], major: [],
        defaults: { width, erosion: Math.max(.2, Math.min(2, Math.round(width / 30 * 10) / 10)), downhill: .5, arms: 0, bedload: Math.round(500 * q) },
        ranges: { width: [Math.ceil(2 * c), Math.max(20, Math.round(width * 3)), 1], erosion: [.1, 4, .1], bedload: [0, Math.max(5000, Math.round(3000 * q)), 100] },
        views: [['Whole', [frame.x0, frame.x1, frame.y0, frame.y1]]],
        note: `The way of the river was found on your terrain, ${c} m to a cell. ${t.swiss ? 'Loose cover comes from swissBEDROCK.' : 'Without Swiss coordinates only the slope tells where rock is near.'}`,
      });
    };
  });
}
