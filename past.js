// past.js: possible courses of a river before our time.
//
// From today back to the correction the river lies where it lies today. Then it
// takes the bed that an old map or the ground still shows. Before that nobody
// knows, and the model runs backwards: every bend moves the way it came, so
// bends get smaller and wander upstream, and loops that the river later cut off
// come back. Where those loops lay is drawn at random, on ground low enough to
// have been river. The ground itself stays as it is today.

import { River, STEP_YEARS, resample, lengthOf, flat, pairs, split, weave } from './sim.js';
import { noise } from './field.js';
import { Near } from './ground.js';

export const NOW = 2026;

// Put a traced piece into a line: from the point nearest its start to the one
// nearest its end. The piece may be drawn in either direction.
export function splice(line, piece) {
  const at = p => { let k = 0, b = Infinity; line.forEach((q, i) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < b) { b = d; k = i; } }); return [k, b]; };
  let [i, a] = at(piece[0]), [j, b] = at(piece[piece.length - 1]), p = piece;
  if (i > j) { [i, j] = [j, i]; p = piece.slice().reverse(); }
  return { line: line.slice(0, i).concat(p, line.slice(j + 1)), far: a + b };
}

// Where the past of a place begins: { year, lower, upper, join, rise, note }
export function pastOf(site, traced) {
  const own = site.past, P = { year: NOW, lower: site.lower.line, upper: site.upper ? site.upper.line : null, join: false, rise: 0, note: 'No old course is entered for this river. The past starts from today’s course. Trace the river on an old map to start from there.', ...own };
  if (own && own.old) {
    const up = site.upper.line, f = own.old[0];
    let k = 0, best = Infinity;
    up.forEach((p, i) => { const d = Math.hypot(p[0] - f[0], p[1] - f[1]); if (d < best) { best = d; k = i; } });
    P.upper = up.slice(0, Math.max(2, k)).concat(own.old); P.join = true;
  }
  if (traced && traced.pts.length > 1) {
    const b = splice(P.lower, traced.pts), a = P.upper ? splice(P.upper, traced.pts) : null;
    if (a && a.far < b.far) P.upper = a.line; else P.lower = b.line;
    P.year = traced.year; P.note = 'The past starts from the course you traced.';
  }
  return P;
}

