// past.js: possible courses of a river before our time.
//
// The river starts long before the first year shown and moves forwards, by the
// same rules as in the future: bends grow, wander and cut themselves off. What
// nobody knows is how strong its banks were. In the last 150 years before the
// old map they are chosen so that the river arrives at the bed on that map:
// movement away from it fades out, and floods cut the loops that lead away from
// it. Where no old bed is known the river is left alone. From the year of the map the river lies where it lies today.
//
// The ground stays as it is today, because its older shape is not known.

import { River, STEP_YEARS, LAST_YEAR, resample, lengthOf, flat, pairs, split, weave } from './sim.js';
import { Near } from './ground.js';

export const NOW = 2026, FIRST = NOW - LAST_YEAR;
const STEER = 150;                // years in which the river is led to the old map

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
  const own = site.past, P = { year: NOW, lower: site.lower.line, upper: site.upper ? site.upper.line : null, join: false, rise: 0, open: own && own.open || null, note: 'No old course is entered for this river. The past leads to today’s course. Trace the river on an old map to start from there.', ...own };
  if (own && own.old) {
    const up = site.upper.line, f = own.old[0];
    let k = 0, best = Infinity;
    up.forEach((p, i) => { const d = Math.hypot(p[0] - f[0], p[1] - f[1]); if (d < best) { best = d; k = i; } });
    P.upper = up.slice(0, Math.max(2, k)).concat(own.old); P.join = true;
  }
  if (traced && traced.pts.length > 1) {
    const b = splice(P.lower, traced.pts), a = P.upper ? splice(P.upper, traced.pts) : null;
    if (a && a.far < b.far) P.upper = a.line; else P.lower = b.line;
    P.year = traced.year;
    // A line drawn along the unknown stretch makes it known.
    if (P.open) { const m = [(P.open[0][0] + P.open[1][0]) / 2, (P.open[0][1] + P.open[1][1]) / 2], r = Math.hypot(P.open[0][0] - m[0], P.open[0][1] - m[1]) * .6; if (traced.pts.some(p => Math.hypot(p[0] - m[0], p[1] - m[1]) < r)) P.open = null; }
    P.note = 'The past leads to the course you traced.';
  }
  return P;
}

