# iD building picker

A userscript for the [iD](https://github.com/openstreetmap/iD) and [Rapid](https://github.com/facebook/Rapid)
OpenStreetMap editors. Hold Alt over a building to preview its footprint from the Rio de Janeiro city
buildings service, then click to add it to your edit.

## Install

1. Install a userscript manager such as Violentmonkey or Tampermonkey.
2. Open the latest release and install `id-geojson-building-picker.user.js`:
   `https://github.com/rodrigost23/id-geojson-building-picker/releases/latest/download/id-geojson-building-picker.user.js`

The script runs on openstreetmap.org/id, ideditor.netlify.app and rapideditor.org. Updates come through the
same link.

## Use

| Gesture | What it does |
| --- | --- |
| Alt + click | Adds the footprint, or updates the building already mapped there. A footprint inside an existing building becomes a `building:part` of it, tiers on top become parts, and new vertices connect to nodes and edges that are already there. |
| Alt + Ctrl + click | Always creates a new building. |
| Alt + Shift + click | Only sets the address and name of the building already mapped there. |
| Alt + right click | Opens a panel to choose the footprints, merge bases and roof pieces, and decide what happens to a building already mapped there. |

Address, building levels and name come from the Rio cadastre and are filled by default. A tag the building
already has is never overwritten. Every edit is credited to IPP in the `source` tag of the objects and in the
changeset `source`. Bases that enclose a courtyard are joined into a multipolygon.

The footprints come from the city's public ArcGIS service. Check its terms and the OpenStreetMap import
guidelines before you map from it.

## Develop

```
npm ci
npm run dev          # Vite dev server with a userscript stub for live reload
npm run build        # dist/id-geojson-building-picker.user.js
npm run typecheck
npm test             # Vitest, with jsdom and the real iD editor
```

The first test run downloads the footprint fixture from the city service into `test/real/`. To fetch it on
its own, run `npm run fetch-fixtures`.

The source is TypeScript under `src/`, grouped by area: `editor` (iD and Rapid adapters), `geometry`, `data`
(city service and addresses), `osm` (tags, actions, multipolygons), `gestures` and `compose` (the panel).

## Release

Set `version` in `package.json`, commit, and push a tag with the same number, for example `v0.14.0`. The
release workflow type-checks, tests, builds, and attaches the userscript to a GitHub release. The update and
download URLs in the userscript header point at the latest release.
