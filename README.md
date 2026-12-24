# Released Rivers

What would a river do if its banks were released? A river and delta model on swisstopo terrain, in the browser. Maps: Linth, Kander, Aare, Blatten after the landslide of 2025, and any river in Switzerland. `method.html` explains the model, the parameters, the ground and how far to trust the result.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The page, its look and its controls |
| `method.html` | How it works, with sources |
| `sim.js` | The model: two river reaches, side arms, cut-offs, breakthrough, lake level, delta, backwater. No browser code |
| `ground.js` | The terrain that the river changes: bed heights, banks, cutting and filling |
| `rock.js` | Loose cover and rock from swissBEDROCK, GeoCover and the slope |
| `section.js` | Sections on the screen and as SVG |
| `own.js` | Reads terrain files, finds the way of a river, window for an own model |
| `past.js` | Possible courses from 1026 on that lead to the bed on the old map |
| `detail.js` | Cuts a part out of a map for the 2 m or 0.5 m grid |
| `field.js` | The ground as the river feels it |
| `worker.js` | Calculates 60 courses in the background for the likelihood map |
| `terrain.js` | Loads the ground from swisstopo; flood map of the lake |
| `draw.js` | The map, in WebGL 2 |
| `sites/linth.js`, `kander.js`, `aare.js`, `blatten.js` | One file per map: river, lake, start values, names |
| `sites/blatten-2026.bin` | Ground of the debris on 24 April 2026: 1280 × 960 cells of 2 m, decimetres, 16 bit |
| `sites/anywhere.js`, `chooser.js` | Builds a map from a place and a river name, and the window to choose them |

There is no build step. Any static web server works, for example `python3 -m http.server`. Opening `index.html` directly from the disk does not work, because browsers block modules there.

## Links

`?place=linth`, `kander`, `aare` or `blatten` opens a map. `?place=anywhere&e=2693000&n=1272000&extent=wide&river=Thur` opens any river: `e` and `n` are LV95 coordinates of the centre, `extent` is `wide` (13 × 10 km, 10 m grid) or `close` (5 × 4 km, 2 m grid), `river` is the name in swissTLM3D.

Add `&time=past` to open a map in the past. Add `&cell=2&e2=2717800&n2=1227060` (or `cell=0.5`) to open a part on a finer grid; `e2` and `n2` are its centre in LV95.

## Adding a prepared map

Copy `sites/aare.js`, change it, add the id to `SITES` in `app.js` and a link to `#places` in `index.html`. The frame must be a multiple of four cells in both directions. `past` holds the old course and its year; `open` marks a stretch whose old bed is unknown.

## Settings in the code

| Where | Name | Meaning |
| --- | --- | --- |
| `sim.js` | `DEFAULTS` | Start values of the parameters |
| `sites/*.js` | `defaults`, `foreset`, `patch` | Start values, slope of the delta front, newer ground |
| `field.js` | `FREE`, `FIRM` | Colour of the plain on the map only |
| `ground.js` | `REPOSE` | Slope at which loose ground stands |
| `rock.js` | `strength(...)`, slope limits | How mapped ground gives way, and where slopes count as rock |
| `app.js` | `COURSES` | Number of courses in the likelihood map |
| `worker.js` | `spread(...)` | How far width, erosion and sediment vary between courses |

The table of likelihoods in `method.html` was calculated with the start values. If you change them, calculate it again.

## Sources

Terrain: swissALTIRegio (10 m) and swissALTI3D (2 m), rock: swissBEDROCK, streamed from data.geo.admin.ch. Lake bed: swissBATHY3D. Water: swissTLM3D. Names: swissNAMES3D. Historical maps, GeoCover, national map, SWISSIMAGE: wms.geo.admin.ch. © swisstopo. Lake level, discharge, catchments and bed widths: FOEN. Debris at Blatten: scan of 24 April 2026, Spatial Library Blatten.

Inspired by [River Scars](https://rivers.roberthodgin.com/) by Robert Hodgin. No code was taken from it. The look follows the Spatial Library Brinzauls.
