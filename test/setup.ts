import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// iD reads the media query list when it loads.
window.matchMedia =
  window.matchMedia ||
  (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) as any);

// The editor is a browser bundle that attaches itself to the window.
window.eval(readFileSync(require.resolve('@openstreetmap/id/dist/iD.js'), 'utf8'));
