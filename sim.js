// sim.js: a river of one or two reaches, side arms, and a lake with a delta.
//
// Upper reach: into the lake (or past it, straight to the lower reach).
// Lower reach: from the lake downstream. A site without a lake has only this.
//
// Each reach is a line of points in metres (Swiss grid LV95, minus an offset).
// Every model year each point moves sideways. How far depends on the curvature
// at that point and upstream of it (Howard & Knutson 1984). Very tight bends
// slow down (after Hickin & Nanson 1975). Where a channel touches itself, the
// loop is cut off. Where the upper reach touches the lower one, it breaks
// through and no longer flows through the lake.
//
// The upper reach builds a delta into the lake. Mouth and outlet follow the
// shoreline when the lake rises or falls.
//
// Side arms split off the lower reach, live for some decades, and either die
// or take over the whole river.
//
// The terrain (ground.js) decides how far a bank can move, and changes with it.
//
// Years are model years.

import { noise, patchSize } from './field.js';
import { Ground, Near, REPOSE } from './ground.js';

export const STEP_YEARS = 5;      // one stored state every five years
export const LAST_YEAR = 1000;

const DEFAULTS = {
  width: 60,            // lower reach, m
  erosion: 2,           // sideways movement of a fast bend, m a year
  downhill: 0.5,        // pull towards lower ground
  bedload: 0,           // gravel the river can move, m3 a year
  arms: 0,              // side arms the lower reach tries to keep
  sediment: 0,          // brought into the lake, m3 a year
  rise: 0,              // lake level above its present mean, m
  natural: false,       // does the level swing by itself?
  wind: 1.8,            // past only: how winding the river may get, length against valley
  route: 'lake',        // or 'old': the bed before the correction
};
const WET = 0.15;       // m of water that count as lake

// Width follows the square root of the discharge.
export const upperShare = site => site.upper ? Math.sqrt(site.upper.q / site.lower.q) : 0;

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
export const flat = l => Float32Array.from(l.flat());
export const pairs = p => { const l = []; for (let i = 0; i < p.length; i += 2) l.push([p[i], p[i + 1]]); return l; };

const NONE = new Float32Array(0);

// Make a profile fall downstream without gaining or losing height overall:
// neighbours that rise are averaged.
function falling(z) {
  const v = [], n = [];
  for (let i = 0; i < z.length; i++) {
    let a = z[i], k = 1;
    while (v.length && v[v.length - 1] < a) { const b = v.pop(), m = n.pop(); a = (a * k + b * m) / (k + m); k += m; }
    v.push(a); n.push(k);
  }
  for (let j = 0, i = 0; j < v.length; j++) for (let k = 0; k < n[j]; k++) z[i++] = v[j];
  return z;
}

// Height of the valley floor along a line, spread over the whole map: every
// place takes the height of the nearest points of the line.
function valley(p, z, f) {
  const c = Math.max(40, (f.x1 - f.x0) / 200), w = Math.ceil((f.x1 - f.x0) / c) + 1, h = Math.ceil((f.y1 - f.y0) / c) + 1, g = new Float32Array(w * h), step = Math.max(1, Math.floor(p.length / 1200)) * 2;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = f.x0 + i * c, y = f.y1 - j * c;
    let a = 0, b = 0;
    for (let k = 0; k < p.length; k += step) { const d = (p[k] - x) ** 2 + (p[k + 1] - y) ** 2 + 400, q = 1 / (d * d * d); a += q * z[k / 2]; b += q; }
    g[j * w + i] = a / b;
  }
  return (x, y) => {
    const u = Math.max(0, Math.min(w - 1.001, (x - f.x0) / c)), v = Math.max(0, Math.min(h - 1.001, (f.y1 - y) / c)), i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * w + i;
    return (g[k] * (1 - a) + g[k + 1] * a) * (1 - b) + (g[k + w] * (1 - a) + g[k + w + 1] * a) * b;
  };
}

export class River {
  constructor(site, field, params, seed, ground) {
    this.site = site;
    this.p = Object.assign({}, DEFAULTS, site.defaults, site.lake ? { sediment: site.lake.sediment } : null, params);
    this.k = upperShare(site);
    this.patch = patchSize(site);
    this.seed = seed | 0 || 1;
    this.held = true;                   // the banks
    this.setField(field, ground);
  }

  // ground: the data for Ground, or nothing for a flat plain
  setField(field, ground) { this.field = field; this.data = ground || null; this._lakeBed(); this.reset(); }

  // Bankfull depth of a channel (Manning, at eight times the mean discharge).
  _depth(q, W, slope) { return Math.max(.4, Math.min(6, Math.pow(8 * q / W * .035 / Math.sqrt(Math.max(.0003, slope)), .6))); }

  // Water that the channel does not cut into.
  _skip(x, y) { const c = this._cell(x, y); return this.field.isLake(x, y) || (c >= 0 && this.wasLake[c] > 0); }

