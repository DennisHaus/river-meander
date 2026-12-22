# Linth Released

What would the Linth do between Walensee and Obersee if its banks were released? A meandering river model on swisstopo terrain, in the browser.

It starts with today's canal. The bank switch releases the river, and holds it again wherever it has got to. The time slider runs over 1000 model years, and every place the river has left stays visible as a scar.

## Files

| File | What it does |
| --- | --- |
| `sim.js` | The river model. No browser code, so it also runs in Node |
| `terrain.js` | Loads the ground from swisstopo and prepares it for the model and the map |
| `draw.js` | The map, in WebGL 2 |
| `app.js` | Controls, timeline, lettering |
| `data.js` | Canal, other water, lakes and place names |

There is no build step. Any static web server works, for example `python3 -m http.server`.

## The model

- Each point of the river moves sideways according to the curvature there and upstream: Howard, A. D. and Knutson, T. R. (1984), Sufficient conditions for river meandering, *Water Resources Research* 20(11).
- Very tight bends slow down, after Hickin, E. J. and Nanson, G. C. (1975), The character of channel migration on the Beatton River, *GSA Bulletin* 86(4).
- Where two parts of the river touch, the loop is cut off and becomes an oxbow that silts up over 320 model years.
- Valley sides (from about 6 m above the canal, fully from 13 m) and lakes stop the river. Lower ground attracts it. For this the terrain is smoothed, so that dams, roads and the canal do not count.

## Limits

This is a thinking tool, not a forecast. There is no discharge, sediment, flooding, vegetation or groundwater. The river does not braid. It ignores buildings and infrastructure. Model years have not been calibrated against historical courses.

## Another river

Change `CANAL`, `WATER`, `LAKES` and `PLACES` in `data.js` and `FRAME` in `terrain.js`. The width and height of `FRAME` must be multiples of 40 m.

## Sources

Terrain: swissALTIRegio (10 m), streamed from data.geo.admin.ch. Water: swissTLM3D. Names: swissNAMES3D. Dufour map, Siegfried map, national map and SWISSIMAGE: wms.geo.admin.ch. © swisstopo.

Inspired by [River Scars](https://rivers.roberthodgin.com/) by Robert Hodgin. No code was taken from it.