// The line of the valley: the course without its bends.
const valleyLine = (line, W) => { let p = resample(line, 3 * W); for (let k = 0; k < 24; k++) p = p.map((q, i) => i && i < p.length - 1 ? [(p[i - 1][0] + 2 * q[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * q[1] + p[i + 1][1]) / 4] : q); return p; };

export class Past extends River {
  reset() {
    const P = this.p.past;
    this.p.rise = 0; this.p.route = 'lake'; this.p.natural = false; this.guide = null;
    super.reset();
    const today = this.states[0], w = this.p.width, wa = w * this.k, two = !!P.upper;
    this.turn = Math.max(0, Math.min(LAST_YEAR, Math.round((P.year - FIRST) / STEP_YEARS) * STEP_YEARS));
    this.events = [{ t: 0, held: false }];
    if (P.year < NOW - 2) this.events.push({ t: this.turn, held: true });
    this.held = false; this.oxbows = [];
    this.today = today; this.p.rise = this.site.lake ? P.rise : 0;
    const s = this.start = Object.assign({}, today, { held: false, dig: null, arms: [], join: P.join, backwater: 0, land: 0, bed: [] });
    this._levels(s); this.level = s.level;
    // Where the river has to arrive.
    let B = split(flat(resample(P.lower, w * .5))), A = split(new Float32Array(0));
    if (two) { const u = P.join ? P.upper.concat([this._nearest(weave(B), P.upper[P.upper.length - 1])]) : P.upper; A = split(flat(resample(u, wa * .5))); }
    [A, B] = this._shore(A, B, P.join);
    this.aim = [two ? weave(A) : null, weave(B)];
    this.aimNear = this.aim.map((p, k) => p && new Near(p, null, 2 * (k ? w : wa)));
    // How well the old bed is known: 1, and 0 along a stretch without any trace of it.
    this.known = this.aim.map((p, k) => {
      const f = p && new Float32Array(p.length / 2).fill(1);
      if (k && P.open) {
        const i = this._at(p, P.open[0]), j = this._at(p, P.open[1]);
        for (let q = Math.min(i, j); q <= Math.max(i, j); q++) f[q] = Math.max(0, 1 - Math.min(q - Math.min(i, j), Math.max(i, j) - q) / 24);
      }
      return f;
    });
    this.valley = this.aim.map((p, k) => p && valleyLine(pairs(p), k ? w : wa));
    this.straight = this.valley.map(v => v && lengthOf(flat(v)));
    const line = k => split(flat(resample(this.valley[k], (k ? w : wa) * .5)));
    let run = { A: two ? line(0) : A, B: line(1), arms: [] };
    // Long enough before the first year for the bends to be grown up.
    const spin = !this.data ? 0 : Math.round(Math.max(300, Math.min(1500, 20 * w / this.p.erosion)) / STEP_YEARS) * STEP_YEARS;
    this._beds(s, run);
    for (let t = -spin + STEP_YEARS; t <= 0; t += STEP_YEARS) { run = this._move(run, t); this._beds(s, run); }
    this.run = run;
    this.states[0] = this._state(run, 0);
  }
  _at(p, [x, y]) { let k = 0, b = Infinity; for (let i = 0; i < p.length; i += 2) { const d = Math.hypot(p[i] - x, p[i + 1] - y); if (d < b) { b = d; k = i / 2; } } return k; }
  setHeld() { /* the past has no switch */ }
  relevel() { }
  reroute() { }
  truncate() { }

  _state({ A, B, arms }, t) {
    const s = Object.assign({}, this.start, { t, a: weave(A), b: weave(B), width: this.p.width, arms, bandA: null, bandB: null, fresh: undefined });
    this._beds(s, { A, B });
    return s;
  }
  _advance() {
    const t = this.last.t + STEP_YEARS;
    if (t >= this.turn && this.events.length > 1) {
      this.states.push(Object.assign({}, this.today, { t, held: true, dig: null, bed: [], bandA: null, bandB: null, fresh: undefined }));
      return;
    }
    this.run = this._move(this.run, t);
    this.states.push(this._state(this.run, t));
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
  _beds(s, { A, B }) {
    if (!this.ground) return;
    const read = (R, k) => Float32Array.from(R.x, (x, i) => this._bed(x, R.y[i], k));
    s.za = A.x.length ? read(A, 0) : new Float32Array(0); s.zb = read(B, 1);
    s.a = weave(A); s.b = weave(B);
    this.beds = [A.x.length ? new Near(s.a, s.za, this.p.width * this.k) : null, new Near(s.b, s.zb, this.p.width)];
  }

  // Five years forwards.
  _move({ A, B, arms }, t) {
    const w = this.p.width, wa = w * this.k, two = A.x.length > 0, g = Math.max(0, Math.min(1, 1 - (this.turn - t) / STEER)), cuts = this.oxbows.length;
    this.look = this.beds[1];
    for (const [k, W, salt] of [[1, w, 0], [0, wa, 50]]) {
      if (!k && !two) continue;
      let R = k ? B : A;
      const aim = this.aimNear[k], p = this.aim[k], known = this.known[k], E = this.p.erosion, other = two ? this.beds[1 - k] : null;
      // The strength of the banks, chosen so that the river comes to the map.
      this.guide = (v, x, y, nx, ny) => {
        if (other && !k && other.find(x, y, 1) >= 0 && other.d < 2 * W) return v * .2;
        if (!g) return v;
        const i = aim.find(x, y, 14);
        if (i < 0) return v;
        const G = g * known[i];
        const off = (p[2 * i] - x) * nx + (p[2 * i + 1] - y) * ny;
        return v * (v * off > 0 ? 1 + .5 * G : 1 - G) + E * 2.2 * G * Math.tanh(off / (1.5 * W));
      };
      for (let q = 0; q < STEP_YEARS; q++) R = this._cutoffs(this._respace(this._migrate(R, W, t + q, salt, 500, k ? 500 : 250, this.beds[k], this.depth ? this.depth[k] : 0), W), W, t);
      R = this._floods(R, W, t, k, g);
      if (g > .8) R = this._arrive(R, k, W, Math.min(1, STEP_YEARS / Math.max(STEP_YEARS, this.turn - t)));
      if (k) B = R; else A = R;
    }
    this.guide = null;
    if (two && this.start.join) {                     // the upper reach ends on the lower one
      const n = A.x.length, e = this._nearest(weave(B), [A.x[n - 1], A.y[n - 1]]), dx = e[0] - A.x[n - 1], dy = e[1] - A.y[n - 1];
      for (let i = 0; i < Math.min(16, n - 2); i++) { const f = 1 - i / 16; A.x[n - 1 - i] += dx * f * f; A.y[n - 1 - i] += dy * f * f; }
    }
    if (this.p.arms > 0 && g < .7) [B, arms] = this._arms(B, arms, w, t); else arms = [];
    for (let i = cuts; i < this.oxbows.length; i++) if (this.oxbows[i].t <= 0) this.oxbows[i].loop = false;      // before the first year: not counted
    return { A, B, arms };
  }

  // Could water run straight across here in a flood?
  _low(x, y, k) {
    if (this.field.edge(x, y)) return false;
    const c = this._cell(x, y);
    if (c >= 0 && this.bed[c] < this.level) return false;
    const G = this.ground;
    if (!G) return true;
    const q = G.cell(x, y), floor = (this.ref[k] || this.ref[1])(x, y);
    return q >= 0 && !(G.g.walls && G.g.walls[q]) && G.z[q] < floor + 3 * this.depth[k] + 1.5 && G.g.rock[q] < floor + this.depth[k];
  }

  // A flood takes the short way across a loop: when the river has become more
  // winding than it can stay, and, towards the old map, where a loop leads away
  // from the mapped bed.
  _floods(R, W, t, k, g) {
    for (let round = 0; round < 3; round++) {
      const X = R.x, Y = R.y, n = X.length, L = lengthOf(weave(R)), long = L > this.straight[k] * this.p.wind, aim = this.aimNear[k];
      if (!long && !g) return R;
      const far = g ? X.map((x, i) => { const q = aim.find(x, Y[i], 14); return q < 0 ? 0 : aim.d * this.known[k][q]; }) : null, wide = W * (long ? 5 : 0) + W * 7 * g;
      let best = Infinity, a = 0, b = 0;
      for (let i = 6; i < n - 20; i += 2) for (let j = i + 14; j < Math.min(n - 6, i + 150); j += 2) {
        const c = Math.hypot(X[i] - X[j], Y[i] - Y[j]), way = (j - i) * W * .5;
        if (c > wide || way < 2.2 * c) continue;
        let score = c / way;
        if (g && !long) { let m = 0; for (let q = i; q <= j; q += 3) m = Math.max(m, far[q]); if (m < W * 1.2 + .8 * Math.max(far[i], far[j])) continue; }
        if (score < best && [.25, .5, .75].every(f => this._low(X[i] + (X[j] - X[i]) * f, Y[i] + (Y[j] - Y[i]) * f, k))) { best = score; a = i; b = j; }
      }
      if (!(best < Infinity)) return R;
      this.oxbows.push({ t, pts: weave({ x: X.slice(a, b + 1), y: Y.slice(a, b + 1) }), width: W, loop: true });
      const m = Math.max(1, Math.round(Math.hypot(X[b] - X[a], Y[b] - Y[a]) / (W * .5))), x = [], y = [];
      for (let q = 1; q < m; q++) { x.push(X[a] + (X[b] - X[a]) * q / m); y.push(Y[a] + (Y[b] - Y[a]) * q / m); }
      R = { x: X.slice(0, a + 1).concat(x, X.slice(b)), y: Y.slice(0, a + 1).concat(y, Y.slice(b)) };
      for (let q = 0; q < 10; q++) for (let i = Math.max(1, a - 6); i < Math.min(R.x.length - 1, a + m + 6); i++) { R.x[i] = (R.x[i - 1] + 2 * R.x[i] + R.x[i + 1]) / 4; R.y[i] = (R.y[i - 1] + 2 * R.y[i] + R.y[i + 1]) / 4; }
    }
    return R;
  }

  // The last stretch to the mapped bed: what the steering has left over.
  _arrive(R, k, W, share) {
    const p = this.aim[k], known = this.known[k], m = p.length / 2, n = R.x.length, chain = (x, y, c) => { const s = new Float64Array(c); for (let i = 1; i < c; i++) s[i] = s[i - 1] + Math.hypot(x(i) - x(i - 1), y(i) - y(i - 1)); return s; };
    const s = chain(i => R.x[i], i => R.y[i], n), q = chain(i => p[2 * i], i => p[2 * i + 1], m), x = [], y = [];
    let gap = 0;
    // Pair the points in order along both lines, each with the nearest one within reach.
    let last = 0;
    for (let i = 0; i < n; i++) {
      const want = s[i] / s[n - 1] * q[m - 1];
      let best = Infinity, at = last;
      for (let j = last; j < m && q[j] < want + 25 * W; j++) { const d = Math.hypot(p[2 * j] - R.x[i], p[2 * j + 1] - R.y[i]) + .15 * Math.abs(q[j] - want); if (d < best) { best = d; at = j; } }
      last = at; gap = Math.max(gap, known[at] * Math.hypot(p[2 * at] - R.x[i], p[2 * at + 1] - R.y[i]));
      const f = share * .8 * known[at];
      x.push(R.x[i] + (p[2 * at] - R.x[i]) * f); y.push(R.y[i] + (p[2 * at + 1] - R.y[i]) * f);
    }
    this.gap = gap / W;
    return this._respace({ x, y }, W);
  }
}
