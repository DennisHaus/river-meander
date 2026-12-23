// terrain.js: loads the ground from swisstopo and prepares it.
//
// Large places: swissALTIRegio, 10 m grid, one cloud optimised GeoTIFF of which
// only the tiles under the place are fetched. Small places: swissALTI3D, 2 m or
// 0.5 m grid, one file per square kilometre. Straight from data.geo.admin.ch.

import { makeField, patchSize, FREE, FIRM, noise } from './field.js';
import { fetchCover, fetchGeology, groundData } from './rock.js';
import { onGrid } from './own.js';
import { resample } from './sim.js';

const GEOTIFF = 'https://cdn.jsdelivr.net/npm/geotiff@3.0.5/+esm';
const SOURCE = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';

export const FLOOD_STEP = 0.05;            // metres per grey value

// The place on show. Width and height of its frame must be multiples of
// four cells.
let site, FRAME, W, H, C, E0, N0;
export function choose(s) {
  site = s; FRAME = s.frame; [E0, N0] = s.origin;
  C = s.cell || 10;                        // metres per cell
  W = Math.round((FRAME.x1 - FRAME.x0) / C); H = Math.round((FRAME.y1 - FRAME.y0) / C);
}

export const wmsUrl = (layer, w, year) =>
  'https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:2056&FORMAT=image/jpeg'
  + `&LAYERS=${layer}&BBOX=${E0 + FRAME.x0},${N0 + FRAME.y0},${E0 + FRAME.x1},${N0 + FRAME.y1}`
  + `&WIDTH=${w}&HEIGHT=${Math.round(w * H / W)}` + (year ? `&TIME=${year}1231` : '');

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

async function fetchHeights() {
  const { fromUrl } = await import(GEOTIFF);
  const image = await (await fromUrl(SOURCE)).getImage();
  const box = image.getBoundingBox(), [rx, ry] = image.getResolution();
  const edge = C === 10 ? 0 : 2, w = Math.ceil(W * C / 10) + 2 * edge, h = Math.ceil(H * C / 10) + 2 * edge;
  const left = Math.floor((E0 + FRAME.x0 - box[0]) / rx) - edge, top = Math.floor((box[3] - N0 - FRAME.y1) / -ry) - edge;
  const r = await image.readRasters({ window: [left, top, left + w, top + h], samples: [0] });
  if (r.width !== w || r.height !== h) throw new Error('unexpected raster size');
  const src = Float32Array.from(r[0]);     // row 0 is the north edge
  if (C === 10) return src;
  // A finer grid, filled in smoothly between the 10 m heights.
  const x0 = box[0] + left * 10 - E0, y1 = box[3] - top * 10 - N0, out = new Float32Array(W * H);
  const cubic = (a, b, c, d, t) => b + .5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const u = (FRAME.x0 + (i + .5) * C - x0) / 10 - .5, v = (y1 - FRAME.y1 + (j + .5) * C) / 10 - .5;
    const p = clamp(Math.floor(u), 1, w - 3), q = clamp(Math.floor(v), 1, h - 3), a = u - p, b = v - q, k = q * w + p;
    const row = n => cubic(src[k + n - 1], src[k + n], src[k + n + 1], src[k + n + 2], a);
    out[j * W + i] = cubic(row(-w), row(0), row(w), row(2 * w), b);
  }
  return out;
}

// LV95 to longitude and latitude (swisstopo's approximation, good to a metre).
function degrees(e, n) {
  const y = (e - 2600000) / 1e6, x = (n - 1200000) / 1e6;
  return [(2.6779094 + 4.728982 * y + .791484 * y * x + .1306 * y * x * x - .0436 * y * y * y) * 100 / 36,
    (16.9023892 + 3.238272 * x - .270978 * y * y - .002528 * x * x - .0447 * y * y * x - .014 * x * x * x) * 100 / 36];
}

