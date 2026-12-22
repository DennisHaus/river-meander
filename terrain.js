// terrain.js: loads the ground from swisstopo and prepares it.
//
// swissALTIRegio (10 m grid) is one large cloud optimised GeoTIFF. Only the
// tiles under the Linth plain are fetched, straight from data.geo.admin.ch.

import { CANAL, ESCHER, OBERSEE } from './data.js';
import { makeField, FREE, FIRM, noise } from './field.js';

const GEOTIFF = 'https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm';
const SOURCE = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';
const E0 = 2700000, N0 = 1200000;

// Width and height must be multiples of 40 m.
export const FRAME = { x0: 7000, x1: 42800, y0: 14600, y1: 33800, cell: 10 };
const W = (FRAME.x1 - FRAME.x0) / FRAME.cell, H = (FRAME.y1 - FRAME.y0) / FRAME.cell;

// The Walensee as it lies in the terrain model. Rises are counted from here.
export const LAKE_SURFACE = 419.8;
const LAKE_POINT = [28500, 21500];
export const FLOOD_STEP = 0.05;            // metres per grey value
// The rising lake may spread as far west as the Ziegelbrücke, where the old
// confluence dammed it up, and as far south as the fields below Mollis.
const FLOOD_WEST = 23150;

export const wmsUrl = (layer, w) =>
  'https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:2056&FORMAT=image/jpeg'
  + `&LAYERS=${layer}&BBOX=${E0 + FRAME.x0},${N0 + FRAME.y0},${E0 + FRAME.x1},${N0 + FRAME.y1}`
  + `&WIDTH=${w}&HEIGHT=${Math.round(w * H / W)}`;

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

async function fetchHeights() {
  const { fromUrl } = await import(GEOTIFF);
  const image = await (await fromUrl(SOURCE)).getImage();
  const box = image.getBoundingBox(), [rx, ry] = image.getResolution();
  const left = Math.round((E0 + FRAME.x0 - box[0]) / rx), top = Math.round((box[3] - N0 - FRAME.y1) / -ry);
  const r = await image.readRasters({ window: [left, top, left + W, top + H], samples: [0] });
  if (r.width !== W || r.height !== H) throw new Error('unexpected raster size');
  return Float32Array.from(r[0]);          // row 0 is the north edge
}

// How high the ground stands above the river nearby. The plain falls by about
// 35 m from Mollis to the Obersee; without that fall old channels show up.
function aboveRiver(z) {
  const at = (x, y) => z[clamp(Math.floor((FRAME.y1 - y) / 10), 0, H - 1) * W + clamp(Math.floor((x - FRAME.x0) / 10), 0, W - 1)];
  const S = [];
  for (const line of [ESCHER, CANAL]) {
    const T = [];
    for (let k = 1; k < line.length; k++) {
      const [ax, ay] = line[k - 1], [bx, by] = line[k], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 180));
      for (let i = 0; i < n; i++) {
        const x = ax + (bx - ax) * i / n, y = ay + (by - ay) * i / n;
        let low = Infinity;
        for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) low = Math.min(low, at(x + u * 10, y + v * 10));
        T.push([x, y, low]);
      }
    }
    for (let i = 1; i < T.length; i++) T[i][2] = Math.min(T[i][2], T[i - 1][2]);
    for (let k = 0; k < 6; k++) for (let i = 1; i < T.length - 1; i++) T[i][2] = (T[i - 1][2] + 2 * T[i][2] + T[i + 1][2]) / 4;
    S.push(...T);
  }
  const step = 25, cw = Math.ceil(W / step) + 2, ch = Math.ceil(H / step) + 2, base = new Float32Array(cw * ch);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const x = FRAME.x0 + i * step * 10, y = FRAME.y1 - j * step * 10;
    let a = 0, b = 0;
    for (const s of S) {
      const d = (s[0] - x) ** 2 + (s[1] - y) ** 2 + 1e4, w = 1 / (d * d);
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
  const out = new Uint8Array(W * H).fill(255), max = 160;
  const bins = Array.from({ length: max + 1 }, () => []);
  const start = Math.floor((FRAME.y1 - LAKE_POINT[1]) / 10) * W + Math.floor((LAKE_POINT[0] - FRAME.x0) / 10);
  const west = Math.floor((FLOOD_WEST - FRAME.x0) / 10), shore = Math.floor((25900 - FRAME.x0) / 10);
  const cost = c => { const k = Math.ceil((z[c] - LAKE_SURFACE - .12) / FLOOD_STEP); return k <= 0 ? (c % W < shore ? 1 : 0) : k; };
  out[start] = 0; bins[0].push(start);
  for (let k = 0; k <= max; k++) for (let n = 0; n < bins[k].length; n++) {
    const c = bins[k][n], i = c % W;
    if (out[c] !== k) continue;
    for (const d of [c - 1, c + 1, c - W, c + W]) {
      if (d < 0 || d >= out.length || Math.abs(d % W - i) > 1 || d % W < west) continue;
      const v = Math.max(k, cost(d));
      if (v <= max && v < out[d]) { out[d] = v; bins[v].push(d); }
    }
  }
  return out;
}

