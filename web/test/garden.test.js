import { describe, expect, it } from 'vitest';
import { regionWalk } from '../src/render/DrumDots.js';
import { GARDEN, SummitBall, bandAt, mountainColumns, mountainFrame, orbPieces, recordFrame, rippleLayout } from '../src/garden/gardenState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

describe('spectrum mountain', () => {
  const cols = mountainColumns(GARDEN.mountain, 24);

  it('columns lie in the footprint, low bands in the centre', () => {
    expect(cols.length).toBeGreaterThan(100);
    for (const c of cols) {
      expect(Math.hypot(c.x, c.z)).toBeLessThanOrEqual(GARDEN.mountain.radius + 1e-9);
      expect(c.band).toBeGreaterThanOrEqual(0);
      expect(c.band).toBeLessThanOrEqual(GARDEN.mountain.maxBand + GARDEN.mountain.bandJitter);
    }
    const inner = cols.filter((c) => c.r < 0.2).map((c) => c.band);
    const outer = cols.filter((c) => c.r > 0.8).map((c) => c.band);
    expect(Math.max(...inner)).toBeLessThan(Math.min(...outer));
  });

  it('silence gives the static profile, a loud band raises only its ring', () => {
    const silent = mountainFrame(cols, new Float32Array(24));
    cols.forEach((c, k) => expect(silent.height[k]).toBeCloseTo(c.rest, 6));
    const lv = new Float32Array(24);
    lv[0] = lv[1] = 1;
    const f = mountainFrame(cols, lv);
    cols.forEach((c, k) => {
      if (c.band <= 0.5) expect(f.height[k]).toBeGreaterThan(c.rest + 0.1);
      if (c.band >= 3) expect(f.height[k]).toBeCloseTo(c.rest, 6);
    });
  });

  it('bandAt interpolates', () => {
    expect(bandAt([0, 1, 0], 0.5)).toBeCloseTo(0.5);
    expect(bandAt([0, 1, 0], 2)).toBeCloseTo(0);
  });
});

describe('record and drum orbs', () => {
  it('record turns once per beatsPerTurn beats, pulse at the beat', () => {
    const r = GARDEN.record;
    expect(recordFrame(r.beatsPerTurn).angle).toBeCloseTo(2 * Math.PI);
    expect(recordFrame(7).pulse).toBeCloseTo(1);
    expect(recordFrame(7.9).pulse).toBeLessThan(0.01);
  });

  it('3D walk stays in its box', () => {
    const region = GARDEN.orbs.kick.region;
    for (const p of regionWalk(300, region, 0.3, 3)) {
      expect(p).toHaveLength(3);
      p.forEach((v, d) => {
        expect(v).toBeGreaterThanOrEqual(region[2 * d]);
        expect(v).toBeLessThanOrEqual(region[2 * d + 1]);
      });
    }
  });

  it('orb pieces keep colours / envelopes and take the 3D regions', () => {
    const p = orbPieces(DEFAULT_PARAMS.drumDots);
    expect(p.kick.color).toEqual(DEFAULT_PARAMS.drumDots.pieces.kick.color);
    expect(p.kick.region).toHaveLength(6);
  });
});

describe('summit ball', () => {
  it('rests on a still surface', () => {
    const b = new SummitBall(() => 0.4);
    b.reset(10);
    expect(b.y).toBeCloseTo(0.4 + GARDEN.ball.radius, 6);
    expect(b.v).toBeCloseTo(0, 6);
  });

  it('a sudden rise throws it, then it falls back and settles', () => {
    const surf = (t) => (t < 1 ? 0.2 : t < 1.03 ? 0.2 + (t - 1) * 15 : 0.65);
    const b = new SummitBall(surf);
    b.reset(0);
    let top = 0;
    for (let t = 0; t < 4; t += 1 / 60) {
      b.step(t);
      top = Math.max(top, b.air);
    }
    const g = GARDEN.ball;
    expect(top).toBeGreaterThan(0.2);
    expect(top).toBeLessThanOrEqual((g.maxLaunch ** 2) / (2 * g.gravity) + 1e-6);
    expect(b.air).toBeLessThan(1e-3); // settled on the new summit
  });

  it('a seek gives the same state as continuous playback (after warm-up)', () => {
    const surf = (t) => 0.3 + 0.2 * Math.max(0, Math.sin(t * 7)) ** 8;
    const a = new SummitBall(surf);
    for (let t = 0; t <= 20; t += 1 / 60) a.step(t);
    const b = new SummitBall(surf);
    b.reset(a.t);
    expect(Math.abs(b.y - a.y)).toBeLessThan(1e-3);
  });
});

describe('drum ripples', () => {
  const dot = { t: 10, x: 1, y: 2, z: 3, size: 0.1, color: [1, 0, 0] };
  const R = GARDEN.ripple;

  it('rings grow from the orb and fade, the second starts later', () => {
    expect(rippleLayout([dot], 9.99)).toHaveLength(0);
    const a = rippleLayout([dot], 10.01);
    expect(a).toHaveLength(1);
    const b = rippleLayout([dot], 10 + R.delay + 0.1);
    expect(b).toHaveLength(2);
    expect(b[0].radius).toBeGreaterThan(b[1].radius);
    const late = rippleLayout([dot], 10 + R.life * 0.9)[0];
    expect(late.radius).toBeGreaterThan(a[0].radius);
    expect(late.alpha).toBeLessThan(a[0].alpha);
    expect(rippleLayout([dot], 10 + R.life + R.delay * R.count)).toHaveLength(0);
  });

  it('bridge dots get no ripples', () => {
    expect(rippleLayout([{ ...dot, t: undefined }], 10.1)).toHaveLength(0);
  });
});
