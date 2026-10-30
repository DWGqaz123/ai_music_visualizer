// Summit ball over the whole song: how often and how high it jumps.
import { readFileSync } from 'node:fs';
import { FeatureSampler } from '../src/data/FeatureSampler.js';
import { GARDEN, SummitBall, bandAt, columnHeight, mountainColumns } from '../src/garden/gardenState.js';

const base = new URL('../public/songs/stop-this-flame/features/', import.meta.url);
const s = new FeatureSampler(JSON.parse(readFileSync(new URL('manifest.json', base))), new Float32Array(readFileSync(new URL('features.f32', base)).buffer.slice(0)));
const cols = mountainColumns(GARDEN.mountain, 24).filter((c) => Math.hypot(c.x, c.z) <= GARDEN.ball.footprint);
const lv = new Float32Array(24);
const surf = (t) => Math.max(...cols.map((c) => {
  const i = Math.floor(c.band);
  lv[i] = s.sample('bass', `spec_${i}`, t);
  lv[i + 1] = s.sample('bass', `spec_${i + 1}`, t);
  return columnHeight(c, bandAt(lv, c.band));
}));
const b = new SummitBall(surf);
let hops = 0, inAir = false, peak = 0, peaks = [], airTime = 0;
for (let t = 0; t < 209; t += 1 / 60) {
  b.step(t);
  if (b.air > 0.02) { airTime += 1 / 60; if (!inAir) { hops++; inAir = true; peak = 0; } peak = Math.max(peak, b.air); }
  else if (inAir) { inAir = false; peaks.push(peak); }
}
peaks.sort((a, c) => a - c);
const q = (p) => peaks[Math.floor(p * (peaks.length - 1))]?.toFixed(2);
console.log(`columns ${cols.length}, hops ${hops} (${(hops / 209).toFixed(2)}/s), in air ${(100 * airTime / 209).toFixed(0)}%, peak median ${q(0.5)} p90 ${q(0.9)} max ${q(1)}`);
