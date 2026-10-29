import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BeatGrid } from '../src/data/BeatGrid.js';
import { EventTrack, eventEnvelope } from '../src/data/EventTrack.js';
import { FeatureSampler } from '../src/data/FeatureSampler.js';
import { computeFrame } from '../src/sim/frameState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

const FEAT = new URL('../../songs/stop-this-flame/features/', import.meta.url);

function loadReal() {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', FEAT)));
  const buf = readFileSync(new URL('features.f32', FEAT));
  const data = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const events = JSON.parse(readFileSync(new URL('events.json', FEAT)));
  return { sampler: new FeatureSampler(manifest, data), events };
}

describe('FeatureSampler', () => {
  const manifest = { frames: 4, sampleRate: 4, hop: 1, channels: [{ stem: 's', name: 'x', index: 0 }] };
  const s = new FeatureSampler(manifest, Float32Array.from([0, 10, 20, 40]));

  it('interpolates linearly between frame centres', () => {
    expect(s.sample('s', 'x', 0.25)).toBeCloseTo(10);
    expect(s.sample('s', 'x', 0.375)).toBeCloseTo(15);
    expect(s.sample('s', 'x', 0.625)).toBeCloseTo(30);
  });

  it('clamps outside the range', () => {
    expect(s.sample('s', 'x', -1)).toBe(0);
    expect(s.sample('s', 'x', 99)).toBe(40);
  });

  it('rejects a mismatched data length', () => {
    expect(() => new FeatureSampler(manifest, new Float32Array(3))).toThrow();
  });
});

describe('EventTrack', () => {
  const tr = new EventTrack([{ t: 2, strength: 1 }, { t: 1, strength: 1 }, { t: 3, strength: 0.1 }, { t: 4, strength: 1 }], { minStrength: 0.2 });

  it('sorts, filters and finds the most recent events newest-first', () => {
    expect(tr.events.map((e) => e.t)).toEqual([1, 2, 4]);
    expect(tr.recent(2.5, 8).map((e) => e.t)).toEqual([2, 1]);
    expect(tr.recent(4, 2).map((e) => e.index)).toEqual([2, 1]);
    expect(tr.recent(0.5, 8)).toEqual([]);
  });

  it('envelope: 0 before, linear attack, exp decay', () => {
    expect(eventEnvelope(-0.001, 0.008, 0.25)).toBe(0);
    expect(eventEnvelope(0.004, 0.008, 0.25)).toBeCloseTo(0.5);
    expect(eventEnvelope(0.008, 0.008, 0.25)).toBeCloseTo(1);
    expect(eventEnvelope(0.258, 0.008, 0.25)).toBeCloseTo(Math.exp(-1));
  });
});

describe('BeatGrid', () => {
  const g = new BeatGrid([1, 1.5, 2, 3]);
  it('is piecewise linear between beats and extrapolates', () => {
    expect(g.beatPos(1)).toBeCloseTo(0);
    expect(g.beatPos(1.25)).toBeCloseTo(0.5);
    expect(g.beatPos(2.5)).toBeCloseTo(2.5);
    expect(g.beatPos(0.5)).toBeCloseTo(-1);
    expect(g.beatPos(4)).toBeCloseTo(4);
  });
});

describe('computeFrame on real Stop This Flame data', () => {
  const { sampler, events } = loadReal();
  const ctx = {
    sampler,
    beats: new BeatGrid(events.beats.beats),
    drumTrack: new EventTrack(events.onsets.drums, { minStrength: DEFAULT_PARAMS.drumMinStrength }),
    params: DEFAULT_PARAMS,
    bassPitchMedian: 40,
  };

  it('is a pure function of t (seek / pause safe)', () => {
    const a = computeFrame(37.123, ctx);
    computeFrame(5, ctx);
    computeFrame(59, ctx);
    expect(computeFrame(37.123, ctx)).toEqual(a);
  });

  it('has no drum response before the drums enter, and one right after an event', () => {
    expect(computeFrame(5, ctx).sync).toBe(0);
    const ev = ctx.drumTrack.events.find((e) => e.t > 30 && e.low > 0.5);
    expect(computeFrame(ev.t - 0.001, ctx).sync).toBeLessThan(computeFrame(ev.t + 0.02, ctx).sync);
    // within one 60 fps frame of the event the envelope is already at its peak region
    expect(computeFrame(ev.t + 1 / 60, ctx).sync).toBeGreaterThan(0.4 * ev.low);
  });

  it('breathing scale stays in range and the core is silent in the intro', () => {
    for (let t = 0; t < 60; t += 0.37) {
      const f = computeFrame(t, ctx);
      expect(f.coreScale).toBeGreaterThanOrEqual(1);
      expect(f.coreScale).toBeLessThan(1 + DEFAULT_PARAMS.breathA0 * (1 + DEFAULT_PARAMS.breathM) + 1e-6);
    }
    expect(computeFrame(4, ctx).coreLevel).toBe(0);
  });
});
