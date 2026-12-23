// detail.js: a part of a map on a finer grid. The finer the grid, the smaller
// the part, because the browser has to hold every cell.

export const PARTS = { 2: [4800, 3840], 0.5: [1200, 1000] };      // metres, for each cell size

const inside = (l, f, m) => {
  let best = [], c = [];
  const end = () => { if (len(c) > len(best)) best = c; c = []; };
  for (let i = 0; i < l.length; i++) {
    // Short steps, so that a long straight piece does not jump over the window.
    const p = l[i], q = l[Math.max(0, i - 1)], n = Math.max(1, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 20));
    for (let k = i ? 1 : n; k <= n; k++) { const x = q[0] + (p[0] - q[0]) * k / n, y = q[1] + (p[1] - q[1]) * k / n; if (x > f.x0 + m && x < f.x1 - m && y > f.y0 + m && y < f.y1 - m) c.push([x, y]); else end(); }
  }
  end();
  return best;
};
const len = l => l.reduce((s, p, i) => i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0, 0);

// e, n: the middle of the part in LV95. Returns null where no river runs.
export function detailSite(S, cell, e, n, past) {
  const [w, h] = PARTS[cell], F = S.frame, x = Math.round((Math.max(F.x0, Math.min(F.x1, e - S.origin[0])) - w / 2) / 8) * 8, y = Math.round((Math.max(F.y0, Math.min(F.y1, n - S.origin[1])) - h / 2) / 8) * 8;
  const frame = { x0: x, x1: x + w, y0: y, y1: y + h }, m = 14 * cell, long = lines => lines.filter(Boolean).map(l => inside(l, frame, m)).sort((a, b) => len(b) - len(a))[0] || [];
  const a = S.upper ? inside(S.upper.line, frame, m) : [], b = inside(S.lower.line, frame, m), top = len(a) > len(b), line = top ? a : b;
  if (len(line) < Math.min(w, h) * .4) return null;
  const width = top ? Math.round(S.defaults.width * Math.sqrt(S.upper.q / S.lower.q)) : S.defaults.width;
  const old = past ? long([past.lower, past.upper]) : [];
  const here = l => l.some(p => p[0] > frame.x0 && p[0] < frame.x1 && p[1] > frame.y0 && p[1] < frame.y1);
  const places = S.places.filter(p => here([[p[1], p[2]]]));
  return {
    ...S, frame, cell, whole: S.frame, upper: null, old: null, lake: null, rings: S.rings || (S.lowerLake ? [S.lowerLake] : []), lowerLake: null,
    still: S.lake ? S.lake.surface : null,           // a lake here is water that stays as it is
    lower: { line, q: top ? S.upper.q : S.lower.q, slope: S.lower.slope }, base: [line],
    before: S.before && len(inside(S.before, frame, m)) > 200 ? inside(S.before, frame, m) : null,
    past: S.past && len(old) > 200 ? { year: S.past.year, lower: old, note: S.past.note } : null,
    water: S.water.filter(here), places, minor: [], major: places.map(p => p[0]),
    defaults: { arms: 0, ...S.defaults, width }, ranges: { ...S.ranges, width: [Math.max(3, Math.round(width * .5)), Math.round(width * 2.2), 1] },
    views: [['Whole part', [frame.x0, frame.x1, frame.y0, frame.y1]]],
    note: `${S.note ? S.note + ' ' : ''}This is a part of the map on a ${cell} m grid. The river enters and leaves at the edges, where it is held.`,
  };
}
