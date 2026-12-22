// section.js: cuts through the ground, as it was at the start and as it is now.

const COLORS = { was: '#9a9a9a', now: '#ededed', cut: 'rgba(196,98,70,.55)', fill: 'rgba(222,201,161,.62)', rock: '#6d6a78', ground: '#17191b', water: '#8fc1de', old: 'rgba(237,237,237,.22)' };

// Heights along a line from a to b. `at(x, y, which)` gives a height or NaN.
export function sample(a, b, step) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(2, Math.min(900, Math.ceil(L / step) + 1)), pts = [];
  for (let i = 0; i < n; i++) { const t = i / (n - 1); pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  return { L, n, pts };
}

// s: { L, n, was, now, rock, water, steps: [{ year, z }] }
export function areas(s) {
  let cut = 0, fill = 0;
  const d = s.L / (s.n - 1);
  for (let i = 0; i < s.n; i++) { const v = s.now[i] - s.was[i]; if (v < 0) cut -= v * d; else if (v > 0) fill += v * d; }
  return { cut, fill };
}

const nice = v => { const p = Math.pow(10, Math.floor(Math.log10(v))); return [1, 2, 5, 10].find(f => f * p >= v) * p; };

// One description of the drawing for the screen and for SVG: a list of
// polygons, lines and texts.
export function plan(s, W, H) {
  const m = { l: 58, r: 16, t: 12, b: 24 }, w = W - m.l - m.r, h = H - m.t - m.b, out = [];
  let lo = Infinity, hi = -Infinity;
  for (const a of [s.was, s.now, ...s.steps.map(q => q.z)]) for (const v of a) if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi > lo)) { lo -= 1; hi += 1; }
  const pad = Math.max(1, (hi - lo) * .12); lo -= pad; hi += pad * .5;
  // Up to ten times as high as wide. A deep valley is drawn true to scale and
  // cut off at the top, so that the river stays readable.
  const kx = w / s.L, tall = Math.min(10, h / (hi - lo) / kx), over = tall >= 1.5 ? Math.floor(tall * 2) / 2 : 1, ky = kx * over, real = over;
  const mid = tall < 1 ? lo + h / 2 / ky : (lo + hi) / 2, X = i => m.l + s.L * i / (s.n - 1) * kx, Y = z => m.t + h / 2 - (z - mid) * ky;
  const line = a => Array.from(a, (z, i) => [X(i), Y(z)]).filter(p => p[1] === p[1]);
  const top = mid + h / 2 / ky, low = mid - h / 2 / ky, dz = nice((top - low) / 4), dx = nice(s.L / 6);
  out.push({ k: 'area', p: [[m.l, m.t + h], ...line(s.now), [m.l + w, m.t + h]], c: COLORS.ground });
  for (let z = Math.ceil(low / dz) * dz; z <= top; z += dz) { out.push({ k: 'line', p: [[m.l, Y(z)], [m.l + w, Y(z)]], c: 'rgba(255,255,255,.08)', w: 1 }); out.push({ k: 'text', x: m.l - 8, y: Y(z), t: z.toFixed(dz < 1 ? 1 : 0), a: 'right' }); }
  for (let x = 0; x <= s.L + 1; x += dx) out.push({ k: 'text', x: m.l + x * kx, y: m.t + h + 13, t: x ? `${x.toFixed(0)} m` : '0', a: x ? (x * kx > w - 20 ? 'right' : 'center') : 'left' });
  // what went and what came
  for (const [sign, c] of [[-1, COLORS.cut], [1, COLORS.fill]]) {
    let run = null;
    for (let i = 0; i <= s.n; i++) {
      const v = i < s.n ? (s.now[i] - s.was[i]) * sign : 0;
      if (v > .04) { if (!run) run = [Math.max(0, i - 1)]; run[1] = i; } else if (run) { const up = [], down = []; for (let q = run[0]; q <= Math.min(s.n - 1, run[1] + 1); q++) { up.push([X(q), Y(s.was[q])]); down.unshift([X(q), Y(s.now[q])]); } out.push({ k: 'area', p: up.concat(down), c }); run = null; }
    }
  }
  if (s.rock) { let run = []; for (let i = 0; i <= s.n; i++) { const y = i < s.n ? Y(s.rock[i]) : 1e9; if (y < m.t + h && y > m.t - 200) run.push([X(i), y]); else { if (run.length > 1) out.push({ k: 'line', p: run, c: COLORS.rock, w: 1.5, d: [2, 3] }); run = []; } } }
  for (const q of s.steps) out.push({ k: 'line', p: line(q.z), c: COLORS.old, w: 1 });
  let wet = [];
  for (let i = 0; i <= s.n; i++) { const v = i < s.n ? s.water[i] : NaN; if (v === v && v > s.now[i]) wet.push(i); else if (wet.length) { out.push({ k: 'area', p: [...wet.map(q => [X(q), Y(s.water[q])]), ...wet.slice().reverse().map(q => [X(q), Y(s.now[q])])], c: COLORS.water }); wet = []; } }
  out.push({ k: 'line', p: line(s.was), c: COLORS.was, w: 1, d: [5, 4] }, { k: 'line', p: line(s.now), c: COLORS.now, w: 1.75 });
  return { items: out, over: real, x0: m.l, w, box: [m.l, m.t - 6, w, h + 6] };
}

export function draw(g, p, W, H) {
  g.clearRect(0, 0, W, H);
  g.font = '500 11px "Geist Mono", monospace'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  for (const o of p.items) {
    if (o.k === 'text') { g.fillStyle = '#b5b5b5'; g.textAlign = o.a; g.fillText(o.t, o.x, o.y); continue; }
    if (!o.p.length) continue;
    g.save(); g.beginPath(); g.rect(...p.box); g.clip();
    g.beginPath(); o.p.forEach((q, i) => i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]));
    if (o.k === 'area') { g.closePath(); g.fillStyle = o.c; g.fill(); } else { g.strokeStyle = o.c; g.lineWidth = o.w; g.setLineDash(o.d || []); g.stroke(); }
    g.restore();
  }
}

// True to scale in metres, for Rhino or Illustrator: one layer per line.
export function toSvg(s, title) {
  let lo = Infinity, hi = -Infinity;
  for (const a of [s.was, s.now]) for (const v of a) if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  lo = Math.floor(lo - 5); hi = Math.ceil(hi + 5);
  const path = a => 'M' + Array.from(a, (z, i) => z === z ? `${(s.L * i / (s.n - 1)).toFixed(2)} ${(hi - z).toFixed(2)}` : null).filter(Boolean).join('L');
  const layer = (id, d, c, extra = '') => `<g id="${id}"><path d="${d}" fill="none" stroke="${c}" stroke-width=".3"${extra}/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.L.toFixed(2)} ${hi - lo}" width="${s.L.toFixed(2)}mm" height="${hi - lo}mm"><title>${title}. 1 unit is 1 m, top edge ${hi} m a.s.l.</title>`
    + layer('year_0', path(s.was), '#888', ' stroke-dasharray="2 1.5"') + s.steps.map(q => layer('year_' + q.year, path(q.z), '#bbb')).join('') + (s.rock ? layer('rock_estimated', path(s.rock.map(v => Math.max(lo, v))), '#665') : '') + layer('now', path(s.now), '#000') + '</svg>';
}
