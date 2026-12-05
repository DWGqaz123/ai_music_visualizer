import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FeatureSampler } from '../src/data/FeatureSampler.js';
import { FIFTHS, PianoTrack } from '../src/data/PianoTrack.js';
import { computePiano, sectorOffset } from '../src/sim/frameState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

const REGS = [21, 48, 60, 109];

describe('PianoTrack (synthetic)', () => {
  // Eb2 (39) in the low ring, Bb3 (58) mid ring with pedal to 3 s, Eb4 (63) high ring
  const track = new PianoTrack(
    { decaySec: 1, releaseSec: 0.1, notes: [[1, 1.5, 39, 127, 1.5], [1, 1.2, 58, 64, 3.0], [2, 2.5, 63, 127, 2.5]] },
    REGS,
  );

  it('maps pitch classes to circle-of-fifths positions', () => {
    expect(FIFTHS[0]).toBe(0); // C
    expect(FIFTHS[7]).toBe(1); // G
    expect(FIFTHS[3]).toBe(9); // Eb
    expect(FIFTHS[10]).toBe(10); // Bb, next to Eb
  });

  it('puts notes into register rings and fifths sectors with a decaying envelope', () => {
    const a = track.activation(1.0);
    expect(a[0 * 12 + 9]).toBeCloseTo(1); // Eb2 -> ring 0, Eb sector
    expect(a[1 * 12 + 10]).toBeCloseTo(64 / 127); // Bb3 -> ring 1, Bb sector
    expect(track.activation(2.0)[1 * 12 + 10]).toBeCloseTo((64 / 127) * Math.exp(-1)); // held by pedal
    expect(track.activation(2.0)[0 * 12 + 9]).toBe(0); // Eb2 released at 1.6
    expect(track.activation(3.2)[1 * 12 + 10]).toBe(0); // pedal up at 3.0 + 0.1 release
  });

  it('is silent before the first note and returns recent onsets newest first', () => {
    expect(Math.max(...track.activation(0.5))).toBe(0);
    const r = track.recent(2.1, 16);
    expect(r.map((n) => n.pitch)).toEqual([63, 58, 39]);
    expect(r[0]).toMatchObject({ ring: 2, fifths: 9 });
  });
});

const FEAT = new URL('../../songs/stop-this-flame/features/', import.meta.url);
// the curated song's analysis is local only (songs/ is not in the repository): without it, these checks are skipped
const CURATED = existsSync(new URL('piano_notes.json', FEAT));

describe('piano frame inputs on real data', () => {
  if (!CURATED) return it.skip('needs the local analysis of Stop This Flame (songs/stop-this-flame)');
  const feat = FEAT;
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', feat)));
  const buf = readFileSync(new URL('features.f32', feat));
  const sampler = new FeatureSampler(manifest, new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
  const piano = new PianoTrack(JSON.parse(readFileSync(new URL('piano_notes.json', feat))), REGS);
  const ctx = { sampler, piano, params: DEFAULT_PARAMS };

  it('Eb faces the camera (+z, angle pi/2)', () => {
    expect(sectorOffset(3) + FIFTHS[3] * ((2 * Math.PI) / 12)).toBeCloseTo(Math.PI / 2);
  });

  it('is a pure function of t and silent before the piano enters', () => {
    const a = computePiano(20.37, ctx);
    computePiano(5, ctx);
    expect(computePiano(20.37, ctx)).toEqual(a);
    expect(Math.max(...computePiano(0.3, ctx).act)).toBe(0);
  });

  it('verse tonal direction sits in the Ab..Bb region of the circle of fifths', () => {
    const pos = [];
    for (let t = 2; t < 46; t += 0.5) pos.push(computePiano(t, ctx).tonalPos);
    const nearEb = pos.filter((p) => Math.abs(((p - FIFTHS[3] + 18) % 12) - 6) <= 1.5).length;
    expect(nearEb / pos.length).toBeGreaterThan(0.8);
  });
});
