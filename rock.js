// rock.js: where solid rock lies under the ground.
//
// Loose cover from swissBEDROCK (10 m grid, swisstopo), thinned on steep slopes,
// and for small places the mapped rock and loose ground of GeoCover. swissBEDROCK
// covers the plains and the large valleys; elsewhere it has gaps.

const GEOTIFF = 'https://cdn.jsdelivr.net/npm/geotiff@3.0.5/+esm';
const tile = (e, n) => `https://data.geo.admin.ch/ch.swisstopo.geologie-swissbedrock/geologie-swissbedrock_${e}-${n}/geologie-swissbedrock_${e}-${n}_10_2056.tif`;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

// Thickness of loose ground in metres on a 10 m grid over the box (LV95).
export async function fetchCover([e0, n0, e1, n1]) {
  const { fromUrl } = await import(GEOTIFF);
  const w = Math.ceil((e1 - e0) / 10), h = Math.ceil((n1 - n0) / 10), out = new Float32Array(w * h).fill(NaN), jobs = [];
  for (let e = Math.floor(e0 / 1e4) * 1e4; e < e1; e += 1e4) for (let n = Math.floor(n0 / 1e4) * 1e4; n < n1; n += 1e4) jobs.push([e, n]);
  let good = 0;
  await Promise.all(jobs.map(async ([e, n]) => {
    try {
      const image = await (await fromUrl(tile(e / 1000, n / 1000))).getImage(), b = image.getBoundingBox(), W = image.getWidth(), H = image.getHeight();
      const i0 = Math.max(0, Math.floor((e0 - b[0]) / 10)), i1 = Math.min(W, Math.ceil((e1 - b[0]) / 10)), j0 = Math.max(0, Math.floor((b[3] - n1) / 10)), j1 = Math.min(H, Math.ceil((b[3] - n0) / 10));
      if (i1 <= i0 || j1 <= j0) return;
      const [d] = await image.readRasters({ window: [i0, j0, i1, j1], samples: [1] });       // band 2: thickness
      for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
        const v = d[(j - j0) * (i1 - i0) + i - i0], x = Math.floor((b[0] + (i + .5) * 10 - e0) / 10), y = Math.floor((n1 - b[3] + (j + .5) * 10) / 10);
        if (v >= 0 && v < 2000 && x >= 0 && y >= 0 && x < w && y < h) { out[y * w + x] = v; good++; }
      }
    } catch (err) { console.warn('swissBEDROCK', e, n, err); }
  }));
  if (!good) throw new Error('swissBEDROCK');
  return { w, h, cell: 10, d: out, share: good / out.length };
}

// How easily mapped ground gives way: 0 rock ... 1 gravel. After GeoCover's
// lithology names; the numbers are estimates.
function strength(p) {
  const s = `${p.litho_de || ''} ${p.description_de || ''}`.toLowerCase();
  if (/alluvi|bachschutt|schotter|kies|sand|delta|schwemm|verlandung|seeabl|torf|sumpf/.test(s)) return 1;
  if (/moräne|till/.test(s)) return .4;
  if (/schutt|bergsturz|rutsch|sackung|lawine|blockgletscher|lockergestein|künstlich|ablagerung|lehm|löss/.test(s)) return .6;
  if (/gneis|granit|schiefer|amphibolit|kalk|dolomit|mergel|sandstein|nagelfluh|konglomerat|flysch|migmatit|gestein|fels|tonstein|quarzit|marmor|diorit|porphyr|gips|anhydrit|molasse|serpentin|rauwacke/.test(s)) return 0;
  return .8;
}
export async function fetchGeology([e0, n0, e1, n1]) {
  const boxes = [], found = new Map(), step = 1200;
  for (let e = e0; e < e1; e += step) for (let n = n0; n < n1; n += step) boxes.push([e, n, Math.min(e1, e + step), Math.min(n1, n + step)].join(','));
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < boxes.length) {
      const b = boxes[i++];
      for (let off = 0; off < 2000; off += 200) {
        const r = await fetch(`https://api3.geo.admin.ch/rest/services/api/MapServer/identify?geometryType=esriGeometryEnvelope&geometry=${b}&imageDisplay=800,800,96&mapExtent=${b}&tolerance=0&sr=2056&geometryFormat=geojson&offset=${off}&layers=all:ch.swisstopo.geologie-geocover`);
        if (!r.ok) throw new Error('GeoCover ' + r.status);
        const list = (await r.json()).results || [];
        for (const x of list) if (x.geometry && /Polygon/.test(x.geometry.type)) found.set(x.id, x);
        if (list.length < 200) break;
      }
    }
  }));
  if (!found.size) throw new Error('GeoCover');
  // Areas that only describe a movement lie on top of others: draw them first.
  return [...found.values()].map(x => ({ k: strength(x.properties), over: !x.properties.litho_de || x.properties.litho_de === '-', polys: x.geometry.type === 'Polygon' ? [x.geometry.coordinates] : x.geometry.coordinates })).sort((a, b) => b.over - a.over);
}