  // Bed heights along a line read from the terrain: the lowest ground across
  // the channel, never rising downstream.
  _read(p, W) {
    const n = p.length / 2, z = new Float32Array(n);
    let low = Infinity;
    for (let i = 0; i < n; i++) { const v = this.ground.low(p[2 * i], p[2 * i + 1], W * .5); if (v < low) low = v; z[i] = low; }
    for (let k = 0; k < 3; k++) for (let i = 1; i < n - 1; i++) z[i] = .25 * z[i - 1] + .5 * z[i] + .25 * z[i + 1];
    return z;
  }
  _slope(p, z) { return Math.max(0, z[0] - z[z.length - 1]) / Math.max(1, lengthOf(p)); }

  _startGround(s) {
    this.ground = null;
    if (!this.data) return;
    const S = this.site, G = this.ground = new Ground(this.data), w = s.width, wa = w * this.k;
    s.zb = this._read(s.b, w); s.za = s.a.length ? this._read(s.a, wa) : NONE;
    this.slope = [s.a.length ? this._slope(s.a, s.za) : 0, this._slope(s.b, s.zb)];
    this.depth = [s.a.length ? this._depth(S.upper.q, wa, this.slope[0]) : 0, this._depth(S.lower.q, w, this.slope[1])];
    // The scan shows the water; the bed lies a little lower.
    for (const [z, d] of [[s.za, this.depth[0]], [s.zb, this.depth[1]]]) for (let i = 0; i < z.length; i++) z[i] -= .3 * d;
    // The profile the bed tends to: the smoothed one of today, or of the river
    // before new ground came down on it.
    const smooth = (p, z) => { const o = z.slice(), r = Math.max(3, Math.round(z.length * .06)); for (let k = 0; k < 2; k++) { const q = o.slice(); for (let i = 0; i < o.length; i++) { const m = Math.min(r, i, o.length - 1 - i); let t = 0; for (let j = i - m; j <= i + m; j++) t += q[j]; o[i] = t / (2 * m + 1); } } return valley(p, o, S.frame); };
    this.ref = [s.a.length ? smooth(s.a, s.za) : null, smooth(s.b, s.zb)];
    if (this.data.before) {
      const f = this.data.before, near = new Near(f.p, f.z, 60), z = s.zb.slice();
      for (let i = 0; i < z.length; i++) { const k = near.find(s.b[2 * i], s.b[2 * i + 1], 5); if (k >= 0 && near.d < 260) z[i] = Math.min(z[i], f.z[k]); }
      this.ref[1] = smooth(s.b, falling(z));
    }
    G.carve(this._lines(s), 0, (x, y) => this._skip(x, y));
    G.start = G.z.slice();
  }
  _lines(s) {
    const L = [{ p: s.b, z: s.zb, width: s.width, depth: this.depth[1] }];
    if (s.a.length) L.push({ p: s.a, z: s.za, width: s.width * this.k, depth: this.depth[0] });
    if (s.arms.length) { const near = new Near(s.b, s.zb, s.width * 2); for (const m of s.arms) { const z = new Float32Array(m.pts.length / 2); for (let i = 0; i < z.length; i++) { const k = near.find(m.pts[2 * i], m.pts[2 * i + 1], 6); z[i] = (k < 0 ? this.ground.low(m.pts[2 * i], m.pts[2 * i + 1], 5) : s.zb[k]) + .35 * this.depth[1]; } L.push({ p: m.pts, z, width: m.width, depth: .65 * this.depth[1] }); } }
    return L;
  }