const straighter = (line, W) => { let p = resample(line, 4 * W); for (let k = 0; k < 40; k++) p = p.map((q, i) => i && i < p.length - 1 ? [(p[i - 1][0] + 2 * q[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * q[1] + p[i + 1][1]) / 4] : q); return lengthOf(flat(p)); };

export class Past extends River {
  reset() {
    const P = this.p.past;
    this.p.rise = 0; this.p.route = 'lake'; this.p.natural = false;
    super.reset();
    this.turn = Math.max(0, Math.round((NOW - P.year) / STEP_YEARS) * STEP_YEARS);
    this.events = this.turn ? [{ t: this.turn, held: false }] : [];
    this.held = false; this.drawn = 0;
    if (!this.turn) { this.events = [{ t: 0, held: false }]; this.states[0] = this._old(this.states[0], 0); }
  }
  setHeld() { /* there is nothing to hold in the past */ }
  relevel() { }
  reroute() { }
  truncate() { }
  _random() { this.drawn++; return noise(this.drawn * 1.37, 3.5, this.seed + 400); }

  // The state in the year of the old map.
  _old(from, t) {
    const P = this.p.past, w = this.p.width, wa = w * this.k, two = !!P.upper;
    this.p.rise = this.site.lake ? P.rise : 0;
    const s = Object.assign({}, from, { t, held: false, dig: null, arms: [], join: P.join, bandA: null, bandB: null, fresh: undefined, backwater: 0, land: 0, bed: [] });
    this._levels(s); this.level = s.level;
    let B = split(flat(resample(P.lower, w * .5))), A = split(new Float32Array(0));
    if (two) { const u = P.join ? P.upper.concat([this._nearest(weave(B), P.upper[P.upper.length - 1])]) : P.upper; A = split(flat(resample(u, wa * .5))); }
    [A, B] = this._shore(A, B, P.join);
    s.a = weave(A); s.b = weave(B);
    // How long the river is kept: as long as on the map, or as winding as asked.
    this.goal = [two ? [lengthOf(s.a), straighter(pairs(s.a), wa)] : null, [lengthOf(s.b), straighter(pairs(s.b), w)]];
    this._beds(s);
    return s;
  }

  // Bed height the river may have had at a place: a little below the ground
  // there, but not far from the valley floor.
  _bed(x, y, k) {
    const G = this.ground, d = this.depth[k], c = G.g.cell, r = Math.max(c, this.p.width * .2);
    let low = Infinity;
    for (let u = -2; u <= 2; u++) for (let v = -2; v <= 2; v++) { const q = G.cell(x + u * r, y + v * r); if (q >= 0) low = Math.min(low, G.z[q]); }
    const floor = (this.ref[k] || this.ref[1])(x, y);
    return Math.max(floor - 2, Math.min(floor + 2.5 * d, low - .7 * d));
  }
  _beds(s) {
    if (!this.ground) return;
    for (const [n, m, k] of [['a', 'za', 0], ['b', 'zb', 1]]) { const p = s[n], z = s[m] = new Float32Array(p.length / 2); for (let i = 0; i < z.length; i++) z[i] = this._bed(p[2 * i], p[2 * i + 1], k); }
  }

  _advance() {
    const from = this.last, t = from.t + STEP_YEARS;
    if (t < this.turn) { this.states.push(Object.assign({}, from, { t, held: true, dig: null, bed: [], fresh: undefined })); return; }
    if (t === this.turn) { this.states.push(this._old(from, t)); return; }
    const w = this.p.width, wa = w * this.k, two = from.a.length > 0;
    let A = split(from.a), B = split(from.b);
    this.level = from.level;
    const found = this.oxbows.length;
    for (let k = 0; k < STEP_YEARS; k++) {
      B = this._cutoffs(this._respace(this._retreat(B, w, t + k, 0, 1), w), w, t);
      if (two) A = this._cutoffs(this._respace(this._retreat(A, wa, t + k, 50, 0), wa), wa, t);
    }
    this.oxbows.length = found;                      // crossings are only tidied up
    const ramp = Math.min(1, (t - this.turn) / 150);
    B = this._loop(B, A, w, t, 1, ramp); if (two) A = this._loop(A, B, wa, t, 0, ramp);
    if (two && from.join) { const e = this._nearest(weave(B), [A.x[A.x.length - 1], A.y[A.y.length - 1]]), n = A.x.length; for (let i = 0; i < Math.min(8, n - 2); i++) { const g = 1 - i / 8; A.x[n - 1 - i] += (e[0] - A.x[n - 1 - i]) * g * (i ? .25 : 1); A.y[n - 1 - i] += (e[1] - A.y[n - 1 - i]) * g * (i ? .25 : 1); } }
    const s = Object.assign({}, from, { t, held: false, a: weave(A), b: weave(B), width: w, dig: null, arms: [], bed: [], bandA: null, bandB: null, fresh: undefined });
    this._beds(s);
    this.states.push(s);
  }

  // One year back. The same push as forwards, with the other sign. Only bends
  // longer than some river widths take part, because the short ones, which die
  // out forwards, would grow without end backwards.
  _retreat(R, W, year, salt, reach) {
    const X = R.x, Y = R.y, n = X.length, E = this.p.erosion / 1.3, lock = Math.min(500, 8 * W), felt = 1.5 * W;
    if (n < 8) return R;
    const nx = new Float64Array(n), ny = new Float64Array(n);
    let c = new Float64Array(n), total = 0, s = 0, up = 0;
    for (let i = 1; i < n; i++) total += Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    for (let i = 1; i < n - 1; i++) {
      const ax = X[i] - X[i - 1], ay = Y[i] - Y[i - 1], bx = X[i + 1] - X[i], by = Y[i + 1] - Y[i], la = Math.hypot(ax, ay) || 1e-9, lb = Math.hypot(bx, by) || 1e-9;
      const tx = ax / la + bx / lb, ty = ay / la + by / lb, l = Math.hypot(tx, ty) || 1e-9;
      nx[i] = -ty / l; ny[i] = tx / l;
      const wc = W * Math.atan2(ax * by - ay * bx, ax * bx + ay * by) / (.5 * (la + lb));
      c[i] = wc / (1 + Math.pow(Math.abs(wc) / .5, 2.5));
    }
    for (let k = 0; k < 36; k++) { const o = c.slice(); for (let i = 1; i < n - 1; i++) c[i] = .25 * o[i - 1] + .5 * o[i] + .25 * o[i + 1]; }
    const mx = new Float64Array(n), my = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const d = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]), keep = Math.exp(-d / felt);
      s += d; up = up * keep + c[i] * (1 - keep);
      let v = E * 5.5 * (2.1 * up - c[i]) * (.5 + noise(X[i] / this.patch, Y[i] / this.patch, this.seed));
      v += E * .45 * (noise(s / (6 * W), year / 60, this.seed + 7 + salt) - .5) * 2;
      v = Math.max(-3 * E, Math.min(3 * E, v));
      const g = v > 0 ? 1 : -1;
      v *= this._give(X[i], Y[i], g * nx[i], g * ny[i], W, this.ground ? this._bed(X[i], Y[i], reach) : 0, this.depth ? this.depth[reach] : 0);
      const e = Math.min(1, s / lock, Math.max(0, total - s) / lock);
      v *= e * e * (3 - 2 * e);
      mx[i] = nx[i] * v; my[i] = ny[i] * v;
    }
    for (let i = 1; i < n - 1; i++) { X[i] += .25 * mx[i - 1] + .5 * mx[i] + .25 * mx[i + 1]; Y[i] += .25 * my[i - 1] + .5 * my[i] + .25 * my[i + 1]; }
    // A light smoothing keeps the line free of kinks.
    { const x = X.slice(), y = Y.slice(); for (let i = 2; i < n - 2; i++) { X[i] = x[i] + .06 * (x[i - 1] - 2 * x[i] + x[i + 1]); Y[i] = y[i] + .06 * (y[i - 1] - 2 * y[i] + y[i + 1]); } }
    return R;
  }

  // Could the river have been here?
  _low(x, y, k) {
    if (this.field.edge(x, y)) return false;
    const c = this._cell(x, y);
    if (c >= 0 && this.bed[c] < this.level) return false;
    const G = this.ground;
    if (!G) return true;
    const q = G.cell(x, y), floor = (this.ref[k] || this.ref[1])(x, y);
    return q >= 0 && !(G.g.walls && G.g.walls[q]) && G.z[q] < floor + 2 * this.depth[k] + 1 && G.g.rock[q] < floor + .5 * this.depth[k];
  }

  // Bring back a loop that the river has cut off since, when it has become
  // shorter than it is likely to have been.
  _loop(R, other, W, t, k, ramp) {
    const X = R.x, Y = R.y, n = X.length, [first, straight] = this.goal[k], want = first + ramp * (Math.max(first, straight * this.p.wind) - first), L = lengthOf(weave(R));
    if (n < 40 || L > want - 6 * W || this._random() > .5) return R;
    const near = new Near(weave(R), null, 2 * W), by = other.x.length ? new Near(weave(other), null, 2 * W) : null;
    for (let q = 0; q < 24; q++) {
      const i = 14 + Math.floor(this._random() * (n - 32)), j = i + 3, side = this._random() < .5 ? 1 : -1, r = W * (2 + 2.6 * this._random());
      const dx = X[j] - X[i], dy = Y[j] - Y[i], l = Math.hypot(dx, dy) || 1, lean = (this._random() - .5) * .9;
      const ux = dx / l, uy = dy / l, ax = -uy * side, ay = ux * side, nx = ax * Math.cos(lean) + ux * Math.sin(lean), ny = ay * Math.cos(lean) + uy * Math.sin(lean), tx = ux * Math.cos(lean) - ax * Math.sin(lean), ty = uy * Math.cos(lean) - ay * Math.sin(lean);
      const mx = (X[i] + X[j]) / 2, my = (Y[i] + Y[j]) / 2, cx = mx + nx * r * 1.45, cy = my + ny * r * 1.45, m = Math.max(12, Math.round(r * 5.2 / (W * .5)));
      let line = [], ok = true;
      for (let u = 0; u <= m && ok; u++) {
        const f = -2.62 + 5.24 * u / m, x = cx + nx * r * Math.cos(f) + tx * r * Math.sin(f), y = cy + ny * r * Math.cos(f) + ty * r * Math.sin(f);
        if (!this._low(x, y, k)) ok = false;
        const c = near.find(x, y, 1); if (c >= 0 && near.d < 1.5 * W && Math.abs(c - i) > 5) ok = false;
        if (by && by.find(x, y, 1) >= 0 && by.d < 1.5 * W) ok = false;
        line.push([x, y]);
      }
      if (!ok) continue;
      const i0 = i - 5, j0 = j + 5;
      let p = [];
      for (let u = i0; u <= i; u++) p.push([X[u], Y[u]]);
      p = p.concat(line); for (let u = j; u <= j0; u++) p.push([X[u], Y[u]]);
      p = resample(p, W * .5);
      for (let u = 0; u < 14; u++) p = p.map((v, w) => w > 1 && w < p.length - 2 ? [(p[w - 1][0] + 2 * v[0] + p[w + 1][0]) / 4, (p[w - 1][1] + 2 * v[1] + p[w + 1][1]) / 4] : v);
      this.oxbows.push({ t, pts: flat(line), width: W, loop: true });
      return { x: X.slice(0, i0).concat(p.map(v => v[0]), X.slice(j0 + 1)), y: Y.slice(0, i0).concat(p.map(v => v[1]), Y.slice(j0 + 1)) };
    }
    return R;
  }
}
