// sim.js: a migrating river channel, as a line of points.
//
// The channel is a polyline in metres (Swiss grid LV95, minus an offset). Each
// model year every point moves sideways. How far depends on the curvature at
// that point and on the curvature upstream, because water carries the effect
// of a bend downstream (Howard & Knutson 1984, "Sufficient conditions for
// river meandering", Water Resources Research 20). Very tight bends slow down
// (after Hickin & Nanson 1975). Where two parts of the channel touch, the
// loop between them is cut off and left behind as an oxbow.
//
// The ground is passed in as `field`:
//   field.hold(x, y)   0 = free to erode, 1 = cannot move (steep ground, lakes)
//   field.grad(x, y)   uphill direction of the smoothed ground, [gx, gy]
//
// There is no discharge, sediment or flooding here. Years are model years.

export const STEP_YEARS = 5;      // one stored state every five years

const DEFAULTS = {
  width: 60,        // channel width, m
  erosion: 2.5,     // sideways migration of a well developed bend, m per year
  downhill: 0.5,    // pull towards lower ground
};

// Smooth value noise, 0..1: some banks are softer than others.
function hash(ix, iy, s) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(s, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function noise(x, y, s) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let u = x - ix, v = y - iy;
  u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  const a = hash(ix, iy, s), b = hash(ix + 1, iy, s), c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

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

export class River {
  // line: [[x, y], ...] running downstream. Both ends stay where they are.
  constructor(line, field, params, seed) {
    this.field = field;
    this.seed = seed | 0 || 1;
    this.p = Object.assign({}, DEFAULTS, params);
    this.held = true;                   // the banks
    this.line = line;
    this.reset();
  }

  reset() {
    const pts = resample(this.line, this.spacing);
    this.states = [{ t: 0, held: this.held, width: this.p.width, pts: Float32Array.from(pts.flat()) }];
    this.oxbows = [];
    this.events = [];
  }

  get spacing() { return this.p.width * 0.5; }
  get last() { return this.states[this.states.length - 1]; }

  // Forget everything after year t, so that the river can take another course.
  truncate(t) {
    const k = Math.round(t / STEP_YEARS);
    if (this.states.length > k + 1) this.states.length = k + 1;
    const now = this.last.t;
    this.oxbows = this.oxbows.filter(o => o.t <= now);
    this.events = this.events.filter(e => e.t <= now);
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

  advanceTo(t) { while (this.last.t < t) this._advance(); }

  _advance() {
    const from = this.last, t = from.t + STEP_YEARS;
    let pts = from.pts;
    if (!this.held) {
      let X = [], Y = [];
      for (let i = 0; i < pts.length; i += 2) { X.push(pts[i]); Y.push(pts[i + 1]); }
      for (let k = 0; k < STEP_YEARS; k++) {
        this._migrate(X, Y, from.t + k);
        [X, Y] = this._respace(X, Y);
        [X, Y] = this._cutoffs(X, Y, t);
      }
      pts = new Float32Array(X.length * 2);
      for (let i = 0; i < X.length; i++) { pts[2 * i] = X[i]; pts[2 * i + 1] = Y[i]; }
    }
    this.states.push({ t, held: this.held, width: this.p.width, pts });
  }

  _migrate(X, Y, year) {
    const n = X.length, W = this.p.width, E = this.p.erosion, F = this.field;
    const reach = 1.5 * W;              // how far downstream a bend is felt
    const nx = new Float64Array(n), ny = new Float64Array(n), c = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const ax = X[i] - X[i - 1], ay = Y[i] - Y[i - 1], bx = X[i + 1] - X[i], by = Y[i + 1] - Y[i];
      const la = Math.hypot(ax, ay) || 1e-9, lb = Math.hypot(bx, by) || 1e-9;
      const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      let tx = ax / la + bx / lb, ty = ay / la + by / lb;
      const l = Math.hypot(tx, ty) || 1e-9;
      nx[i] = -ty / l; ny[i] = tx / l;                // left of the flow
      const wc = W * turn / (0.5 * (la + lb));        // width / bend radius
      c[i] = wc / (1 + Math.pow(Math.abs(wc) / 0.5, 2.5));
    }
    let up = 0, s = 0, total = 0;
    for (let i = 1; i < n; i++) total += Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    const mx = new Float64Array(n), my = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const d = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
      s += d;
      const cs = 0.25 * c[i - 1] + 0.5 * c[i] + 0.25 * c[i + 1];
      const keep = Math.exp(-d / reach);
      up = up * keep + cs * (1 - keep);
      // Outward (positive curvature turns left, so outward is to the right).
      let v = -E * 5.5 * (2.1 * up - cs);
      // Banks differ, and the difference shifts slowly over the decades.
      const soft = noise(X[i] / 260, Y[i] / 260, this.seed);
      v *= 0.5 + soft;
      v += E * 0.45 * (noise(s / (2.6 * W), year / 45, this.seed + 7) - 0.5) * 2;
      const g = F.grad(X[i], Y[i]);
      v -= E * this.p.downhill * Math.max(-1, Math.min(1, 30 * (g[0] * nx[i] + g[1] * ny[i])));
      const cap = 3 * E;
      v = Math.max(-cap, Math.min(cap, v));
      // Steep ground and lakes stop it, unless it moves away from them.
      const dir = v > 0 ? 1 : -1;
      const h = F.hold(X[i] + nx[i] * dir * W * 0.6, Y[i] + ny[i] * dir * W * 0.6);
      v *= 1 - h;
      // Lake outlet and mouth stay put.
      const end = Math.min(1, s / 500, Math.max(0, total - s) / 500);
      v *= end * end * (3 - 2 * end);
      mx[i] = nx[i] * v; my[i] = ny[i] * v;
    }
    for (let i = 1; i < n - 1; i++) {
      X[i] += 0.25 * mx[i - 1] + 0.5 * mx[i] + 0.25 * mx[i + 1];
      Y[i] += 0.25 * my[i - 1] + 0.5 * my[i] + 0.25 * my[i + 1];
    }
  }

  // Add points where the line has stretched, drop them where it has bunched
  // up. Moving every point each year would smooth young bends away.
  _respace(X, Y) {
    const d0 = this.spacing, hi = 1.45 * d0, lo = 0.55 * d0, n = X.length;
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
    return [A, B];
  }

  _cutoffs(X, Y, t) {
    const near = 1.15 * this.p.width, gap = Math.ceil(5 * this.p.width / this.spacing);
    for (;;) {
      const grid = new Map(), n = X.length;
      let a = -1, b = -1;
      search: for (let i = 0; i < n; i++) {
        const gx = Math.floor(X[i] / near), gy = Math.floor(Y[i] / near);
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
          const cell = grid.get((gx + u) * 100003 + gy + v);
          if (!cell) continue;
          for (const j of cell) {
            if (i - j > gap && Math.hypot(X[i] - X[j], Y[i] - Y[j]) < near) { a = j; b = i; break search; }
          }
        }
        const key = gx * 100003 + gy, cell = grid.get(key);
        if (cell) cell.push(i); else grid.set(key, [i]);
      }
      if (a < 0) return [X, Y];
      const pts = new Float32Array((b - a + 1) * 2);
      for (let i = a; i <= b; i++) { pts[2 * (i - a)] = X[i]; pts[2 * (i - a) + 1] = Y[i]; }
      if (b - a > 14) this.oxbows.push({ t, pts, width: this.p.width });   // smaller ones silt up at once
      X = X.slice(0, a + 1).concat(X.slice(b));
      Y = Y.slice(0, a + 1).concat(Y.slice(b));
      for (let k = 0; k < 4; k++) for (let i = Math.max(1, a - 4); i < Math.min(X.length - 1, a + 6); i++) {
        X[i] = 0.25 * X[i - 1] + 0.5 * X[i] + 0.25 * X[i + 1];
        Y[i] = 0.25 * Y[i - 1] + 0.5 * Y[i] + 0.25 * Y[i + 1];
      }
    }
  }
}
