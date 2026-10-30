// How many mountain columns are "triggered" (band level > 0.25) over the excerpt, inner vs outer half.
import { readFileSync } from 'node:fs';
import { FeatureSampler } from '../src/data/FeatureSampler.js';
import { GARDEN, mountainColumns, mountainFrame } from '../src/garden/gardenState.js';

const base = new URL('../public/songs/stop-this-flame/features/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', base)));
const s = new FeatureSampler(manifest, new Float32Array(readFileSync(new URL('features.f32', base)).buffer.slice(0)));
const old = process.argv[2] === "old"; // previous layout for comparison
const M = old ? { ...GARDEN.mountain, pitch: 0.068, radialPower: 0.85, maxBand: 23 } : GARDEN.mountain;
const cols = mountainColumns(M, 24);
const lv = new Float32Array(24);
const acc = { inner: [0, 0], outer: [0, 0] };
for (let t = 0; t < 60; t += 0.1) {
  if (s.sample('bass', 'level', t) < 0.1) continue; // only while the bass plays
  for (let k = 0; k < 24; k++) lv[k] = s.sample('bass', `spec_${k}`, t);
  const f = mountainFrame(cols, lv);
  cols.forEach((c, k) => {
    const a = acc[c.r < 0.5 ? 'inner' : 'outer'];
    a[0] += f.glow[k] > 0.25 ? 1 : 0;
    a[1] += 1;
  });
}
console.log('columns', cols.length, 'triggered inner', (acc.inner[0] / acc.inner[1]).toFixed(2), 'outer', (acc.outer[0] / acc.outer[1]).toFixed(2));
