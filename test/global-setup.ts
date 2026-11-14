import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '..');

/** The footprint fixture is large, so it is downloaded the first time the tests run. */
export default function setup() {
  if (existsSync(path.join(root, 'test/real/footprints.json'))) return;
  const result = spawnSync('node', ['scripts/fetch-fixtures.mjs'], { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('Could not download test/real/footprints.json');
}