// 255 inside the Obersee.
function obersee(w, h) {
  const m = new Uint8Array(w * h), cell = (FRAME.x1 - FRAME.x0) / w, P = OBERSEE;
  for (let j = 0; j < h; j++) {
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
function fieldData(rem, flood) {
  const k = 4, w = W / k, h = H / k, g = new Float32Array(w * h), lake = obersee(w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0, n = 0;
    for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const c = (j * k + v) * W + i * k + u; s += clamp(rem[c], -6, 60); if (!flood[c]) n++; }
    g[j * w + i] = s / 16;
    if (n > 8) lake[j * w + i] = 255;
  }
  blur(g, w, h, 2);
  return { frame: { x0: FRAME.x0, x1: FRAME.x1, y0: FRAME.y0, y1: FRAME.y1 }, cell: 40, w, h, above: g, lake };
}

export function prepare(z) {
  const rem = aboveRiver(z), flood = floodMap(z), lower = obersee(W, H);
  // For the picture: r light on the slopes, g light on the plain (relief times
  // ten), b height above the river, a the Obersee.
  const tex = new Uint8Array(W * H * 4);
  const lx = -0.5, ly = 0.5, lz = 0.7071;            // light from the north-west
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const c = j * W + i;
    const sx = (z[j * W + Math.min(W - 1, i + 1)] - z[j * W + Math.max(0, i - 1)]) / 20;
    const sy = (z[Math.max(0, j - 1) * W + i] - z[Math.min(H - 1, j + 1) * W + i]) / 20;
    const lit = k => { const a = -sx * k, b = -sy * k; return clamp((a * lx + b * ly + lz) / Math.sqrt(a * a + b * b + 1), 0, 1); };
    tex[4 * c] = 255 * lit(1.2);
    tex[4 * c + 1] = 255 * lit(10);
    tex[4 * c + 2] = clamp((rem[c] + 8) / 0.15, 0, 255);
    tex[4 * c + 3] = lower[c];
  }
  const field = makeField(fieldData(rem, flood));
  return {
    w: W, h: H, tex, flood, field,
    at(x, y) {
      const i = Math.floor((x - FRAME.x0) / 10), j = Math.floor((FRAME.y1 - y) / 10);
      if (i < 0 || j < 0 || i >= W || j >= H) return null;
      const c = j * W + i;
      return { z: z[c], above: rem[c], flood: flood[c], lake: lower[c] > 127 || !flood[c] };
    },
    // How firmly the model's ground holds: white free, dark firm.
    resistance(seed) {
      const d = field.data, px = new Uint8Array(d.w * d.h * 4);
      for (let j = 0, c = 0; j < d.h; j++) for (let i = 0; i < d.w; i++, c++) {
        const x = FRAME.x0 + (i + .5) * 40, y = FRAME.y1 - (j + .5) * 40;
        const free = (1 - field.hold(x, y)) * (.5 + noise(x / 260, y / 260, seed)) / 1.5;
        px.set([28 + 194 * free, 30 + 160 * free, 34 + 110 * free, 255], c * 4);
      }
      return { w: d.w, h: d.h, px };
    },
  };
}

export const loadTerrain = async () => prepare(await fetchHeights());

// Without terrain: a flat plain with no lake.
export const flatField = () => {
  const w = W / 4, h = H / 4;
  return makeField({ frame: { x0: FRAME.x0, x1: FRAME.x1, y0: FRAME.y0, y1: FRAME.y1 }, cell: 40, w, h, above: new Float32Array(w * h), lake: new Uint8Array(w * h) });
};
export { FREE, FIRM };
