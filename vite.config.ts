import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';
import pkg from './package.json' with { type: 'json' };

const repository = 'https://github.com/rodrigost23/id-geojson-building-picker';
const asset = 'id-geojson-building-picker.user.js';

export default defineConfig({
  build: {
    minify: false,
  },
  plugins: [
    monkey({
      entry: 'src/main.ts',
      userscript: {
        name: 'iD building picker (Rio edificacoes)',
        namespace: 'id-geojson-building-picker',
        version: pkg.version,
        homepageURL: repository,
        updateURL: `${repository}/releases/latest/download/${asset}`,
        downloadURL: `${repository}/releases/latest/download/${asset}`,
        description: "Hold Alt over a building in iD or Rapid to preview its footprint from the Rio de Janeiro buildings service, then click to add it. A footprint inside an existing building becomes a building:part of it, tiers on top become parts, and new vertices connect to nodes and edges already there. Alt+Ctrl+click always creates a new building. Address, building levels and name come from the Rio cadastre and are filled by default, and every edit is credited to IPP in the object tag source and in the changeset source. Alt+Shift+click only updates the address and name of the building already mapped there. Alt+right click opens a panel (Alt+click on a footprint then changes its state) to choose the footprints, merge bases and roof pieces, and decide what happens to a building already mapped there.",
        match: [
          'https://www.openstreetmap.org/id*',
          'https://ideditor.netlify.app/*',
          'https://ideditor-release.netlify.app/*',
          'https://rapideditor.org/*',
        ],
        'run-at': 'document-start',
        grant: 'none',
      },
      build: {
        fileName: asset,
      },
    }),
  ],
});