  // Bed heights of the moved line. The bed keeps its height, then gravel moves:
  // where the bed bulges above the profile it tends to, it wears down, and
  // hollows fill (diffusion, as in Paola and others 1992). High banks have to
  // be cleared too, which slows the cutting.
  _profile(p, near, ref, W, depth, slope) {
    const G = this.ground, n = p.length / 2, z = new Float32Array(n), base = new Float32Array(n), wide = new Float32Array(n), rock = new Float32Array(n);
    let low = Infinity;
    for (let i = 0; i < n; i++) {
      const x = p[2 * i], y = p[2 * i + 1], k = near.find(x, y, 3);
      let v = k >= 0 && near.d < 3 * W ? near.z[k] : this._skip(x, y) ? low : G.low(x, y, W * .5) - .3 * depth;
      if (!(v < Infinity)) v = G.low(x, y, W * .5);
      low = z[i] = v;
      base[i] = ref ? ref(x, y) : v;
    }
    falling(z);
    if (!ref || !(this.p.bedload > 0) || n < 5) return z;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), tx = p[2 * b] - p[2 * a], ty = p[2 * b + 1] - p[2 * a + 1], l = Math.hypot(tx, ty) || 1;
      let h = 0;
      if (z[i] > base[i]) for (const e of [1, -1]) h += Math.min(40, G.bank(p[2 * i], p[2 * i + 1], -ty / l * e, tx / l * e, z[i], depth, W / 2) - depth);
      wide[i] = 1 + h / (2 * REPOSE * W);
      const q = G.cell(p[2 * i], p[2 * i + 1]);
      rock[i] = q < 0 ? -1e4 : G.g.rock[q];
    }
    const D = this.p.bedload / (Math.max(.0005, slope) * W) * STEP_YEARS, cc = new Float64Array(n), dd = new Float64Array(n);
    dd[0] = z[0] - base[0];
    for (let i = 1; i < n; i++) {
      const e = z[i] - base[i];
      if (i === n - 1) { cc[i] = 0; dd[i] = e; break; }
      const ha = Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]) || 1, hb = Math.hypot(p[2 * i + 2] - p[2 * i], p[2 * i + 3] - p[2 * i + 1]) || 1;
      const k = 2 * D / (wide[i] * (ha + hb)), A = -k / ha, B = -k / hb, m = 1 - A - B - A * cc[i - 1];
      cc[i] = B / m; dd[i] = (e - A * dd[i - 1]) / m;
    }
    const out = new Float32Array(n);
    let e = dd[n - 1];
    out[n - 1] = z[n - 1];
    for (let i = n - 2; i >= 0; i--) { e = dd[i] - cc[i] * e; out[i] = base[i] + e; }
    out[0] = z[0];
    for (let i = 0; i < n; i++) if (out[i] < rock[i]) out[i] = Math.min(z[i], rock[i]);
    return falling(out);
  }

  // The lake and all ground it could flood, on a grid. bed0: height against the
  // mean lake level; for land, the level at which the water gets there. NaN:
  // out of reach.
  _lakeBed() {
    const L = this.site.lake;
    if (!L) { this.bed0 = NONE; this.wasLake = new Uint8Array(0); return; }
    const G = L.grid, D = L.depth, b = this.bed0 = new Float32Array(G.w * G.h), was = this.wasLake = new Uint8Array(G.w * G.h);
    for (let j = 0, c = 0; j < G.h; j++) for (let i = 0; i < G.w; i++, c++) {
      const x = G.x0 + (i + .5) * G.cell, y = G.y1 - (j + .5) * G.cell;
      if (!this.field.isLake(x, y)) { const f = this.field.floodAt(x, y); b[c] = f < L.max + 2 ? Math.max(.2, f) : NaN; continue; }
      const u = Math.max(0, Math.min(D.w - 1.001, (x - D.x) / D.step)), v = Math.max(0, Math.min(D.h - 1.001, (D.y - y) / D.step));
      const p = u | 0, q = v | 0, a = u - p, e = v - q, k = q * D.w + p, d = D.d;
      was[c] = 1;
      b[c] = -Math.max(1.5, (d[k] * (1 - a) + d[k + 1] * a) * (1 - e) + (d[k + D.w] * (1 - a) + d[k + D.w + 1] * a) * e);
    }
  }
  _cell(x, y) {
    const G = this.site.lake && this.site.lake.grid;
    if (!G) return -1;
    const i = Math.floor((x - G.x0) / G.cell), j = Math.floor((G.y1 - y) / G.cell);
    return i < 0 || j < 0 || i >= G.w || j >= G.h ? -1 : j * G.w + i;
  }
  // 1 water, 0 land the river can cross, -1 neither.
  _wet(x, y) { const c = this._cell(x, y); return c < 0 || this.bed[c] !== this.bed[c] ? -1 : this.bed[c] < this.level - WET ? 1 : 0; }
  // Open water, not just a flooded channel.
  _open(x, y) {
    if (this._wet(x, y) !== 1) return false;
    let n = 0;
    const d = this.site.lake.grid.cell * 1.5;
    for (const [u, v] of [[-d, 0], [d, 0], [0, -d], [0, d], [-d, -d], [d, d], [-d, d], [d, -d]]) if (this._wet(x + u, y + v) === 1) n++;
    return n >= 5;
  }

  reset() {
    const w = this.p.width, S = this.site;
    const b = flat(resample(S.lower.line, w * .5));
    this.length0 = lengthOf(b);
    this.bed = this.bed0.slice();
    this.oxbows = []; this.events = [];
    const s = { t: 0, held: this.held, width: w, b, a: S.upper ? flat(resample(S.upper.line, w * this.k * .5)) : NONE, arms: [], route: 'lake', join: false, bed: [], land: 0, backwater: 0 };
    this._levels(s);
    this._startGround(s);
    this.states = [s];
    if (S.lake) this.relevel(this.p.rise);
    if (this.p.route === 'old' && S.old) this.reroute('old');
  }

  // Lake level of a state: the chosen mean, the backwater of the longer river
  // and, if wanted, slow swings and the highest water of these five years.
  _levels(s) {
    const L = this.site.lake, p = this.p;
    if (!L) { s.level = s.high = 0; return; }
    s.mean = p.rise;
    s.level = p.rise + s.backwater;
    s.high = s.level;
    if (p.natural) {
      const N = L.natural, u = Math.min(.995, Math.max(.02, noise(s.t / STEP_YEARS, 5, this.seed + 91)));
      s.level += N.swing * 2 * (noise(s.t / 22, 8.5, this.seed + 92) - .5);
      s.high = s.level + N.mu + N.beta * (Math.log(STEP_YEARS) - Math.log(-Math.log(u)));
    }
  }

  // Set the lake level in the newest year; mouth and outlet move at once.
  relevel(rise, natural) {
    this.p.rise = rise;
    if (natural !== undefined) this.p.natural = natural;
    const s = Object.assign({}, this.last);
    this._levels(s);
    this.level = s.level;
    // Always from the lines as they were before any shoreline cut them, so that
    // moving the lake to and fro leaves no traces.
    s.raw = s.raw || { a: s.a, b: s.b, join: s.join };
    let A = split(s.raw.a), B = split(s.raw.b);
    s.join = s.raw.join;
    [A, B] = this._shore(A, B, s.join);
    if (this.states.length > 1 && A.x.length) [A, s.join] = this._breakthrough(A, B, s.width * this.k, s.width, s.join, s.t, true);
    s.a = weave(A); s.b = weave(B); s.land = this._land();
    this._refit(s, this.last);
    this.states[this.states.length - 1] = s;
  }

  // Mouth and outlet follow the shoreline.
  _shore(A, B, join) {
    if (!this.site.lake) return [A, B];
    if (!join && A.x.length) {
      for (let i = 5; i < A.x.length - 2; i++) if (this._open(A.x[i], A.y[i]) && this._open(A.x[i + 1], A.y[i + 1]) && this._open(A.x[i + 2], A.y[i + 2])) {
        A = { x: A.x.slice(0, i + 2), y: A.y.slice(0, i + 2) };
        break;
      }
      const line = this._toWater(A.x.map((x, i) => [x, A.y[i]]));
      A = { x: line.map(p => p[0]), y: line.map(p => p[1]) };
    }
    let last = 0;
    for (let i = 0; i < B.x.length - 20 && i - last < 12; i++) if (this._open(B.x[i], B.y[i])) last = i;
    if (last > 1) B = { x: B.x.slice(last), y: B.y.slice(last) };
    else {
      const line = this._toWater(B.x.map((x, i) => [x, B.y[i]]).reverse()).reverse();
      B = { x: line.map(p => p[0]), y: line.map(p => p[1]) };
    }
    return [A, B];
  }
  _land() {
    const G = this.site.lake && this.site.lake.grid;
    if (!G) return 0;
    let n = 0;
    for (let i = 0; i < this.bed.length; i++) if (this.wasLake[i] && this.bed[i] >= this.level - WET) n++;
    return n * G.cell * G.cell / 1e6;
  }

  get last() { return this.states[this.states.length - 1]; }

  // Forget everything after year t, so that the river can take another course.
  truncate(t) {
    const k = Math.round(t / STEP_YEARS);
    if (this.states.length > k + 1) {
      this.states.length = k + 1;
      this.bed = this.bedAt(k);
      if (this.ground) { this.ground.rewind(this.states.map(s => s.dig), k); this.ground.settle(this._lines(this.last), k, (x, y) => this._skip(x, y)); }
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

  // Lead the upper reach into the lake or into its old bed. The newest state
  // is replaced, so the change shows in the same year.
  reroute(route) {
    const s = this.last, a = pairs(s.a), old = this.site.old.line, up = this.site.upper.line, fork = old[0], wa = s.width * this.k;
    let k = 0, best = Infinity;
    a.forEach((p, i) => { const d = Math.hypot(p[0] - fork[0], p[1] - fork[1]); if (d < best) { best = d; k = i; } });
    let line, join = false;
    this.level = s.level;
    if (route === 'old') {
      line = a.slice(0, Math.max(2, k - 2)).concat(old.slice(1));
      line.push(this._nearest(s.b, line[line.length - 1])); join = true;
    } else {
      let f = 0; best = Infinity;
      up.forEach((p, i) => { const d = Math.hypot(p[0] - fork[0], p[1] - fork[1]); if (d < best) { best = d; f = i; } });
      line = a.slice(0, Math.max(2, k - 2)).concat(up.slice(f + 1));
    }
    this.p.route = route;
    const raw = { a: flat(resample(line, wa * .5)), b: s.raw ? s.raw.b : s.b, join };
    const [A, B] = this._shore(split(raw.a), split(raw.b), join);
    const next = Object.assign({}, s, { a: weave(A), b: weave(B), raw, route, join });
    this._refit(next, s);
    this.states[this.states.length - 1] = next;
  }

  // Bed heights for lines that were cut or led elsewhere within the same year.
  _refit(s, from) {
    if (!this.ground) return;
    const w = s.width, wa = w * this.k, keep = this.p.bedload;
    this.p.bedload = 0;
    const zb = this._profile(s.b, new Near(from.b, from.zb, w), null, w, this.depth[1], this.slope[1]);
    s.za = s.a.length ? this._profile(s.a, new Near(from.a, from.za, wa), null, wa, this.depth[0], this.slope[0]) : NONE;
    s.zb = zb;
    this.p.bedload = keep;
  }

  _nearest(b, p) {
    let best = Infinity, e = p;
    for (let i = 0; i < b.length; i += 2) { const d = Math.hypot(b[i] - p[0], b[i + 1] - p[1]); if (d < best) { best = d; e = [b[i], b[i + 1]]; } }
    return e;
  }

  advanceTo(t) { while (this.last.t < t) this._advance(); }

  _advance() {
    const from = this.last, t = from.t + STEP_YEARS, w = this.p.width, wa = w * this.k, two = from.a.length > 0;
    let A = split(from.a), B = split(from.b), join = from.join, arms = from.arms;
    this.level = from.level;
    let la = null, lb = null;
    if (this.ground) {
      const S = this.site;
      this.depth = [two ? this._depth(S.upper.q, wa, this.slope[0]) : 0, this._depth(S.lower.q, w, this.slope[1])];
      lb = new Near(from.b, from.zb, w); la = two ? new Near(from.a, from.za, wa) : null;
    }
    this.look = lb;
    if (!this.held) {
      for (let k = 0; k < STEP_YEARS; k++) {
        const year = from.t + k;
        B = this._cutoffs(this._respace(this._migrate(B, w, year, 0, 500, 500, lb, this.ground ? this.depth[1] : 0), w), w, t);
        if (two) A = this._cutoffs(this._respace(this._migrate(A, wa, year, 50, 400, join ? 250 : 120, la, this.ground ? this.depth[0] : 0), wa), wa, t);
      }
      if (two) [A, join] = this._breakthrough(A, B, wa, w, join, t);
      if (this.p.arms > 0 || arms.length) [B, arms] = this._arms(B, arms, w, t);
    } else if (this.p.arms > 0 && arms.length) arms = [];
    const s = { t, held: this.held, width: w, arms, route: from.route, join, bed: [] };
    // A longer river falls less steeply, runs deeper and backs up the lake
    // (Manning, wide channel).
    const L = this.site.lower, depth = Math.pow((L.q / w) * 0.035 / Math.sqrt(L.slope), 0.6);
    s.backwater = this.site.lake ? Math.max(0, depth * (Math.pow(lengthOf(weave(B)) / this.length0, 0.3) - 1)) : 0;
    this._levels(s);
    this.level = s.level;
    if (this.site.lake) {
      s.raw = { a: weave(A), b: weave(B), join };
      [A, B] = this._shore(A, B, join);
      if (!join && this.p.sediment > 0) {
        s.bed = this._deposit(A, B, t);
        [A, B] = this._shore(A, B, join);
      }
    }
    s.a = weave(A); s.b = weave(B); s.land = this._land();
    s.cut = from.cut || 0; s.fill = from.fill || 0;
    if (this.ground) {
      if (this.held) { this._refit(s, from); s.dig = null; }
      else {
        s.zb = this._profile(s.b, lb, this.ref[1], w, this.depth[1], this.slope[1]);
        s.za = two ? this._profile(s.a, la, from.route === 'old' ? null : this.ref[0], wa, this.depth[0], this.slope[0]) : NONE;
        s.dig = this.ground.carve(this._lines(s), this.states.length, (x, y) => this._skip(x, y), this.seed + 77);
        s.cut += s.dig.cut; s.fill += s.dig.fill;
      }
    }
    this.states.push(s);
  }

  // Could a side arm run here? Only over ground little higher than the river.
  _hold(x, y) {
    const c = this._cell(x, y), G = this.ground;
    if (c >= 0 && this.wasLake[c]) return this.bed[c] >= this.level - WET ? 0 : 1;
    if (c >= 0 && this.bed[c] < this.level - WET) return 1;
    if (!G) return this.field.hold(x, y);
    if (this.field.edge(x, y) || G.wall(x, y)) return 1;
    const q = G.cell(x, y), k = this.look.find(x, y, 10);
    return q < 0 || k < 0 || G.z[q] > this.look.z[k] + 1.7 * this.depth[1] + .3 ? 1 : 0;
  }

  // How easily the bank on this side moves back, 0..1.
  _give(x, y, ux, uy, W, bed, depth) {
    const r = W * .6, px = x + ux * r, py = y + uy * r, c = this._cell(px, py);
    if (c >= 0 && this.wasLake[c]) return this.bed[c] >= this.level - WET && !(this.ground && this.ground.wall(px, py)) ? 1 : 0;   // new land is soft
    if (c >= 0 && this.bed[c] < this.level - WET) return 0;                          // open water holds the channel's line
    if (this.field.edge(px, py)) return 0;
    return this.ground ? this.ground.give(x, y, ux, uy, bed, depth, W / 2) : 1 - this.field.hold(px, py);
  }

  _migrate(R, W, year, salt, lockIn, lockOut, near, depth) {
    const X = R.x, Y = R.y, n = X.length, E = this.p.erosion / 1.3, F = this.field;
    lockIn = Math.min(lockIn, 8 * W); lockOut = Math.min(lockOut, 8 * W);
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
    const mx = new Float64Array(n), my = new Float64Array(n), left = new Float64Array(n), right = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const d = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
      s += d;
      const cs = 0.25 * c[i - 1] + 0.5 * c[i] + 0.25 * c[i + 1];
      const keep = Math.exp(-d / reach);
      up = up * keep + cs * (1 - keep);
      // Outward (positive curvature turns left, so outward is to the right).
      let v = -E * 5.5 * (2.1 * up - cs);
      // Banks differ in strength from place to place ...
      v *= 0.5 + noise(X[i] / this.patch, Y[i] / this.patch, this.seed);
      // ... and small disturbances shift slowly over the decades.
      v += E * 0.45 * (noise(s / (2.6 * W), year / 45, this.seed + 7 + salt) - 0.5) * 2;
      const g = F.grad(X[i], Y[i]);
      v -= E * this.p.downhill * Math.max(-1, Math.min(1, 30 * (g[0] * nx[i] + g[1] * ny[i])));
      if (this.guide) v = this.guide(v, X[i], Y[i], nx[i], ny[i]);
      v = Math.max(-3 * E, Math.min(3 * E, v));
      const at = near ? near.find(X[i], Y[i], 4) : -1, bed = at < 0 ? 0 : near.z[at];
      left[i] = this._give(X[i], Y[i], nx[i], ny[i], W, bed, depth);
      right[i] = this._give(X[i], Y[i], -nx[i], -ny[i], W, bed, depth);
      v *= v > 0 ? left[i] : right[i];
      const end = Math.min(1, s / lockIn, Math.max(0, total - s) / lockOut);
      v *= end * end * (3 - 2 * end);
      mx[i] = nx[i] * v; my[i] = ny[i] * v;
    }
    for (let i = 1; i < n - 1; i++) {
      const ux = 0.25 * mx[i - 1] + 0.5 * mx[i] + 0.25 * mx[i + 1], uy = 0.25 * my[i - 1] + 0.5 * my[i] + 0.25 * my[i + 1];
      // Neighbours may drag a point along, but not into a bank that holds.
      const v = ux * nx[i] + uy * ny[i], most = 3 * E * (v > 0 ? left[i] : right[i]), k = Math.abs(v) > most ? most / Math.abs(v) : 1;
      X[i] += ux * k; Y[i] += uy * k;
    }
    // Undo kinks, which form where the river is pressed against firm ground.
    for (let i = 1; i < n - 1; i++) {
      const ax = X[i] - X[i - 1], ay = Y[i] - Y[i - 1], bx = X[i + 1] - X[i], by = Y[i + 1] - Y[i];
      if (Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) > 0.9 && (ax * by - ay * bx > 0 ? left[i] : right[i]) > .02) { X[i] = 0.5 * X[i] + 0.25 * (X[i - 1] + X[i + 1]); Y[i] = 0.5 * Y[i] + 0.25 * (Y[i - 1] + Y[i + 1]); }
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
          for (const j of cell) if (i - j > gap && Math.hypot(X[i] - X[j], Y[i] - Y[j]) < near && !(this.ground && this.ground.wallBetween(X[i], Y[i], X[j], Y[j]))) { a = j; b = i; break search; }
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
  _breakthrough(A, B, wa, wb, join, t, quiet) {
    const near = .5 * (wa + wb) * 1.1, n = A.x.length, grid = new Map();
    const key = (x, y) => Math.floor(x / near) * 100003 + Math.floor(y / near);
    B.x.forEach((x, i) => { const k = key(x, B.y[i]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
    for (let i = 5; i < n; i++) for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
      const cell = grid.get(key(A.x[i] + u * near, A.y[i] + v * near));
      if (!cell) continue;
      for (const j of cell) if (Math.hypot(A.x[i] - B.x[j], A.y[i] - B.y[j]) < near) {
        if (n - i > 14 && !quiet) this.oxbows.push({ t, pts: weave({ x: A.x.slice(i), y: A.y.slice(i) }), width: wa, loop: false });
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
  _deposit(A, B, t) {
    const L = this.site.lake, G = L.grid, bed = this.bed, level = this.level, want = this.p.sediment * STEP_YEARS;
    // The centre lies a little inland and swings to and fro, as the last few
    // hundred metres of the river spread and shift.
    const n = A.x.length, back = Math.max(1, n - 1 - Math.round(280 / (this.p.width * this.k * .5)));
    const ax = A.x[n - 1] - A.x[back], ay = A.y[n - 1] - A.y[back], al = Math.hypot(ax, ay) || 1;
    const swing = 900 * (noise(t / 70, 3.3, this.seed + 53) - .5);
    const mx = A.x[back] - ay / al * swing, my = A.y[back] + ax / al * swing;
    const cells = [], dist = [], area = G.cell * G.cell;
    for (let j = 0, c = 0; j < G.h; j++) for (let i = 0; i < G.w; i++, c++) {
      if (!(bed[c] < level)) continue;
      const x = G.x0 + (i + .5) * G.cell, y = G.y1 - (j + .5) * G.cell, d = Math.hypot(x - mx, y - my);
      if (d > 2600 || Math.hypot(x - B.x[0], y - B.y[0]) < 350) continue;     // the outlet stays open
      cells.push(c); dist.push(d * (.82 + .36 * noise(x / 320, y / 320, this.seed + 31 + Math.floor(t / 60))));
    }
    // New land stands a little above the lake, so small swings leave it dry.
    const top = (r, k) => level + .4 - Math.max(0, dist[k] - r) * L.foreset;
    const volume = r => { let v = 0; for (let k = 0; k < cells.length; k++) { const d = top(r, k) - bed[cells[k]]; if (d > 0) v += d; } return v * area; };
    let lo = -900, hi = 1600;
    for (let i = 0; i < 12; i++) { const r = (lo + hi) / 2; if (volume(r) > want) hi = r; else lo = r; }
    const out = [];
    for (let k = 0; k < cells.length; k++) { const z = top(lo, k); if (z > bed[cells[k]] + .05) { bed[cells[k]] = z; out.push(cells[k], z); } }
    return out;
  }

  // The shortest way over ground in the lake's reach to open water, if that is
  // more than 600 m off: an even search outward over the grid.
  _way(e) {
    const G = this.site.lake.grid, start = this._cell(e[0], e[1]), limit = this.level - WET;
    if (start < 0) return null;
    const from = new Int32Array(G.w * G.h).fill(-1), queue = [start];
    from[start] = start;
    for (let n = 0; n < queue.length; n++) {
      const c = queue[n], i = c % G.w, j = c / G.w | 0;
      if (this.wasLake[c] && this.bed[c] < limit) {
        const p = [];
        for (let k = c; k !== start; k = from[k]) p.unshift([G.x0 + (k % G.w + .5) * G.cell, G.y1 - ((k / G.w | 0) + .5) * G.cell]);
        if (p.length < 15) return null;
        p.unshift(e);
        for (let r = 0; r < 12; r++) for (let k = 1; k < p.length - 1; k++) p[k] = [.25 * p[k - 1][0] + .5 * p[k][0] + .25 * p[k + 1][0], .25 * p[k - 1][1] + .5 * p[k][1] + .25 * p[k + 1][1]];
        return resample(p, 30).slice(1);
      }
      for (const [u, v] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const x = i + u, y = j + v, d = y * G.w + x;
        if (x < 0 || y < 0 || x >= G.w || y >= G.h || from[d] >= 0 || this.bed[d] !== this.bed[d]) continue;
        from[d] = c; queue.push(d);
      }
    }
    return null;
  }

  // Lead a channel across land until it meets the lake.
  _toWater(line) {
    const step = 30;
    for (let k = 0; k < 160; k++) {
      const n = line.length, e = line[n - 1], q = line[Math.max(0, n - 5)];
      if (this._wet(e[0], e[1]) === 1) break;
      if (k === 0) { const far = this._way(e); if (far) return line.concat(far); }
      const dir = Math.atan2(e[1] - q[1], e[0] - q[0]);
      let best = Infinity, go = null;
      for (let a = -2; a <= 2; a += .2) {
        const ux = Math.cos(dir + a), uy = Math.sin(dir + a);
        for (let r = step; r <= 4500; r += step) {
          const w = this._wet(e[0] + ux * r, e[1] + uy * r);
          if (w === 1) { const cost = r * (1 + .35 * Math.abs(a)); if (cost < best) { best = cost; go = [ux, uy]; } break; }
          if (w === -1 && r > 150) break;                // out of the lake's reach
        }
      }
      if (!go) break;
      line.push([e[0] + go[0] * step, e[1] + go[1] * step]);
    }
    return line;
  }

  // Side arms of the lower reach.
  _arms(B, arms, W, t) {
    const chance = k => noise(t / STEP_YEARS, k, this.seed + 400);
    const near = (x, y) => { let b = Infinity, k = 0; for (let i = 0; i < B.x.length; i++) { const d = (B.x[i] - x) ** 2 + (B.y[i] - y) ** 2; if (d < b) { b = d; k = i; } } return k; };
    const keep = [];
    arms.forEach((m, q) => {
      const p = m.pts, n = p.length / 2;
      const i = near(p[0], p[1]), j = near(p[2 * n - 2], p[2 * n - 1]);
      if (j - i < 6) { this.oxbows.push({ t, pts: p, width: m.width, loop: false }); return; }
      if (t >= m.until) {
        if (chance(200 + q) < .45) {                     // the arm takes the river
          const old = { x: B.x.slice(i, j + 1), y: B.y.slice(i, j + 1) }, a = split(p);
          this.oxbows.push({ t, pts: weave(old), width: W, loop: false });
          B = this._respace({ x: B.x.slice(0, i).concat(a.x, B.x.slice(j + 1)), y: B.y.slice(0, i).concat(a.y, B.y.slice(j + 1)) }, W);
        } else this.oxbows.push({ t, pts: p, width: m.width, loop: false });
        return;
      }
      // The ends stay with the river as it moves.
      const r = p.slice(), k = Math.min(8, n >> 1);
      const d0 = [B.x[i] - p[0], B.y[i] - p[1]], d1 = [B.x[j] - p[2 * n - 2], B.y[j] - p[2 * n - 1]];
      for (let u = 0; u < k; u++) for (const c of [0, 1]) { r[2 * u + c] += d0[c] * (1 - u / k); r[2 * (n - 1 - u) + c] += d1[c] * (1 - u / k); }
      keep.push({ pts: r, width: m.width, until: m.until });
    });
    for (let q = 0; q < 5 && keep.length < Math.round(this.p.arms); q++) {
      const n = B.x.length, span = 18 + Math.floor(chance(10 + q) * 34), i = 12 + Math.floor(chance(20 + q) * (n - span - 24)), j = i + span;
      if (i < 12 || j > n - 12) continue;
      if (keep.some(m => { const a = near(m.pts[0], m.pts[1]), b = near(m.pts[m.pts.length - 2], m.pts[m.pts.length - 1]); return a < j + 4 && b > i - 4; })) continue;
      const cx = B.x[j] - B.x[i], cy = B.y[j] - B.y[i], cl = Math.hypot(cx, cy);
      if (cl < 6 * W) continue;
      const side = chance(30 + q) < .5 ? 1 : -1, high = W * (1.8 + 3.2 * chance(40 + q)), m = Math.max(12, Math.round(cl / (W * .5))), pts = [];
      let ok = true;
      for (let u = 0; u <= m && ok; u++) {
        const f = u / m, along = i + f * span, l = Math.floor(along), g = along - l, l1 = Math.min(j, l + 1);
        const off = side * high * Math.sin(Math.PI * f) * (.8 + .4 * noise(f * 4, q, this.seed + t));
        // Half way between the chord and the river, then to one side.
        const x = .5 * (B.x[i] + cx * f + B.x[l] * (1 - g) + B.x[l1] * g) - cy / cl * off, y = .5 * (B.y[i] + cy * f + B.y[l] * (1 - g) + B.y[l1] * g) + cx / cl * off;
        if (this._hold(x, y) > .4) ok = false;
        pts.push(x, y);
      }
      if (ok) keep.push({ pts: Float32Array.from(pts), width: W * .6, until: t + 20 + Math.round(chance(50 + q) * 50 / STEP_YEARS) * STEP_YEARS });
    }
    return [B, keep];
  }
}

export const split = p => { const x = [], y = []; for (let i = 0; i < p.length; i += 2) { x.push(p[i]); y.push(p[i + 1]); } return { x, y }; };
export const weave = ({ x, y }) => { const p = new Float32Array(x.length * 2); for (let i = 0; i < x.length; i++) { p[2 * i] = x[i]; p[2 * i + 1] = y[i]; } return p; };

// ---- which ground has the river been over? -------------------------------

export class Visits {
  constructor(site, cell) {
    const frame = site.frame;
    this.f = frame; this.cell = cell; this.k = upperShare(site);
    this.w = Math.round((frame.x1 - frame.x0) / cell); this.h = Math.round((frame.y1 - frame.y0) / cell);
    this.first = new Uint8Array(this.w * this.h);     // number of the state that came first, 0 = never
  }
  mark(state, number) {
    let n = this._line(state.b, state.width, number);
    if (state.a.length) n += this._line(state.a, state.width * this.k, number);
    for (const m of state.arms) n += this._line(m.pts, m.width, number);
    return n;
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
  land: s.land, level: s.level, join: s.join, arms: s.arms.length,
});
