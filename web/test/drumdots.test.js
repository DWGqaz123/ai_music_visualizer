import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DrumDotTrack, dotEnvelope, layoutDots, regionWalk } from '../src/render/DrumDots.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

const P = DEFAULT_PARAMS.drumDots;

describe('DrumDotTrack + layout (synthetic)', () => {
  const track = new DrumDotTrack(
    {
      kick: [{ t: 1, strength: 1 }, { t: 1.5, strength: 1 }, { t: 2, strength: 0.1 }, { t: 2.2, strength: 1 }],
      crash: [{ t: 1.5, strength: 1 }],
    },
    P.pieces,
    P,
  );

  it('drops onsets below the per-piece threshold and numbers each piece separately', () => {
    const n = (piece) => track.events.filter((e) => e.piece === piece).map((e) => [e.t, e.n]);
    expect(n('kick')).toEqual([[1, 0], [1.5, 1], [2.2, 2]]);
    expect(n('crash')).toEqual([[1.5, 0]]);
  });

  it('keeps each piece inside its own region', () => {
    for (const e of track.events) {
      const [x0, x1, y0, y1] = P.pieces[e.piece].region;
      expect(e.x).toBeGreaterThanOrEqual(x0);
      expect(e.x).toBeLessThanOrEqual(x1);
      expect(e.y).toBeGreaterThanOrEqual(y0);
      expect(e.y).toBeLessThanOrEqual(y1);
    }
  });

  it('random walk: short steps in varying directions, never leaving the region', () => {
    const region = [-0.3, 0.3, -0.75, -0.45];
    const xy = regionWalk(400, region, 0.3, 6);
    let left = 0;
    let right = 0;
    for (let n = 1; n < xy.length; n++) {
      const du = (xy[n][0] - xy[n - 1][0]) / 0.6;
      const dv = (xy[n][1] - xy[n - 1][1]) / 0.3;
      expect(Math.hypot(du, dv)).toBeLessThanOrEqual(0.3 + 1e-9);
      if (du > 0) right++;
      else left++;
      expect(xy[n][0]).toBeGreaterThanOrEqual(region[0]);
      expect(xy[n][0]).toBeLessThanOrEqual(region[1]);
    }
    expect(Math.min(left, right)).toBeGreaterThan(100); // not one direction
  });

  it('links only hits close in time, with bridges between the two dots', () => {
    const all = layoutDots(track, P, 2.25);
    const bridges = all.filter((d) => d.n === undefined);
    // kick 0 (1.0 s) - 1 (1.5 s) and 1 - 2 (2.2 s): gaps 0.5 and 0.7 s; bridgeGap 0.5 links only the first
    expect(bridges).toHaveLength(P.bridges);
    const [k0, k1] = all.filter((d) => d.piece === 'kick');
    for (const b of bridges) {
      expect(b.alpha).toBeLessThanOrEqual(Math.min(k0.alpha, k1.alpha) + 1e-9);
      expect(b.x).toBeGreaterThanOrEqual(Math.min(k0.x, k1.x) - 1e-9);
      expect(b.x).toBeLessThanOrEqual(Math.max(k0.x, k1.x) + 1e-9);
    }
  });

  it('envelope: attack, main decay, then a dim tail', () => {
    const k = P.pieces.kick;
    expect(dotEnvelope(-0.01, P.attack, k.tau, k.tailAmp, k.tailTau)).toBe(0);
    expect(dotEnvelope(P.attack, P.attack, k.tau, k.tailAmp, k.tailTau)).toBeCloseTo(1);
    // short afterglow: below 5 % one second after the hit
    expect(dotEnvelope(P.attack + 1, P.attack, k.tau, k.tailAmp, k.tailTau)).toBeLessThan(0.05);
  });

  it('is a pure function of t', () => {
    const a = layoutDots(track, P, 1.7);
    layoutDots(track, P, 2.2);
    expect(layoutDots(track, P, 1.7)).toEqual(a);
  });
});

describe('drum dots on real Stop This Flame events', () => {
  const ev = JSON.parse(readFileSync(new URL('../../songs/stop-this-flame/features/events.json', import.meta.url)));
  const onsets = Object.fromEntries(Object.keys(P.pieces).map((k) => [k, ev.onsets[`drums/${k}`]]));
  const track = new DrumDotTrack(onsets, P.pieces, P);

  it('has every drum piece, nothing before the drums enter, and stays under capacity', () => {
    expect(new Set(track.events.map((e) => e.piece)).size).toBe(6);
    expect(track.active(5, P.capacity)).toEqual([]);
    let peak = 0;
    for (let t = 0; t < 60; t += 0.05) peak = Math.max(peak, track.active(t, 1e9).length);
    expect(peak).toBeLessThanOrEqual(P.capacity);
  });
});
