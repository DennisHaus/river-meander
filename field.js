// field.js: the ground as the river feels it. Used by the page and by the
// workers that calculate many courses at once.

function hash(ix, iy, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(s, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// Smooth random hills and hollows, 0..1.
export function noise(x, y, s) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let u = x - ix, v = y - iy;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// Size of the patches of strong and weak bank, m.
export const patchSize = site => Math.min(260, 4.3 * site.defaults.width);

// Height above the river, in metres: below FREE the ground gives way fully,
// above FIRM it does not move.
export const FREE = 6, FIRM = 13;

// d: { frame, cell, w, h, above: Float32Array, lake: Uint8Array, flood: Float32Array,
//      loose: Uint8Array or null, looseBy }
export function makeField(d) {
  const { frame: f, cell, w, h, above: g, lake } = d;
  const sample = (x, y) => {
    const u = clamp((x - f.x0) / cell - 0.5, 0, w - 1.001), v = clamp((f.y1 - y) / cell - 0.5, 0, h - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, c = j * w + i;
    return (g[c] * (1 - a) + g[c + 1] * a) * (1 - b) + (g[c + w] * (1 - a) + g[c + w + 1] * a) * b;
  };
  const isLake = (x, y) => {
    const i = Math.floor((x - f.x0) / cell), j = Math.floor((f.y1 - y) / cell);
    return i >= 0 && j >= 0 && i < w && j < h && lake[j * w + i] > 127;
  };
  const floodAt = (x, y) => {
    const i = Math.floor((x - f.x0) / cell), j = Math.floor((f.y1 - y) / cell);
    return d.flood && i >= 0 && j >= 0 && i < w && j < h ? d.flood[j * w + i] : 99;
  };
  const loose = (x, y) => {
    const i = Math.floor((x - f.x0) / cell), j = Math.floor((f.y1 - y) / cell);
    return !!d.loose && i >= 0 && j >= 0 && i < w && j < h && d.loose[j * w + i] > 0;
  };
  return {
    data: d, isLake, floodAt, loose, looseBy: d.looseBy || 1, above: sample,
    hold(x, y) {
      const m = 5 * cell;
      if (x < f.x0 + m || x > f.x1 - m || y < f.y0 + m || y > f.y1 - m) return 1;
      if (isLake(x, y)) return 1;
      const t = clamp((sample(x, y) - FREE) / (FIRM - FREE), 0, 1);
      return t * t * (3 - 2 * t);
    },
    grad(x, y) {
      const e = 1.5 * cell;
      return [(sample(x + e, y) - sample(x - e, y)) / (2 * e), (sample(x, y + e) - sample(x, y - e)) / (2 * e)];
    },
  };
}
