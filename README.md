# Linth Released

What would the Linth do between Mollis, the Walensee and the Obersee if its banks were released? A river and delta model on swisstopo terrain, in the browser. `method.html` explains the model, the parameters, the ground and how far to trust the result.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The page, its look and its controls |
| `method.html` | How it works, with sources |
| `sim.js` | The model: two river reaches, cut-offs, breakthrough, delta, backwater. No browser code |
| `field.js` | The ground as the river feels it |
| `worker.js` | Calculates 60 courses in the background for the likelihood map |
| `terrain.js` | Loads the ground from swisstopo; flood map of the Walensee |
| `draw.js` | The map, in WebGL 2 |
| `data.js` | Canals, old bed, lake depths, other water, place names |

There is no build step. Any static web server works, for example `python3 -m http.server`. Opening `index.html` directly from the disk does not work, because browsers block modules there.

## Settings in the code

| Where | Name | Meaning |
| --- | --- | --- |
| `sim.js` | `DEFAULTS` | Start values of the parameters |
| `sim.js` | `FORESET` | Slope of the delta front |
| `field.js` | `FREE`, `FIRM` | Height above the river where ground begins to resist, and where it holds |
| `app.js` | `COURSES` | Number of courses in the likelihood map |
| `worker.js` | `spread(...)` | How far width, erosion and sediment vary between courses |

The table of likelihoods in `method.html` was calculated with the start values. If you change them, calculate it again.

## Sources

Terrain: swissALTIRegio (10 m), streamed from data.geo.admin.ch. Lake bed: swissBATHY3D. Water: swissTLM3D. Names: swissNAMES3D. Historical maps, GeoCover, national map, SWISSIMAGE: wms.geo.admin.ch. © swisstopo. Lake level and discharge: FOEN.

Inspired by [River Scars](https://rivers.roberthodgin.com/) by Robert Hodgin. No code was taken from it. The look follows the Spatial Library Brinzauls.