// The 2 m or 0.5 m terrain over the coarse one. Returns how many square kilometres came.
async function fetchFine(z) {
  const { fromUrl } = await import(GEOTIFF);
  const a = degrees(E0 + FRAME.x0 + 5, N0 + FRAME.y0 + 5), b = degrees(E0 + FRAME.x1 - 5, N0 + FRAME.y1 - 5), files = new Map();
  let url = `https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items?limit=100&bbox=${[...a, ...b].map(v => v.toFixed(5)).join(',')}`;
  for (let k = 0; k < 6 && url; k++) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('swissALTI3D ' + r.status);
    const j = await r.json();
    for (const f of j.features) {
      const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(f.id);
      if (!m) continue;
      const x = Object.values(f.assets).map(v => v.href).find(h => (C < 2 ? /_0\.5_2056_5728\.tif$/ : /_2_2056_5728\.tif$/).test(h)), key = m[2] + '-' + m[3], old = files.get(key);
      if (x && (!old || old.year < +m[1])) files.set(key, { year: +m[1], url: x, e: m[2] * 1000, n: m[3] * 1000 + 1000 });
    }
    url = (j.links.find(l => l.rel === 'next') || {}).href;
  }
  const todo = [...files.values()].filter(t => t.e < E0 + FRAME.x1 && t.e + 1000 > E0 + FRAME.x0 && t.n > N0 + FRAME.y0 && t.n - 1000 < N0 + FRAME.y1), years = [];
  let i = 0, good = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < todo.length) {
      const t = todo[i++];
      try {
        // Only the part of the file that is needed, in pieces of a megabyte.
        const image = await (await fromUrl(t.url, { blockSize: 1048576, cacheSize: 60 })).getImage(), R = 1000 / image.getWidth(), top = N0 + FRAME.y1;
        const p0 = Math.max(0, Math.round((E0 + FRAME.x0 - t.e) / R)), p1 = Math.min(1000 / R, Math.round((E0 + FRAME.x1 - t.e) / R)), q0 = Math.max(0, Math.round((t.n - top) / R)), q1 = Math.min(1000 / R, Math.round((t.n - N0 - FRAME.y0) / R)), w = p1 - p0;
        if (w <= 0 || q1 <= q0) continue;
        const [d] = await image.readRasters({ window: [p0, q0, p1, q1], samples: [0] });
        for (let q = q0; q < q1; q++) {
          const y = Math.round((top - t.n) / C + q);
          if (y < 0 || y >= H) continue;
          for (let p = p0; p < p1; p++) { const x = Math.round((t.e - E0 - FRAME.x0) / C + p), v = d[(q - q0) * w + p - p0]; if (x >= 0 && x < W && v > 0 && v < 5000) z[y * W + x] = v; }
        }
        good++; years.push(t.year);
      } catch (e) { console.warn(t.url, e); }
    }
  }));
  if (!good) throw new Error('swissALTI3D');
  return { good, of: todo.length, years: [Math.min(...years), Math.max(...years)] };
}

// Newer ground for a part of the frame, for example after a landslide.
export function patched(z, d) {
  const p = site.patch, g = { kind: 'grid', x0: p.x0, y1: p.y1, cx: p.cell, cy: p.cell, w: p.w, h: p.h, z: Float32Array.from(d, v => v < -30000 ? NaN : v / 10) };
  return laid(z, onGrid(g, FRAME.x0, FRAME.y1, C, W, H));
}
export const laid = (z, over) => { const o = z.slice(); for (let i = 0; i < o.length; i++) if (over[i] === over[i]) o[i] = over[i]; return o; };

