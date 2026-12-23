// ground.js: terrain that the river changes.
//
// The river has a bed height at every point, and that bed only falls
// downstream. To move sideways it has to carry away the whole bank, up to the
// line at which a slope of loose ground stands. A bank ten times as high as the
// channel is deep therefore moves back ten times as slowly, and a valley side
// steeper than that line practically not at all. Rock and drawn borders hold.

import { noise } from './field.js';

export const REPOSE = 0.7;        // slope at which loose ground stands, 35 degrees
const REACH = 70;                 // how far up a bank is followed, m
const SILT_YEARS = 320;           // a cut-off channel fills up in this time

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// Finds the nearest point of a line quickly, with its bed height.
export class Near {
  constructor(p, z, size) {
    this.p = p; this.z = z; this.s = size; this.m = new Map();
    for (let i = 0; i < p.length / 2; i++) {
      const k = this._key(Math.floor(p[2 * i] / size), Math.floor(p[2 * i + 1] / size)), c = this.m.get(k);
      if (c) c.push(i); else this.m.set(k, [i]);
    }
  }
  _key(a, b) { return a * 200003 + b; }
  // index of the nearest point within `rings` boxes, or -1; its distance is in this.d
  find(x, y, rings = 2) {
    const a = Math.floor(x / this.s), b = Math.floor(y / this.s);
    let best = Infinity, k = -1;
    for (let r = 0; r <= rings; r++) {
      for (let u = -r; u <= r; u++) for (let v = -r; v <= r; v++) {
        if (Math.max(Math.abs(u), Math.abs(v)) !== r) continue;
        const c = this.m.get(this._key(a + u, b + v));
        if (c) for (const i of c) { const d = (this.p[2 * i] - x) ** 2 + (this.p[2 * i + 1] - y) ** 2; if (d < best) { best = d; k = i; } }
      }
      if (k >= 0 && Math.sqrt(best) <= r * this.s) break;
    }
    this.d = Math.sqrt(best);
    return k;
  }
}

