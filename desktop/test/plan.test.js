// Where each job runs (deep/plan.js): every combination of local models installed or not, lite or high
// quality, MVSEP key or not, a duet or not; the credits counted for the MVSEP jobs only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { creditsFor, planRunners, preview } from '../deep/plan.js';

const deep = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'config', 'default-song.json'), 'utf8')).deep;
const localJobs = deep.local.jobs;
const MIN = 4; // a 4-minute song

// expected: [local jobs, MVSEP jobs, skipped, credits, needs a key]
const cases = [
  // installed, tier, key, duet
  [false, 'lite', true, false, [[], ['sw', 'drumsep', 'transkun'], [], 12, false]],
  [false, 'lite', true, true, [[], ['sw', 'drumsep', 'transkun', 'gender'], [], 16, false]],
  [false, 'lite', false, false, [[], ['sw', 'drumsep', 'transkun'], ['gender'], 12, true]], // (as before: asks for a key)
  [false, 'hq', true, false, [[], ['vocals', 'drums', 'bass', 'drumsep', 'sw', 'transkun'], [], 24, false]],
  [false, 'hq', false, true, [[], ['vocals', 'drums', 'bass', 'drumsep', 'sw', 'transkun'], ['gender'], 24, true]],
  [true, 'lite', true, false, [['sw', 'drumsep', 'transkun'], [], [], 0, false]],
  [true, 'lite', true, true, [['sw', 'drumsep', 'transkun'], ['gender'], [], 4, false]],
  [true, 'lite', false, false, [['sw', 'drumsep', 'transkun'], [], ['gender'], 0, false]],
  [true, 'lite', false, true, [['sw', 'drumsep', 'transkun'], [], ['gender'], 0, false]], // no duet split without a key
  [true, 'hq', true, false, [['drumsep', 'sw', 'transkun'], ['vocals', 'drums', 'bass'], [], 12, false]],
  [true, 'hq', true, true, [['drumsep', 'sw', 'transkun'], ['vocals', 'drums', 'bass', 'gender'], [], 16, false]],
  [true, 'hq', false, false, [['drumsep', 'sw', 'transkun'], ['vocals', 'drums', 'bass'], ['gender'], 12, true]], // hq needs a key
];

test('each combination: which jobs run here, which on MVSEP, which are left out, the credits', () => {
  for (const [installed, tier, hasKey, duet, [local, mvsep, skipped, credits, needsKey]] of cases) {
    const label = `${installed ? 'installed' : 'not installed'} · ${tier} · ${hasKey ? 'key' : 'no key'} · ${duet ? 'duet' : 'no duet'}`;
    const p = preview(deep.tiers[tier].jobs, { localJobs, installed, hasKey }, { minutes: MIN, duet });
    assert.deepEqual([p.local, p.mvsep, p.skipped, p.credits, p.needsKey], [local, mvsep, skipped, credits, needsKey], label);
  }
});

test('a job sent to MVSEP after a local failure runs there; credits only for what ran on MVSEP', () => {
  const { runners } = planRunners(deep.tiers.lite.jobs, { localJobs, installed: true, hasKey: true, forceMvsep: ['drumsep'] });
  assert.deepEqual(runners, { sw: 'local', drumsep: 'mvsep', transkun: 'local', gender: 'mvsep' });
  assert.equal(creditsFor(runners, ['sw', 'drumsep', 'transkun'], 3.5), 3.5);
});
