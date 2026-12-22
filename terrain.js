// terrain.js: loads the ground from swisstopo and prepares it.
//
// swissALTIRegio (10 m grid) is one large cloud optimised GeoTIFF. Only the
// tiles under the Linth plain are fetched, straight from data.geo.admin.ch.

import { CANAL, LAKES } from './data.js';

const GEOTIFF = 'https://cdn.jsdelivr.net/npm/geotiff@2.1.3/+esm';
const SOURCE = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';
const E0 = 2700000, N0 = 1200000;

export const FRAME = { x0: 6000, x1: 34000, y0: 17600, y1: 33800, cell: 10 };
const W = (FRAME.x1 - FRAME.x0) / FRAME.cell, H = (FRAME.y1 - FRAME.y0) / FRAME.cell;

export const wmsUrl = (layer, w) =>
  'https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:2056&FORMAT=image/jpeg'
  + `&LAYERS=${layer}&BBOX=${E0 + FRAME.x0},${N0 + FRAME.y0},${E0 + FRAME.x1},${N0 + FRAME.y1}`
  + `&WIDTH=${w}&HEIGHT=${Math.round(w * H / W)}`;

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

async function fetchHeights() {
  const { fromUrl } = await import(GEOTIFF);
  const image = await (await fromUrl(SOURCE)).getImage();
  const box = image.getBoundingBox(), [rx, ry] = image.getResolution();
  const left = Math.round((E0 + FRAME.x0 - box[0]) / rx), top = Math.round((box[3] - N0 - FRAME.y1) / -ry);
  const r = await image.readRasters({ window: [left, top, left + W, top + H], samples: [0] });
  if (r.width !== W || r.height !== H) throw new Error('unexpected raster size');
  return Float32Array.from(r[0]);          // row 0 is the north edge
}

// How high the ground stands above the canal nearby. The plain falls by about
// 13 m from lake to lake; without that fall its old channels become visible.
function aboveRiver(z) {
  const at = (x, y) => {
    const i = clamp(Math.floor((x - FRAME.x0) / 10), 0, W - 1), j = clamp(Math.floor((FRAME.y1 - y) / 10), 0, H - 1);
    return z[j * W + i];
  };
  const S = [];
  for (let k = 1; k < CANAL.length; k++) {
    const [ax, ay] = CANAL[k - 1], [bx, by] = CANAL[k], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 180));
    for (let i = 0; i < n; i++) {
      const x = ax + (bx - ax) * i / n, y = ay + (by - ay) * i / n;
      let low = Infinity;
      for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) low = Math.min(low, at(x + u * 10, y + v * 10));
      S.push([x, y, low]);
    }
  }
  for (let i = 1; i < S.length; i++) S[i][2] = Math.min(S[i][2], S[i - 1][2]);
  for (let k = 0; k < 6; k++) for (let i = 1; i < S.length - 1; i++) S[i][2] = (S[i - 1][2] + 2 * S[i][2] + S[i + 1][2]) / 4;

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

function lakeMask(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  for (const ring of Object.values(LAKES)) {
    g.beginPath();
    for (const [x, y] of ring) g.lineTo((x - FRAME.x0) / (FRAME.x1 - FRAME.x0) * w, (FRAME.y1 - y) / (FRAME.y1 - FRAME.y0) * h);
    g.fill();
  }
  const d = g.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = d[4 * i];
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
// roads and the canal itself no longer count.
function makeField(rem) {
  const k = 4, w = Math.floor(W / k), h = Math.floor(H / k), cell = k * 10;
  const g = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0;
    for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) s += clamp(rem[(j * k + v) * W + i * k + u], -6, 60);
    g[j * w + i] = s / 16;
  }
  blur(g, w, h, 2);
  const lake = lakeMask(w, h);
  const sample = (x, y) => {
    const u = clamp((x - FRAME.x0) / cell - 0.5, 0, w - 1.001), v = clamp((FRAME.y1 - y) / cell - 0.5, 0, h - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, c = j * w + i;
    return (g[c] * (1 - a) + g[c + 1] * a) * (1 - b) + (g[c + w] * (1 - a) + g[c + w + 1] * a) * b;
  };
  return {
    hold(x, y) {
      if (x < FRAME.x0 + 200 || x > FRAME.x1 - 200 || y < FRAME.y0 + 200 || y > FRAME.y1 - 200) return 1;
      const i = Math.floor((x - FRAME.x0) / cell), j = Math.floor((FRAME.y1 - y) / cell);
      if (lake[j * w + i] > 127) return 1;
      return smooth(6, 13, sample(x, y));
    },
    grad(x, y) {
      const e = 60;
      return [(sample(x + e, y) - sample(x - e, y)) / (2 * e), (sample(x, y + e) - sample(x, y - e)) / (2 * e)];
    },
  };
}

export const FLAT = { hold: () => 0, grad: () => [0, 0] };

export async function loadTerrain() {
  const z = await fetchHeights();
  const rem = aboveRiver(z), lake = lakeMask(W, H);
  // For the picture: r light on the slopes, g light on the plain (relief times
  // ten), b height above the river, a lake.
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
    tex[4 * c + 3] = lake[c];
  }
  return {
    w: W, h: H, z, rem, tex, field: makeField(rem),
    at(x, y) {
      const i = Math.floor((x - FRAME.x0) / 10), j = Math.floor((FRAME.y1 - y) / 10);
      if (i < 0 || j < 0 || i >= W || j >= H) return null;
      return { z: z[j * W + i], above: rem[j * W + i], lake: lake[j * W + i] > 127 };
    },
  };
}