// g: { frame, cell, w, h, z, rock, geo, gw, gcell, walls }
//   rock: height of the solid rock, m a.s.l.
//   geo: how easily loose ground gives way, up to 100, on a coarser grid; or null
//   walls: 1 where a drawn border runs, or outside a corridor
export class Ground {
  constructor(g) {
    this.g = g;
    const n = g.w * g.h;
    this.z = Float32Array.from(g.z); this.base = this.z;
    this.mark = new Int16Array(n).fill(-9); this.seen = new Int16Array(n).fill(-9);
    this.fresh = new Uint8Array(n); this.goal = new Float32Array(n);
    this.cells = []; this.beds = []; this.silt = [];
  }
  cell(x, y) {
    const g = this.g, i = Math.floor((x - g.frame.x0) / g.cell), j = Math.floor((g.frame.y1 - y) / g.cell);
    return i < 0 || j < 0 || i >= g.w || j >= g.h ? -1 : j * g.w + i;
  }
  geoAt(x, y) {
    const g = this.g;
    if (!g.geo) return 1;
    return g.geo[clamp(Math.floor((g.frame.y1 - y) / g.gcell), 0, g.gh - 1) * g.gw + clamp(Math.floor((x - g.frame.x0) / g.gcell), 0, g.gw - 1)] / 100;
  }
  wall(x, y) { const c = this.cell(x, y); return c < 0 || (!!this.g.walls && this.g.walls[c] > 0); }
  wallBetween(ax, ay, bx, by) {
    if (!this.g.walls) return false;
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (.7 * this.g.cell));
    for (let i = 0; i <= n; i++) if (this.wall(ax + (bx - ax) * i / (n || 1), ay + (by - ay) * i / (n || 1))) return true;
    return false;
  }
  low(x, y, r) {
    const k = Math.max(1, Math.round(r / this.g.cell)), c = this.g.cell;
    let v = Infinity;
    for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) { const q = this.cell(x + a * c, y + b * c); if (q >= 0) v = Math.min(v, this.z[q]); }
    return v;
  }

  // Height of the bank above the bed, followed from the edge of the channel
  // outward until the slope line comes out of the ground.
  bank(x, y, ux, uy, bed, depth, half) {
    const c = this.g.cell;
    let top = depth;
    for (let s = c * .5; s <= REACH; s += c) {
      const q = this.cell(x + ux * (half + s), y + uy * (half + s));
      if (q < 0) return 99;
      const h = this.z[q] - bed;
      if (h <= depth + s * REPOSE) return Math.max(depth, top);
      top = depth + s * REPOSE;
    }
    return top;
  }
  // How easily this bank moves back: 1 free, 0 not at all.
  give(x, y, ux, uy, bed, depth, half) {
    const c = this.g.cell;
    let k = 1;
    if (this.g.walls) for (let s = .5 * c; s <= Math.max(1.5 * c, 3); s += c) { const q = this.cell(x + ux * (half + s), y + uy * (half + s)); if (q < 0 || this.g.walls[q]) return 0; }
    for (const s of [.5 * c, 1.5 * c]) {
      const px = x + ux * (half + s), py = y + uy * (half + s), q = this.cell(px, py);
      if (q < 0) return 0;
      // Rock holds, unless it lies below the river's gravel.
      if (this.g.rock[q] > bed + .6 * depth) return 0;
      const e = this.geoAt(px, py);
      if (e > 0) k = Math.min(k, e);
    }
    return k * depth / this.bank(x, y, ux, uy, bed, depth, half);
  }

  // Lines: { p, z, width, depth }. Cuts the channels into the ground, lets
  // undercut banks fall, and lays gravel where the river has left. Returns the
  // changed cells with their new height. `skip` tells water that stays water.
  carve(lines, n, skip, seed) {
    const { g, z, mark, seen, fresh, goal } = this, C = g.cell, f = g.frame, idx = [], was = [], cells = [], beds = [];
    const put = (c, v) => {
      if (Math.abs(v - z[c]) < .03) return;
      if (seen[c] !== n) { seen[c] = n; idx.push(c); was.push(z[c]); }
      z[c] = v;
    };
    for (const L of lines) {                                   // the channel
      const p = L.p, half = L.width / 2, m = p.length / 2;
      for (let i = 0; i < m - 1; i++) {
        const ax = p[2 * i], ay = p[2 * i + 1], dx = p[2 * i + 2] - ax, dy = p[2 * i + 3] - ay, ll = dx * dx + dy * dy || 1;
        const i0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - half - f.x0) / C)), i1 = Math.min(g.w - 1, Math.floor((Math.max(ax, ax + dx) + half - f.x0) / C));
        const j0 = Math.max(0, Math.floor((f.y1 - Math.max(ay, ay + dy) - half) / C)), j1 = Math.min(g.h - 1, Math.floor((f.y1 - Math.min(ay, ay + dy) + half) / C));
        for (let j = j0; j <= j1; j++) for (let q = i0; q <= i1; q++) {
          const x = f.x0 + (q + .5) * C, y = f.y1 - (j + .5) * C, t = clamp(((x - ax) * dx + (y - ay) * dy) / ll, 0, 1);
          const r = Math.hypot(ax + dx * t - x, ay + dy * t - y);
          if (r > half) continue;
          const c = j * g.w + q, bed = L.z[i] + (L.z[i + 1] - L.z[i]) * t, v = bed + L.depth * Math.pow(r / half, 4) * .8;
          if (mark[c] !== n) {
            if (skip(x, y)) continue;
            fresh[c] = mark[c] === n - 1 ? 0 : 1; mark[c] = n; goal[c] = v; cells.push(c); beds.push(bed + L.depth);
          } else if (v < goal[c]) goal[c] = v;
        }
      }
    }
    for (const L of lines) {                                   // banks that fall
      const p = L.p, half = L.width / 2, m = p.length / 2, nx = new Float32Array(m), ny = new Float32Array(m);
      for (let i = 0; i < m; i++) {
        const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1), tx = p[2 * b] - p[2 * a], ty = p[2 * b + 1] - p[2 * a + 1], l = Math.hypot(tx, ty) || 1;
        nx[i] = -ty / l; ny[i] = tx / l;
      }
      for (const side of [1, -1]) {
        const far = new Float32Array(m);
        for (let i = 0; i < m; i++) {
          const x = p[2 * i], y = p[2 * i + 1], ux = nx[i] * side, uy = ny[i] * side, e = this.cell(x + ux * (half - .6 * C), y + uy * (half - .6 * C));
          if (e < 0 || mark[e] !== n || !(fresh[e] || z[e] - goal[e] > .05)) continue;
          for (let s = C * .5; s <= REACH; s += C) {
            const q = this.cell(x + ux * (half + s), y + uy * (half + s));
            if (q < 0 || z[q] - L.z[i] <= L.depth + s * REPOSE) break;
            far[i] = s;
          }
        }
        for (let i = 0; i < m - 1; i++) {
          const r = Math.max(far[i], far[i + 1]);
          if (!r) continue;
          const len = Math.hypot(p[2 * i + 2] + nx[i + 1] * side * (half + r) - p[2 * i] - nx[i] * side * (half + r), p[2 * i + 3] + ny[i + 1] * side * (half + r) - p[2 * i + 1] - ny[i] * side * (half + r));
          const k = Math.max(1, Math.ceil(Math.max(len, Math.hypot(p[2 * i + 2] - p[2 * i], p[2 * i + 3] - p[2 * i + 1])) / (.7 * C)));
          for (let u = 0; u < k; u++) {
            const t = u / k, x = p[2 * i] + (p[2 * i + 2] - p[2 * i]) * t, y = p[2 * i + 1] + (p[2 * i + 3] - p[2 * i + 1]) * t;
            const ux = (nx[i] + (nx[i + 1] - nx[i]) * t) * side, uy = (ny[i] + (ny[i + 1] - ny[i]) * t) * side, bed = L.z[i] + (L.z[i + 1] - L.z[i]) * t;
            for (let s = .35 * C; s <= r + C; s += .7 * C) {
              const px = x + ux * (half + s), py = y + uy * (half + s), c = this.cell(px, py);
              if (c < 0 || mark[c] === n) continue;
              if (g.walls && g.walls[c]) break;    // borders stand, and so does rock
              const v = Math.max(g.rock[c], bed + L.depth + s * REPOSE);
              if (z[c] > v) put(c, v);
            }
          }
        }
      }
    }
    for (const c of cells) put(c, goal[c]);
    // Where the river has been: a gravel bar nearby, an open old channel where
    // a whole loop was left.
    const far = [], ft = [], looks = lines.map(L => [new Near(L.p, L.z, L.width), L.width]);
    for (let k = 0; k < this.cells.length; k++) {
      const c = this.cells[k];
      if (mark[c] === n) continue;
      const x = f.x0 + (c % g.w + .5) * C, y = f.y1 - ((c / g.w | 0) + .5) * C;
      let d = Infinity;
      for (const [near, w] of looks) if (near.find(x, y, 1) >= 0) d = Math.min(d, near.d / w);
      const top = this.beds[k] - .3 * (seed === undefined ? 0 : noise(x / 25, y / 25, seed));
      if (d < 1.4) { if (top > z[c]) put(c, top); } else if (top > z[c]) { far.push(c); ft.push(top); }
    }
    if (far.length) this.silt.push({ n, c: Int32Array.from(far), top: Float32Array.from(ft) });
    if (n % 4 === 0) for (const s of this.silt) if (n > s.n && (n - s.n) * 5 <= SILT_YEARS) for (let k = 0; k < s.c.length; k++) { const c = s.c[k]; if (mark[c] < s.n && s.top[k] > z[c]) put(c, z[c] + (s.top[k] - z[c]) * .13); }
    this.cells = cells; this.beds = beds;
    let cut = 0, fill = 0;
    const val = new Float32Array(idx.length);
    for (let k = 0; k < idx.length; k++) { const c = idx[k], d = z[c] - was[k]; val[k] = z[c]; if (d < 0) cut -= d; else fill += d; }
    return { cells: Int32Array.from(idx), z: val, cut: cut * C * C, fill: fill * C * C };
  }

  // Remember which cells are river now, without changing them.
  settle(lines, n, skip) { const z = this.z; this.z = z.slice(); this.carve(lines, n, skip); this.z = z; this.silt = this.silt.filter(s => s.n < n || s.n === n && s.c.length); }

  // Back to state n, from the stored changes.
  rewind(changes, n) {
    this.z.set(this.start);
    for (let i = 0; i <= n; i++) if (changes[i]) { const { cells, z } = changes[i]; for (let k = 0; k < cells.length; k++) this.z[cells[k]] = z[k]; }
    this.silt = this.silt.filter(s => s.n <= n);
    this.mark.fill(-9); this.seen.fill(-9); this.cells = []; this.beds = [];
  }
}