// Ground data for the model.
//   z: ground now; before: ground without new deposits on it (or null)
//   cover: from fetchCover or null; geology: from fetchGeology or null
export function groundData(site, C, W, H, z, before, cover, geology) {
  const F = site.frame, [E0, N0] = site.origin, old = before || z, gcell = C >= 10 ? 20 : 4 * C, gw = Math.ceil(W * C / gcell), gh = Math.ceil(H * C / gcell);
  const at = (x, y) => old[clamp(Math.floor((F.y1 - y) / C), 0, H - 1) * W + clamp(Math.floor((x - F.x0) / C), 0, W - 1)];
  let geo = null;
  if (geology) {
    geo = new Uint8Array(gw * gh).fill(80);
    for (const g of geology) for (const rings of g.polys) {
      let lo = Infinity, hi = -Infinity;
      for (const p of rings[0]) { lo = Math.min(lo, p[1] - N0); hi = Math.max(hi, p[1] - N0); }
      for (let j = Math.max(0, Math.floor((F.y1 - hi) / gcell)); j < Math.min(gh, Math.ceil((F.y1 - lo) / gcell)); j++) {
        const y = F.y1 - (j + .5) * gcell, xs = [];
        for (const r of rings) for (let i = 1; i < r.length; i++) { const ay = r[i - 1][1] - N0, by = r[i][1] - N0; if ((ay > y) !== (by > y)) xs.push(r[i - 1][0] - E0 + (y - ay) / (by - ay) * (r[i][0] - r[i - 1][0])); }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) for (let i = Math.max(0, Math.ceil((xs[k] - F.x0) / gcell - .5)); i <= Math.min(gw - 1, Math.floor((xs[k + 1] - F.x0) / gcell - .5)); i++) geo[j * gw + i] = 100 * g.k;
      }
    }
  }
  // Loose cover per coarse cell.
  const T = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const x = F.x0 + (i + .5) * gcell, y = F.y1 - (j + .5) * gcell, c = j * gw + i, r = 30;
    let t = 30;
    if (cover) { const v = cover.d[clamp(Math.floor((F.y1 - y) / 10), 0, cover.h - 1) * cover.w + clamp(Math.floor((x - F.x0) / 10), 0, cover.w - 1)]; if (v === v) t = v; }
    // Slopes over 60 m: above 20 degrees the cover thins, above 27 it is thin.
    const s = Math.hypot(at(x + r, y) - at(x - r, y), at(x, y + r) - at(x, y - r)) / (2 * r);
    t = Math.min(t, s > .51 ? 1.5 : s > .36 ? 1.5 + (.51 - s) / .15 * 28 : 99);
    if (geo && geo[c] === 0) t = 0;
    T[c] = t;
  }
  const rock = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const u = clamp((i + .5) * C / gcell - .5, 0, gw - 1.001), v = clamp((j + .5) * C / gcell - .5, 0, gh - 1.001), a = u | 0, b = v | 0, p = u - a, q = v - b, k = b * gw + a, c = j * W + i;
    rock[c] = old[c] - ((T[k] * (1 - p) + T[k + 1] * p) * (1 - q) + (T[k + gw] * (1 - p) + T[k + gw + 1] * p) * q);
    // New deposits are loose, whatever the older map says beneath them.
    if (before && geo && z[c] > old[c] + 1) geo[Math.floor(j * C / gcell) * gw + Math.floor(i * C / gcell)] = 100;
  }
  return { frame: F, cell: C, w: W, h: H, z, rock, geo, gw, gh, gcell, walls: null };
}

// The same on a grid twice as coarse, for the many courses.
export function coarser(g) {
  const w = g.w >> 1, h = g.h >> 1, z = new Float32Array(w * h), rock = new Float32Array(w * h), walls = g.walls ? new Uint8Array(w * h) : null;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const a = 2 * j * g.w + 2 * i, c = j * w + i, q = [a, a + 1, a + g.w, a + g.w + 1];
    for (const k of q) { z[c] += g.z[k] / 4; rock[c] += g.rock[k] / 4; if (walls && g.walls[k]) walls[c] = 1; }
  }
  return { ...g, cell: g.cell * 2, w, h, z, rock, walls };
}