// How high the ground stands above the river nearby. Without the
// fall of the valley, old channels show up.
function aboveRiver(z) {
  const at = (x, y) => z[clamp(Math.floor((FRAME.y1 - y) / C), 0, H - 1) * W + clamp(Math.floor((x - FRAME.x0) / C), 0, W - 1)];
  const S = [];
  for (const line of site.base) {
    const T = [];
    for (let k = 1; k < line.length; k++) {
      const [ax, ay] = line[k - 1], [bx, by] = line[k], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / (18 * C)));
      for (let i = 0; i < n; i++) {
        const x = ax + (bx - ax) * i / n, y = ay + (by - ay) * i / n;
        let low = Infinity;
        for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) low = Math.min(low, at(x + u * C, y + v * C));
        T.push([x, y, low]);
      }
    }
    for (let i = 1; i < T.length; i++) T[i][2] = Math.min(T[i][2], T[i - 1][2]);
    for (let k = 0; k < 6; k++) for (let i = 1; i < T.length - 1; i++) T[i][2] = (T[i - 1][2] + 2 * T[i][2] + T[i + 1][2]) / 4;
    S.push(...T);
  }
  const step = 25, cw = Math.ceil(W / step) + 2, ch = Math.ceil(H / step) + 2, base = new Float32Array(cw * ch);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const x = FRAME.x0 + i * step * C, y = FRAME.y1 - j * step * C;
    let a = 0, b = 0;
    for (const s of S) {
      const d = (s[0] - x) ** 2 + (s[1] - y) ** 2 + 100 * C * C, w = 1 / (d * d);
      a += w * s[2]; b += w;
    }
    base[j * cw + i] = a / b;
  }
  const out = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    const v = j / step, jj = v | 0, fv = v - jj;
    for (let i = 0; i < W; i++) {
      const u = i / step, ii = u | 0, fu = u - ii, c = jj * cw + ii;
      out[j * W + i] = z[j * W + i]
        - ((base[c] * (1 - fu) + base[c + 1] * fu) * (1 - fv) + (base[c + cw] * (1 - fu) + base[c + cw + 1] * fu) * fv);
    }
  }
  return out;
}

// For every cell the lake level at which the water gets there, in steps of
// 5 cm above today's surface. 0 is the lake, 255 stays dry. Water has to find
// a way: ground behind a dam floods only once the dam is overtopped.
function floodMap(z) {
  const out = new Uint8Array(W * H).fill(255), max = 160, L = site.lake;
  if (!L) return out;
  const bins = Array.from({ length: max + 1 }, () => []);
  const cellAt = (x, y) => Math.floor((FRAME.y1 - y) / C) * W + Math.floor((x - FRAME.x0) / C);
  const box = b => { const [x0, x1, y0, y1] = [(b[0] - FRAME.x0) / C, (b[1] - FRAME.x0) / C, (FRAME.y1 - b[3]) / C, (FRAME.y1 - b[2]) / C]; return (i, j) => i >= x0 && i < x1 && j >= y0 && j < y1; };
  const start = cellAt(...L.point), may = box(L.floodBox), lakeBox = box(L.lakeBox);
  const cost = c => { const k = Math.ceil((z[c] - L.surface - .12) / FLOOD_STEP); return k <= 0 ? (lakeBox(c % W, c / W | 0) ? 0 : 1) : k; };
  out[start] = 0; bins[0].push(start);
  for (let k = 0; k <= max; k++) for (let n = 0; n < bins[k].length; n++) {
    const c = bins[k][n], i = c % W;
    if (out[c] !== k) continue;
    for (const d of [c - 1, c + 1, c - W, c + W]) {
      if (d < 0 || d >= out.length || Math.abs(d % W - i) > 1 || !may(d % W, d / W | 0)) continue;
      const v = Math.max(k, cost(d));
      if (v <= max && v < out[d]) { out[d] = v; bins[v].push(d); }
    }
  }
  return out;
}

// 255 inside lakes that take no part.
function lowerLake(w, h) {
  const m = new Uint8Array(w * h), cell = (FRAME.x1 - FRAME.x0) / w;
  for (const P of site.rings || (site.lowerLake ? [site.lowerLake] : [])) for (let j = 0; j < h; j++) {
    const y = FRAME.y1 - (j + .5) * cell, xs = [];
    for (let i = 0; i < P.length; i++) {
      const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length];
      if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) / (by - ay) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(0, Math.ceil((xs[k] - FRAME.x0) / cell - .5)), b = Math.min(w - 1, Math.floor((xs[k + 1] - FRAME.x0) / cell - .5));
      for (let i = a; i <= b; i++) m[j * w + i] = 255;
    }
  }
  return m;
}

// Lakes on a finer part of the map: perfectly flat ground at lake level.
function stillWater(z, m) {
  if (!site.still) return;
  const r = Math.max(1, Math.round(4 / C));
  for (let j = r; j < H - r; j++) for (let i = r; i < W - r; i++) {
    const c = j * W + i, v = z[c];
    if (Math.abs(v - site.still) < 1.2 && [c - r, c + r, c - r * W, c + r * W].every(q => Math.abs(z[q] - v) < .02)) m[c] = 255;
  }
}

