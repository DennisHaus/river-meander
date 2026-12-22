// sim.js: the Linth as two migrating channels and the delta between them.
//
// Upper reach: from Mollis to the Walensee (or straight to the Linthkanal).
// Lower reach: from the Walensee to the Obersee.
//
// Each reach is a line of points in metres (Swiss grid LV95, minus an offset).
// Every model year each point moves sideways. How far depends on the curvature
// at that point and upstream of it (Howard & Knutson 1984). Very tight bends
// slow down (after Hickin & Nanson 1975). Where a channel touches itself, the
// loop is cut off. Where the upper reach touches the lower one, it breaks
// through and no longer flows through the lake.
//
// The upper reach carries sediment into the lake and builds a delta there.
//
// There is no flooding, and no gravel is laid down along the river. Years are
// model years.

import { noise } from './field.js';
import { ESCHER, OLD_BED, CANAL, DEPTH } from './data.js';

export const STEP_YEARS = 5;      // one stored state every five years
export const LAST_YEAR = 1000;

export const DEFAULTS = {
  width: 60,            // Linthkanal, m
  erosion: 2,           // sideways movement of a fast bend, m a year
  downhill: 0.5,        // pull towards lower ground
  sediment: 130000,     // brought into the lake, m3 a year
  rise: 0,              // lake level above its present mean, m
  route: 'lake',        // or 'old': the bed before 1811
};

// Width follows the square root of the discharge. Mean flows: 32 m3/s at
// Mollis, about 55 m3/s below the lake.
export const UPPER = Math.sqrt(32 / 55);
const FORESET = 0.14;             // slope of the delta front, from swissBATHY3D
// Mean water depth in a wide channel (Manning), used for the backwater.
const DEPTH_AT = w => Math.pow((55 / w) * 0.035 / Math.sqrt(13 / 17000), 0.6);

