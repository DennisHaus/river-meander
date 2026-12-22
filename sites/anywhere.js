// sites/anywhere.js: builds a place from a point in Switzerland and the name of
// a river. Everything comes live from geo.admin.ch.

const API = 'https://api3.geo.admin.ch/rest/services/api';
const RIVERS = 'ch.swisstopo.swisstlm3d-gewaessernetz', FLOW = 'ch.bafu.mittlere-abfluesse', NAMES = 'ch.swisstopo.swissnames3d';
const BED = 'ch.bafu.oekomorphologie-f_abschnitte', AREA = 'ch.bafu.wasser-teileinzugsgebiete_2';
// [half width, half height, cell] in metres
export const EXTENTS = { wide: [6400, 5200, 10], close: [2400, 1920, 2] };

export async function search(text) {
  const r = await fetch(`${API}/SearchServer?type=locations&sr=2056&limit=8&searchText=${encodeURIComponent(text)}`);
  if (!r.ok) throw new Error('search ' + r.status);
  return ((await r.json()).results || []).map(x => ({ label: x.attrs.label.replace(/<[^>]+>/g, ''), e: Math.round(x.attrs.y), n: Math.round(x.attrs.x) }));
}

async function identify(layer, box) {
  const out = [], b = box.join(',');
  for (let off = 0; off < 2000; off += 200) {
    const url = `${API}/MapServer/identify?geometryType=esriGeometryEnvelope&geometry=${b}&imageDisplay=800,800,96&mapExtent=${b}&tolerance=0&sr=2056&geometryFormat=geojson&offset=${off}&layers=all:${layer}`;
    let j = null;
    for (let k = 0; k < 3 && !j; k++) { try { const r = await fetch(url); if (r.ok) j = await r.json(); } catch (e) { /* again */ } if (!j) await new Promise(r => setTimeout(r, 400)); }
    if (!j) throw new Error(layer);
    out.push(...(j.results || []));
    if ((j.results || []).length < 200) break;
  }
  return out;
}

// All features of a layer in the frame, asked for in squares.
async function collect(layer, f, step) {
  const boxes = [], found = new Map();
  for (let e = f[0]; e < f[2]; e += step) for (let n = f[1]; n < f[3]; n += step) boxes.push([e, n, Math.min(f[2], e + step), Math.min(f[3], n + step)]);
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < boxes.length) for (const x of await identify(layer, boxes[i++])) found.set(x.id, x); }));
  return [...found.values()];
}

const lengthOf = l => l.reduce((s, p, i) => i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0, 0);
function simplify(p, t) {
  if (p.length < 3) return p;
  const a = p[0], b = p[p.length - 1], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  let m = 0, k = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = Math.abs(dy * (p[i][0] - a[0]) - dx * (p[i][1] - a[1])) / L; if (d > m) { m = d; k = i; } }
  return m > t ? simplify(p.slice(0, k + 1), t).slice(0, -1).concat(simplify(p.slice(k), t)) : [a, b];
}
// Join pieces that run on from each other (they are drawn downstream).
function join(S) {
  S = S.slice();
  for (let again = true; again;) {
    again = false;
    search: for (let i = 0; i < S.length; i++) for (let j = 0; j < S.length; j++) if (i !== j) {
      const a = S[i][S[i].length - 1], b = S[j][0];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 4) { S[i] = S[i].concat(S[j].slice(1)); S.splice(j, 1); again = true; break search; }
    }
  }
  return S;
}
// The parts of a line inside a box.
function inside(l, x0, x1, y0, y1) {
  const out = [];
  let c = [];
  for (const p of l) { if (p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1) c.push(p); else { if (c.length > 1) out.push(c); c = []; } }
  if (c.length > 1) out.push(c);
  return out;
}

export function frameFor(e, n, extent) {
  const [hw, hh, cell] = EXTENTS[extent] || EXTENTS.wide, s = cell * 4;
  const x = Math.round(e / s) * s, y = Math.round(n / s) * s;
  return { e0: x - hw, e1: x + hw, n0: y - hh, n1: y + hh, cell };
}

// Rivers in the frame, longest first.
export async function rivers(e, n, extent) {
  const f = frameFor(e, n, extent);
  if (f.e0 < 2480000 || f.e1 > 2840000 || f.n0 < 1070000 || f.n1 > 1300000) throw new Error('outside');
  const all = await collect(RIVERS, [f.e0, f.n0, f.e1, f.n1], 2600);
  const origin = [Math.floor(f.e0 / 1e5) * 1e5, Math.floor(f.n0 / 1e5) * 1e5], [E0, N0] = origin;
  const box = [f.e0 - E0, f.e1 - E0, f.n0 - N0, f.n1 - N0], byName = new Map(), rings = [];
  for (const x of all) {
    if (x.geometry.type === 'MultiPolygon') {
      for (const poly of x.geometry.coordinates) { const r = poly[0].map(c => [c[0] - E0, c[1] - N0]), h = r.length >> 1; if (r.length > 8 && lengthOf(r) > 1200) rings.push(simplify(r.slice(0, h + 1), 6).slice(0, -1).concat(simplify(r.slice(h), 6))); }
      continue;
    }
    const name = x.properties.name;
    if (!name) continue;
    if (!byName.has(name)) byName.set(name, []);
    for (const l of x.geometry.coordinates) byName.get(name).push(l.map(c => [c[0] - E0, c[1] - N0]));
  }
  const list = [];
  for (const [name, pieces] of byName) {
    const lines = join(pieces).flatMap(l => inside(l, box[0] + 60, box[1] - 60, box[2] + 60, box[3] - 60)).sort((a, b) => lengthOf(b) - lengthOf(a));
    if (lines.length && lengthOf(lines[0]) > 300) list.push({ name, lines, length: lengthOf(lines[0]) });
  }
  list.sort((a, b) => b.length - a.length);
  return { f, origin, box, list, rings };
}