function blur(a, w, h, r) {
  const b = new Float32Array(a.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < h; j++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[j * w + clamp(i, 0, w - 1)];
      for (let i = 0; i < w; i++) { b[j * w + i] = s / (2 * r + 1); s += a[j * w + Math.min(w - 1, i + r + 1)] - a[j * w + Math.max(0, i - r)]; }
    }
    for (let i = 0; i < w; i++) {
      let s = 0;
      for (let j = -r; j <= r; j++) s += b[clamp(j, 0, h - 1) * w + i];
      for (let j = 0; j < h; j++) { a[j * w + i] = s / (2 * r + 1); s += b[Math.min(h - 1, j + r + 1) * w + i] - b[Math.max(0, j - r) * w + i]; }
    }
  }
  return a;
}

// What the river feels: the ground on a 40 m grid, smoothed so far that dams,
// roads and the canals themselves no longer count.
// Cells of the terrain to one cell of the field: at least four, and 8 m.
const fieldStep = () => Math.max(4, Math.round(2 / C) * 4);

function fieldData(rem, flood, still) {
  const k = fieldStep(), w = W / k, h = H / k, g = new Float32Array(w * h), wet = new Float32Array(w * h).fill(99), all = new Uint8Array(k * k), half = k * k / 2, lake = lowerLake(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0, n = 0;
    for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const c = (j * k + v) * W + i * k + u; s += clamp(rem[c], -6, 60); if (!flood[c] || still[c]) n++; }
    g[j * w + i] = s / (k * k);
    if (n > half) lake[j * w + i] = 255;
    // The lake gets here when more than half of the cell is under water.
    for (let v = 0, q = 0; v < k; v++) for (let u = 0; u < k; u++) all[q++] = flood[(j * k + v) * W + i * k + u];
    all.sort();
    if (all[half] < 255) wet[j * w + i] = all[half] * FLOOD_STEP;
  }
  // Smoothed over some river widths on every grid. Otherwise the pull of low
  // ground would hold a river in the furrow of its own canal.
  blur(g, w, h, Math.max(2, Math.floor(1.3 * site.defaults.width / (k * C))));
  return { frame: { x0: FRAME.x0, x1: FRAME.x1, y0: FRAME.y0, y1: FRAME.y1 }, cell: k * C, w, h, above: g, lake, flood: wet };
}