export function resample(line, spacing) {
  const out = [line[0].slice()];
  let left = spacing;
  for (let i = 1; i < line.length; i++) {
    let [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    let d = Math.hypot(bx - ax, by - ay);
    while (d >= left) {
      const t = left / d;
      ax += (bx - ax) * t; ay += (by - ay) * t;
      out.push([ax, ay]);
      d -= left; left = spacing;
    }
    left -= d;
  }
  const e = line[line.length - 1], q = out[out.length - 1];
  if (Math.hypot(e[0] - q[0], e[1] - q[1]) < spacing * 0.5 && out.length > 1) out.pop();
  out.push(e.slice());
  return out;
}

export function lengthOf(p) {           // p: flat Float32Array x0 y0 x1 y1 ...
  let L = 0;
  for (let i = 2; i < p.length; i += 2) L += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return L;
}
const flat = l => Float32Array.from(l.flat());
const pairs = p => { const l = []; for (let i = 0; i < p.length; i += 2) l.push([p[i], p[i + 1]]); return l; };

// ---- the lake in front of the delta, on a 40 m grid ----------------------

export const LAKE = { x0: 26000, y1: 22400, cell: 40, w: 138, h: 60 };
const lakeIndex = (x, y) => {
  const i = Math.floor((x - LAKE.x0) / LAKE.cell), j = Math.floor((LAKE.y1 - y) / LAKE.cell);
  return i < 0 || j < 0 || i >= LAKE.w || j >= LAKE.h ? -1 : j * LAKE.w + i;
};
// Height of the bed against the mean lake level; NaN is land.
function lakeBed(field) {
  const b = new Float32Array(LAKE.w * LAKE.h);
  for (let j = 0; j < LAKE.h; j++) for (let i = 0; i < LAKE.w; i++) {
    const x = LAKE.x0 + (i + .5) * LAKE.cell, y = LAKE.y1 - (j + .5) * LAKE.cell;
    if (!field.isLake(x, y)) { b[j * LAKE.w + i] = NaN; continue; }
    const u = Math.max(0, Math.min(DEPTH.w - 1.001, (x - DEPTH.x) / DEPTH.step)), v = Math.max(0, Math.min(DEPTH.h - 1.001, (DEPTH.y - y) / DEPTH.step));
    const p = u | 0, q = v | 0, a = u - p, c = v - q, k = q * DEPTH.w + p, d = DEPTH.d;
    b[j * LAKE.w + i] = -Math.max(3, (d[k] * (1 - a) + d[k + 1] * a) * (1 - c) + (d[k + DEPTH.w] * (1 - a) + d[k + DEPTH.w + 1] * a) * c);
  }
  return b;
}

export class River {
  constructor(field, params, seed) {
    this.p = Object.assign({}, DEFAULTS, params);
    this.seed = seed | 0 || 1;
    this.held = true;                   // the banks
    this.setField(field);
  }

  setField(field) { this.field = field; this.bed0 = lakeBed(field); this.reset(); }

  reset() {
    const w = this.p.width;
    const b = flat(resample(CANAL, w * .5));
    this.length0 = lengthOf(b);
    this.bed = this.bed0.slice();
    this.oxbows = []; this.events = [];
    this.states = [{ t: 0, held: this.held, width: w, b, route: 'lake', join: false, level: this.p.rise, bed: [], land: 0,
      a: flat(resample(ESCHER, w * UPPER * .5)) }];
    if (this.p.route === 'old') this.reroute('old');
  }

  get last() { return this.states[this.states.length - 1]; }

  // Forget everything after year t, so that the river can take another course.
  truncate(t) {
    const k = Math.round(t / STEP_YEARS);
    if (this.states.length > k + 1) {
      this.states.length = k + 1;
      this.bed = this.bedAt(k);
    }
    const now = this.last.t;
    this.oxbows = this.oxbows.filter(o => o.t <= now);
    this.events = this.events.filter(e => e.t <= now);
  }

  bedAt(index) {
    const b = this.bed0.slice();
    for (let i = 0; i <= index; i++) { const c = this.states[i].bed; for (let k = 0; k < c.length; k += 2) b[c[k]] = c[k + 1]; }
    return b;
  }

  setHeld(held, t) {
    this.truncate(t);
    const now = this.last.t;
    this.events = this.events.filter(e => e.t !== now);
    this.held = held;
    const before = this.events.length ? this.events[this.events.length - 1].held : true;
    if (held !== before) this.events.push({ t: now, held });
  }

  // The switch as it stood at year t.
  heldAt(t) {
    let h = true;
    for (const e of this.events) if (e.t <= t) h = e.held;
    return h;
  }

  // Lead the upper reach into the lake or into the old bed, from Näfels on.
  // The newest state is replaced, so the change shows in the same year.
  reroute(route) {
    const s = this.last, a = pairs(s.a), fork = OLD_BED[0], wa = s.width * UPPER;
    let k = 0, best = Infinity;
    a.forEach((p, i) => { const d = Math.hypot(p[0] - fork[0], p[1] - fork[1]); if (d < best) { best = d; k = i; } });
    let line, join = false;
    if (route === 'old') {
      line = a.slice(0, Math.max(2, k - 2)).concat(OLD_BED.slice(1));
      const e = this._nearest(s.b, line[line.length - 1]);
      line.push(e); join = true;
    } else {
      const f = ESCHER.findIndex(p => p[1] > fork[1] + 150);
      line = a.slice(0, Math.max(2, k - 2)).concat(ESCHER.slice(f));
      // Out over whatever delta there already is.
      line = this._toWater(line, s.level);
    }
    this.p.route = route;
    this.states[this.states.length - 1] = Object.assign({}, s, { a: flat(resample(line, wa * .5)), route, join });
  }

  _nearest(b, p) {
    let best = Infinity, e = p;
    for (let i = 0; i < b.length; i += 2) { const d = Math.hypot(b[i] - p[0], b[i + 1] - p[1]); if (d < best) { best = d; e = [b[i], b[i + 1]]; } }
    return e;
  }

  advanceTo(t) { while (this.last.t < t) this._advance(); }

  _advance() {
    const from = this.last, t = from.t + STEP_YEARS, w = this.p.width, wa = w * UPPER;
    let A = split(from.a), B = split(from.b), join = from.join;
    this.level = from.level;
    if (!this.held) {
      for (let k = 0; k < STEP_YEARS; k++) {
        const year = from.t + k;
        B = this._cutoffs(this._respace(this._migrate(B, w, year, 0, 500, 500), w), w, t);
        A = this._cutoffs(this._respace(this._migrate(A, wa, year, 50, 400, join ? 250 : 120), wa), wa, t);
      }
      [A, join] = this._breakthrough(A, B, wa, w, join, t);
    }
    // A longer river falls less steeply, runs deeper and backs up the lake.
    const b = weave(B), level = this.p.rise
      + Math.max(0, DEPTH_AT(w) * (Math.pow(lengthOf(b) / this.length0, 0.3) - 1));
    let bed = [];
    if (!join && this.p.sediment > 0) {
      bed = this._deposit(A, level, t);
      const line = this._toWater(A.x.map((x, i) => [x, A.y[i]]), level);
      A = { x: line.map(p => p[0]), y: line.map(p => p[1]) };
    }
    let land = 0;
    for (let i = 0; i < this.bed.length; i++) if (this.bed[i] > level - .3) land++;
    this.states.push({ t, held: this.held, width: w, a: weave(A), b, route: from.route, join, level, bed, land: land * LAKE.cell * LAKE.cell / 1e6 });
  }

  // New land is soft. Open water holds the line of the channel.
  _hold(x, y) {
    const c = lakeIndex(x, y);
    if (c >= 0 && this.bed[c] === this.bed[c]) return this.bed[c] > this.level - .5 ? 0 : 1;
    return this.field.hold(x, y);
  }

  _migrate(R, W, year, salt, lockIn, lockOut) {
    const X = R.x, Y = R.y, n = X.length, E = this.p.erosion / 1.3, F = this.field;
    const reach = 1.5 * W;              // how far downstream a bend is felt
    const nx = new Float64Array(n), ny = new Float64Array(n), c = new Float64Array(n);
    let total = 0;
    for (let i = 1; i < n; i++) total += Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    for (let i = 1; i < n - 1; i++) {
      const ax = X[i] - X[i - 1], ay = Y[i] - Y[i - 1], bx = X[i + 1] - X[i], by = Y[i + 1] - Y[i];
      const la = Math.hypot(ax, ay) || 1e-9, lb = Math.hypot(bx, by) || 1e-9;
      const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      const tx = ax / la + bx / lb, ty = ay / la + by / lb, l = Math.hypot(tx, ty) || 1e-9;
      nx[i] = -ty / l; ny[i] = tx / l;                // left of the flow
      const wc = W * turn / (0.5 * (la + lb));        // width / bend radius
      c[i] = wc / (1 + Math.pow(Math.abs(wc) / 0.5, 2.5));
    }
    let up = 0, s = 0;
    const mx = new Float64Array(n), my = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const d = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
      s += d;
      const cs = 0.25 * c[i - 1] + 0.5 * c[i] + 0.25 * c[i + 1];
      const keep = Math.exp(-d / reach);
      up = up * keep + cs * (1 - keep);
      // Outward (positive curvature turns left, so outward is to the right).
      let v = -E * 5.5 * (2.1 * up - cs);
      // Banks differ in strength from place to place ...
      v *= 0.5 + noise(X[i] / 260, Y[i] / 260, this.seed);
      // ... and small disturbances shift slowly over the decades.
      v += E * 0.45 * (noise(s / (2.6 * W), year / 45, this.seed + 7 + salt) - 0.5) * 2;
      const g = F.grad(X[i], Y[i]);
      v -= E * this.p.downhill * Math.max(-1, Math.min(1, 30 * (g[0] * nx[i] + g[1] * ny[i])));
      v = Math.max(-3 * E, Math.min(3 * E, v));
      const dir = v > 0 ? 1 : -1;
      v *= 1 - this._hold(X[i] + nx[i] * dir * W * 0.6, Y[i] + ny[i] * dir * W * 0.6);
      const end = Math.min(1, s / lockIn, Math.max(0, total - s) / lockOut);
      v *= end * end * (3 - 2 * end);
      mx[i] = nx[i] * v; my[i] = ny[i] * v;
    }
    for (let i = 1; i < n - 1; i++) {
      X[i] += 0.25 * mx[i - 1] + 0.5 * mx[i] + 0.25 * mx[i + 1];
      Y[i] += 0.25 * my[i - 1] + 0.5 * my[i] + 0.25 * my[i + 1];
    }
    return R;
  }

  // Add points where the line has stretched, drop them where it has bunched
  // up. Moving every point each year would smooth young bends away.
  _respace({ x: X, y: Y }, W) {
    const d0 = W * .5, hi = 1.45 * d0, lo = 0.55 * d0, n = X.length;
    const A = [X[0]], B = [Y[0]];
    for (let i = 1; i < n; i++) {
      const px = A[A.length - 1], py = B[B.length - 1];
      const d = Math.hypot(X[i] - px, Y[i] - py);
      if (d < lo && i < n - 1) continue;
      if (d > hi) {
        const j = Math.max(0, i - 2), k = Math.min(n - 1, i + 1);
        A.push((9 * (px + X[i]) - X[j] - X[k]) / 16);  // midpoint on a smooth curve
        B.push((9 * (py + Y[i]) - Y[j] - Y[k]) / 16);
      }
      A.push(X[i]); B.push(Y[i]);
    }
    return { x: A, y: B };
  }

  _cutoffs({ x: X, y: Y }, W, t) {
    const near = 1.15 * W, gap = 10;
    for (;;) {
      const grid = new Map(), n = X.length;
      let a = -1, b = -1;
      search: for (let i = 0; i < n; i++) {
        const gx = Math.floor(X[i] / near), gy = Math.floor(Y[i] / near);
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
          const cell = grid.get((gx + u) * 100003 + gy + v);
          if (!cell) continue;
          for (const j of cell) if (i - j > gap && Math.hypot(X[i] - X[j], Y[i] - Y[j]) < near) { a = j; b = i; break search; }
        }
        const key = gx * 100003 + gy, cell = grid.get(key);
        if (cell) cell.push(i); else grid.set(key, [i]);
      }
      if (a < 0) return { x: X, y: Y };
      if (b - a > 14) this.oxbows.push({ t, pts: weave({ x: X.slice(a, b + 1), y: Y.slice(a, b + 1) }), width: W, loop: true });
      X = X.slice(0, a + 1).concat(X.slice(b));
      Y = Y.slice(0, a + 1).concat(Y.slice(b));
      for (let k = 0; k < 4; k++) for (let i = Math.max(1, a - 4); i < Math.min(X.length - 1, a + 6); i++) {
        X[i] = 0.25 * X[i - 1] + 0.5 * X[i] + 0.25 * X[i + 1];
        Y[i] = 0.25 * Y[i - 1] + 0.5 * Y[i] + 0.25 * Y[i + 1];
      }
    }
  }

  // Does the upper reach touch the lower one? Then it ends there.
  _breakthrough(A, B, wa, wb, join, t) {
    const near = .5 * (wa + wb) * 1.1, n = A.x.length, grid = new Map();
    const key = (x, y) => Math.floor(x / near) * 100003 + Math.floor(y / near);
    B.x.forEach((x, i) => { const k = key(x, B.y[i]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
    for (let i = 5; i < n; i++) for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
      const cell = grid.get(key(A.x[i] + u * near, A.y[i] + v * near));
      if (!cell) continue;
      for (const j of cell) if (Math.hypot(A.x[i] - B.x[j], A.y[i] - B.y[j]) < near) {
        if (n - i > 14) this.oxbows.push({ t, pts: weave({ x: A.x.slice(i), y: A.y.slice(i) }), width: wa, loop: false });
        return [{ x: A.x.slice(0, i + 1).concat(B.x[j]), y: A.y.slice(0, i + 1).concat(B.y[j]) }, true];
      }
    }
    if (join) {                          // the main channel has moved away: follow it
      const p = [A.x[n - 1], A.y[n - 1]], e = this._nearest(weave(B), p);
      const d = Math.hypot(e[0] - p[0], e[1] - p[1]), k = Math.ceil(d / (wa * .5));
      for (let i = 1; i <= k; i++) { A.x.push(p[0] + (e[0] - p[0]) * i / k); A.y.push(p[1] + (e[1] - p[1]) * i / k); }
    }
    return [A, join];
  }

  // Five years of sediment: a cone around the mouth, flat on top at lake
  // level, with the slope that the delta front has today.
  _deposit(A, level, t) {
    // The centre lies a little inland and swings to and fro, as the last few
    // hundred metres of the river spread and shift.
    const n = A.x.length, back = Math.max(1, n - 1 - Math.round(280 / (this.p.width * UPPER * .5)));
    const ax = A.x[n - 1] - A.x[back], ay = A.y[n - 1] - A.y[back], al = Math.hypot(ax, ay) || 1;
    const swing = 900 * (noise(t / 70, 3.3, this.seed + 53) - .5);
    const mx = A.x[back] - ay / al * swing, my = A.y[back] + ax / al * swing, bed = this.bed, want = this.p.sediment * STEP_YEARS;
    const cells = [], dist = [], area = LAKE.cell * LAKE.cell;
    for (let j = 0, c = 0; j < LAKE.h; j++) for (let i = 0; i < LAKE.w; i++, c++) {
      if (bed[c] !== bed[c]) continue;
      const x = LAKE.x0 + (i + .5) * LAKE.cell, y = LAKE.y1 - (j + .5) * LAKE.cell;
      if (Math.hypot(x - CANAL[0][0], y - CANAL[0][1]) < 350) continue;     // the outlet stays open
      const d = Math.hypot(x - mx, y - my);
      if (d > 2600) continue;
      cells.push(c); dist.push(d * (.82 + .36 * noise(x / 320, y / 320, this.seed + 31 + Math.floor(t / 60))));
    }
    const top = r => (k => level - Math.max(0, dist[k] - r) * FORESET);
    const volume = r => { const h = top(r); let v = 0; for (let k = 0; k < cells.length; k++) { const d = h(k) - bed[cells[k]]; if (d > 0) v += d; } return v * area; };
    let lo = -900, hi = 1600;
    for (let i = 0; i < 12; i++) { const r = (lo + hi) / 2; if (volume(r) > want) hi = r; else lo = r; }
    const h = top(lo), out = [];
    for (let k = 0; k < cells.length; k++) { const z = h(k); if (z > bed[cells[k]] + .05) { bed[cells[k]] = z; out.push(cells[k], z); } }
    return out;
  }

  // Lead the channel across new land until it meets open water again.
  _toWater(line, level) {
    const wet = (x, y) => { const c = lakeIndex(x, y); return c < 0 ? -1 : this.bed[c] !== this.bed[c] ? -1 : this.bed[c] < level - .5 ? 1 : 0; };
    const step = 30;
    for (let k = 0; k < 60; k++) {
      const n = line.length, e = line[n - 1], q = line[Math.max(0, n - 5)];
      if (wet(e[0], e[1]) === 1) break;
      const dir = Math.atan2(e[1] - q[1], e[0] - q[0]);
      let best = Infinity, go = null;
      for (let a = -1.4; a <= 1.4; a += .2) {
        const ux = Math.cos(dir + a), uy = Math.sin(dir + a);
        for (let r = step; r <= 1200; r += step) {
          const w = wet(e[0] + ux * r, e[1] + uy * r);
          if (w === 1) { const cost = r * (1 + .35 * Math.abs(a)); if (cost < best) { best = cost; go = [ux, uy]; } break; }
          if (w === -1 && r > 150) break;                // the far shore
        }
      }
      if (!go) break;
      line.push([e[0] + go[0] * step, e[1] + go[1] * step]);
    }
    return line;
  }
}

const split = p => { const x = [], y = []; for (let i = 0; i < p.length; i += 2) { x.push(p[i]); y.push(p[i + 1]); } return { x, y }; };
const weave = ({ x, y }) => { const p = new Float32Array(x.length * 2); for (let i = 0; i < x.length; i++) { p[2 * i] = x[i]; p[2 * i + 1] = y[i]; } return p; };

// ---- which ground has the river been over? -------------------------------

export class Visits {
  constructor(frame, cell) {
    this.f = frame; this.cell = cell;
    this.w = Math.round((frame.x1 - frame.x0) / cell); this.h = Math.round((frame.y1 - frame.y0) / cell);
    this.first = new Uint8Array(this.w * this.h);     // number of the state that came first, 0 = never
  }
  mark(state, number) {
    let n = this._line(state.a, state.width * UPPER, number);
    return n + this._line(state.b, state.width, number);
  }
  _line(p, width, number) {
    const { cell, first, w, f } = this, r = width / 2, st = cell * .6;
    let n = 0;
    for (let i = 0; i < p.length - 2; i += 2) {
      const dx = p[i + 2] - p[i], dy = p[i + 3] - p[i + 1], l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l;
      for (let a = 0; a < l; a += st) for (let b = -r; b <= r; b += Math.min(st, width)) {
        const c = Math.floor((f.y1 - p[i + 1] - uy * a - ux * b) / cell) * w + Math.floor((p[i] + ux * a - uy * b - f.x0) / cell);
        if (c >= 0 && c < first.length && !first[c]) { first[c] = number; n++; }
      }
    }
    return n * cell * cell / 1e6;
  }
  forgetAfter(number) { for (let i = 0; i < this.first.length; i++) if (this.first[i] > number) this.first[i] = 0; }
}

// Numbers that describe a course at each stored year.
export const describe = (s, river) => ({
  length: (lengthOf(s.a) + lengthOf(s.b)) / 1000,
  cuts: river.oxbows.filter(o => o.loop && o.t <= s.t).length,
  land: s.land, level: s.level, join: s.join,
});