// How big the river is: surveyed bed width, modelled mean discharge (missing
// for the large rivers) and catchment area, each only where it belongs to the
// river itself and not to a stream beside it.
async function size(local, name, [E0, N0]) {
  const line = local.map(p => [p[0] + E0, p[1] + N0]);
  const near = p => {
    let d = 1e9;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], x = b[0] - a[0], y = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
      d = Math.min(d, Math.hypot(a[0] + t * x - p[0], a[1] + t * y - p[1]));
    }
    return d;
  };
  const along = g => { const p = !g ? [] : g.type === 'MultiLineString' ? g.coordinates.flat() : g.coordinates; return p.length > 1 && p.filter(c => near(c) < 35).length >= .8 * p.length; };
  const spots = [.1, .3, .5, .7, .9].map(k => line[Math.floor(k * (line.length - 1))]);
  const get = (layer, d) => Promise.all(spots.map(p => identify(layer, [p[0] - d, p[1] - d, p[0] + d, p[1] + d]).catch(() => []))).then(r => r.flat());
  const [beds, flows, areas] = await Promise.all([get(BED, 150), get(FLOW, 150), get(AREA, 30)]);
  const w = beds.filter(x => x.properties.gsbreite > 0 && along(x.geometry)).map(x => x.properties.gsbreite).sort((a, b) => a - b);
  const own = n => n && (n === name || name.split(' | ').includes(n));
  return {
    bed: w.length ? w[w.length >> 1] : 0,
    q: Math.max(0, ...flows.filter(x => along(x.geometry)).map(x => x.properties.mqn_jahr || 0)),
    area: Math.max(0, ...areas.filter(x => own(x.properties.gewaessername)).map(x => x.properties.gesamtflaeche || 0)),
  };
}

export async function build(e, n, extent, river) {
  const { f, origin, box, list, rings } = await rivers(e, n, extent), [E0, N0] = origin;
  const it = list.find(r => r.name === river);
  if (!it) throw new Error('river');
  const line = simplify(it.lines[0], 2);
  const { bed, q, area } = await size(it.lines[0], river, origin).catch(err => { console.warn(err); return { bed: 0, q: 0, area: 0 }; });
  const flow = q || .03 * area, guess = 8 * Math.sqrt(flow);
  const width = Math.max(3, Math.min(200, Math.round(bed || guess || 25)));
  const bedload = Math.round((area ? 15 * area : 500 * (flow || 10)) / 100) * 100;     // an estimate: 15 m3 of gravel a year per km2
  let places = [];
  try {
    const seen = new Set();
    for (const x of await collect(NAMES, [f.e0, f.n0, f.e1, f.n1], 6400)) {
      const p = x.properties;
      if (p.objektart !== 'Ort' || seen.has(p.name) || !x.bbox) continue;
      seen.add(p.name);
      const b = x.bbox;
      places.push([p.name, (b[0] + b[2]) / 2 - E0, (b[1] + b[3]) / 2 - N0, 0, (b[2] - b[0]) * (b[3] - b[1])]);
    }
    places = places.sort((a, b) => b[4] - a[4]).slice(0, 16).map(p => p.slice(0, 4));
  } catch (err) { console.warn(err); }
  const title = river.split(' | ')[0], pad = Math.max(400, (box[1] - box[0]) * .05), xs = line.map(p => p[0]), ys = line.map(p => p[1]);
  return {
    id: 'anywhere', river: title, title: `${title}<br>Released`, origin,
    subtitle: `What the ${title} might do without its banks. A place of your choice`,
    frame: { x0: box[0], x1: box[1], y0: box[2], y1: box[3] }, cell: f.cell,
    upper: null, old: null, lake: null, rings,
    lower: { line, q: flow || 10, slope: .005 }, base: [line],
    water: list.filter(r => r.name !== river).slice(0, 40).flatMap(r => r.lines.slice(0, 2)).map(l => simplify(l, 12)),
    defaults: { width, erosion: Math.max(.2, Math.min(2, Math.round(width / 30 * 10) / 10)), downhill: .5, arms: 0, bedload },
    ranges: { width: [Math.max(3, Math.round(width * .4)), Math.max(12, Math.round(width * 2.5)), 1], erosion: [.1, Math.max(3, Math.min(6, width / 10)), .1], bedload: [0, Math.max(5000, bedload * 5), 100] },
    views: [['River', [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad]], ['Whole', [box[0], box[1], box[2], box[3]]]],
    minor: places.slice(8).map(p => p[0]), major: places.slice(0, 4).map(p => p[0]), places,
    note: bed ? `Today the river bed is ${width} m wide here (FOEN survey, median of the sections). Set it wider if the river was narrowed.`
      : flow ? `The width of ${width} m is estimated from a mean discharge of about ${flow < 10 ? flow.toFixed(1) : Math.round(flow)} m³/s (${q ? 'FOEN model' : 'from the catchment area'}).`
        : 'No data on the size of this river. Set the channel width yourself.',
  };
}