// z: the ground; before: the ground without new deposits, or null.
export function prepare(z, before, cover, geology) {
  const rem = aboveRiver(z), flood = floodMap(z), lower = lowerLake(W, H);
  stillWater(z, lower);
  const floor = new Float32Array(W * H);
  for (let i = 0; i < floor.length; i++) floor[i] = z[i] - rem[i];
  // For the picture: r light on the slopes, g light on the plain (relief times
  // ten), b height above the river, a the lower lake.
  const lx = -0.5, ly = 0.5, lz = 0.7071;            // light from the north-west
  function picture(g, i0, j0, w, h) {
    const tex = new Uint8Array(w * h * 4);
    for (let j = j0, o = 0; j < j0 + h; j++) for (let i = i0; i < i0 + w; i++, o += 4) {
      const c = j * W + i;
      const sx = (g[j * W + Math.min(W - 1, i + 1)] - g[j * W + Math.max(0, i - 1)]) / (2 * C);
      const sy = (g[Math.max(0, j - 1) * W + i] - g[Math.min(H - 1, j + 1) * W + i]) / (2 * C);
      const a = -sx * 1.2, b = -sy * 1.2, p = -sx * 10, q = -sy * 10;
      tex[o] = 255 * clamp((a * lx + b * ly + lz) / Math.sqrt(a * a + b * b + 1), 0, 1);
      tex[o + 1] = 255 * clamp((p * lx + q * ly + lz) / Math.sqrt(p * p + q * q + 1), 0, 1);
      tex[o + 2] = clamp((g[c] - floor[c] + 8) / 0.15, 0, 255);
      tex[o + 3] = lower[c];
    }
    return tex;
  }
  const field = makeField(fieldData(rem, flood, lower)), data = groundData(site, C, W, H, z, before, cover, geology);
  if (site.before && before) {
    const l = resample(site.before, 20), zz = new Float32Array(l.length);
    let low = Infinity;
    l.forEach((p, i) => { const c = clamp(Math.floor((FRAME.y1 - p[1]) / C), 0, H - 1) * W + clamp(Math.floor((p[0] - FRAME.x0) / C), 0, W - 1); low = Math.min(low, before[c]); zz[i] = low; });
    data.before = { p: Float32Array.from(l.flat()), z: zz };
  }
  return {
    w: W, h: H, cell: C, tex: picture(z, 0, 0, W, H), picture, flood, field, data, floor,
    at(x, y, now) {
      const i = Math.floor((x - FRAME.x0) / C), j = Math.floor((FRAME.y1 - y) / C);
      if (i < 0 || j < 0 || i >= W || j >= H) return null;
      const c = j * W + i, g = now || z;
      return { z: g[c], was: z[c], above: g[c] - floor[c], flood: flood[c], lake: lower[c] > 127 || !flood[c], rock: data.rock[c] };
    },
    // How firmly the model's ground holds: light free, dark firm.
    resistance(seed, depth) {
      const d = field.data, K = d.cell / C, px = new Uint8Array(d.w * d.h * 4), patch = patchSize(site);
      for (let j = 0, c = 0; j < d.h; j++) for (let i = 0; i < d.w; i++, c++) {
        const x = FRAME.x0 + (i + .5) * d.cell, y = FRAME.y1 - (j + .5) * d.cell, k = (j * K + K / 2) * W + i * K + K / 2, up = Math.max(0, z[k] - floor[k]);
        let free = depth / (depth + up);
        if (data.geo) free *= data.geo[Math.min(data.gh - 1, Math.floor((j + .5) * d.cell / data.gcell)) * data.gw + Math.min(data.gw - 1, Math.floor((i + .5) * d.cell / data.gcell))] / 100;
        if (data.rock[k] > floor[k] + .6 * depth || field.edge(x, y) || (data.walls && data.walls[k])) free = 0;
        free *= .6 + .4 * noise(x / patch, y / patch, seed);
        px.set([28 + 194 * free, 30 + 160 * free, 34 + 110 * free, 255], c * 4);
      }
      return { w: d.w, h: d.h, px };
    },
  };
}

// Everything under the river. `tell` hears what is being loaded, `got` lists
// what came and what did not.
export async function loadTerrain(tell) {
  const got = { missing: [] }, box = [E0 + FRAME.x0, N0 + FRAME.y0, E0 + FRAME.x1, N0 + FRAME.y1];
  let z = site.z, before = null, cover = null, geology = null;
  const extra = site.local ? [] : [fetchCover(box).then(c => { cover = c; }, e => { console.warn(e); got.missing.push('swissBEDROCK'); })];
  if (!site.local && (FRAME.x1 - FRAME.x0) < 7000) extra.push(fetchGeology(box).then(g => { geology = g; }, e => { console.warn(e); got.missing.push('GeoCover'); }));
  if (!z) {
    tell('Loading terrain from swisstopo');
    z = await fetchHeights();
    if (C <= 2) {
      tell(C < 2 ? 'Loading the 0.5 m terrain, some 20 to 40 MB' : 'Loading the 2 m terrain, about 20 MB');
      try { got.fine = await fetchFine(z); if (got.fine.good < got.fine.of) got.missing.push(`part of the ${C} m terrain`); } catch (e) { console.warn(e); got.missing.push(`the ${C} m terrain`); }
    }
  }
  if (site.patch) {
    const r = await fetch(new URL(site.patch.url, import.meta.url));
    if (!r.ok) throw new Error('patch ' + r.status);
    before = z; z = patched(z, new Int16Array(await r.arrayBuffer()));
  }
  tell('Loading bedrock and geology');
  await Promise.all(extra);
  return { ...prepare(z, before, cover, geology), z, before, cover, geology, got };
}

// Without terrain: a flat plain with no lake.
export const flatField = () => {
  const k = fieldStep(), w = W / k, h = H / k;
  return makeField({ frame: { x0: FRAME.x0, x1: FRAME.x1, y0: FRAME.y0, y1: FRAME.y1 }, cell: k * C, w, h, above: new Float32Array(w * h), lake: new Uint8Array(w * h) });
};
export { FREE, FIRM };
