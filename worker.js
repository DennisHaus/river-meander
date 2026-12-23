// worker.js: calculates whole courses, one after the other, for the
// likelihood map. Each has its own banks, and its width and erosion are drawn
// at random around the chosen values, because nobody knows them exactly.

import { River, Visits, describe, LAST_YEAR, STEP_YEARS } from './sim.js';
import { Past } from './past.js';
import { makeField } from './field.js';

function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

onmessage = ({ data: m }) => {
  const site = m.site;
  const field = makeField(m.field);
  for (const seed of m.seeds) {
    const r = random(seed * 7919), spread = k => Math.pow(k, 2 * r() - 1);
    const river = new (m.past ? Past : River)(site, field, { ...m.params, width: m.params.width * spread(1.25), erosion: m.params.erosion * spread(1.8), sediment: m.params.sediment * spread(1.4), bedload: m.params.bedload * spread(1.4) }, seed, m.ground);
    river.setHeld(false, 0);
    river.advanceTo(LAST_YEAR);
    const v = new Visits(site, m.field.cell), n = LAST_YEAR / STEP_YEARS + 1, area = new Float32Array(n);
    const rows = [];
    river.states.forEach((s, i) => { const k = m.past && s.held ? 0 : v.mark(s, i + 1); area[i] = i ? area[i - 1] + k : 0; const d = describe(s, river); rows.push([d.length, d.cuts, area[i], d.land, d.level, d.join ? 1 : 0, d.arms]); });
    postMessage({ job: m.job, first: v.first, stats: Float32Array.from(rows.flat()) }, [v.first.buffer]);
  }
};
