import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { EventTrack } from '../src/data/EventTrack.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';
import {
  BeamTrack, GARDEN, SummitBall, bandAt, densityDim, barPos, beamSpots, beamsAt, kickImpulse, kickPeakTime, mountainColumns,
  mountainFrame, recordFrame,
} from '../src/garden/gardenState.js';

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

describe('record', () => {
  it('record turns once per beatsPerTurn beats, pulse at the beat', () => {
    const r = GARDEN.record;
    expect(recordFrame(r.beatsPerTurn).angle).toBeCloseTo(2 * Math.PI);
    expect(recordFrame(7).pulse).toBeCloseTo(1);
    expect(recordFrame(7.9).pulse).toBeLessThan(0.01);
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

const DEFAULT_MIN = Object.fromEntries(Object.entries(DEFAULT_PARAMS.drums).map(([p, v]) => [p, v.minStrength]));

const EVENTS = new URL('../public/songs/stop-this-flame/features/events.json', import.meta.url);
// the curated song's analysis is local only (songs/ is not in the repository): without it, these checks are skipped
const CURATED = existsSync(EVENTS);

describe('drum beams', () => {
  if (!CURATED) return it.skip('needs the local analysis of Stop This Flame (songs/stop-this-flame)');
  const K = GARDEN.drums.kick;
  const B = GARDEN.drums.beams;
  const events = JSON.parse(readFileSync(EVENTS));
  const pieceTrack = (name) => new EventTrack(events.onsets[`drums/${name}`], { minStrength: 0.3 });

  it('density: a piece hit more often than its reference rate is dimmed, never brightened', () => {
    const D = B.density;
    const hits = (n, dt) => ({ events: Array.from({ length: n }, (_, i) => ({ t: i * dt, strength: 1 })) });
    // 100 s span: snare 4 hits/s (vs 1.06) dims, kick 1 hit/s (< 1.62) stays at 1
    const dim = densityDim({ snare: hits(401, 0.25), kick: hits(101, 1) }, D);
    expect(dim.kick).toBe(1);
    expect(dim.snare).toBeCloseTo(Math.max(D.floor, (D.rate.snare / 4.01) ** D.power), 9);
    expect(dim.snare).toBeLessThan(0.5);
    const track = new BeamTrack({ snare: hits(401, 0.25), kick: hits(101, 1) });
    const snareAlpha = Math.max(...beamsAt(track, 10 + B.attack).beams.filter((x) => x.piece === 'snare' && x.landed).map((x) => x.alpha));
    expect(snareAlpha).toBeCloseTo(dim.snare, 2); // the beam that just landed
  });

  it('density: Stop This Flame (the reference) keeps full brightness', () => {
    const dim = densityDim(Object.fromEntries(Object.keys(B.pieces).map((p) => [p, new EventTrack(events.onsets[`drums/${p}`] ?? [], { minStrength: DEFAULT_MIN[p] })])), B.density);
    for (const v of Object.values(dim)) expect(v).toBeGreaterThan(0.97);
  });

  it('kick resonance: 0 at the hit, first maximum ~27-31 ms later, rings and settles', () => {
    expect(kickImpulse(0)).toBe(0);
    expect(kickImpulse(-0.01)).toBe(0);
    const tp = kickPeakTime();
    expect(tp).toBeGreaterThan(0.025);
    expect(tp).toBeLessThan(0.032);
    let best = 0;
    let bestTau = 0;
    for (let tau = 0; tau < 0.2; tau += 0.0005) {
      if (kickImpulse(tau) > best) [best, bestTau] = [kickImpulse(tau), tau];
    }
    expect(Math.abs(bestTau - tp)).toBeLessThan(0.001);
    expect(kickImpulse(tp + 1 / (2 * K.freq))).toBeLessThan(0); // rebound half a period later
    expect(Math.abs(kickImpulse(0.6))).toBeLessThan(0.01); // settled
  });

  it('a run of hits lands in a row inside the piece sector; a pause starts a new row elsewhere', () => {
    const p = B.pieces.hh;
    const run = [10, 10.12, 10.25, 10.37, 10.5, 10.62]; // < runGap apart
    const times = [...run, 12, 12.1]; // pause, then a new run
    const xy = beamSpots(times, p, B.runGap, 1);
    const a0 = (p.sector[0] * Math.PI) / 180;
    const a1 = (p.sector[1] * Math.PI) / 180;
    for (const [x, z] of xy) {
      const r = Math.hypot(x, z);
      expect(r).toBeGreaterThanOrEqual(p.r[0] - 1e-9);
      expect(r).toBeLessThanOrEqual(p.r[1] + 1e-9);
      let a = Math.atan2(z, x);
      if (a < a0 - 1e-9) a += 2 * Math.PI;
      expect(a).toBeGreaterThanOrEqual(a0 - 1e-9);
      expect(a).toBeLessThanOrEqual(a1 + 1e-9);
    }
    // consecutive hits of the run are about one step apart (in a row)
    for (let i = 1; i < run.length; i++) {
      const d = Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
      expect(d).toBeGreaterThan(p.step * 0.5);
      expect(d).toBeLessThan(p.step * 1.6);
    }
    // the new run does not continue from the last spot
    const jump = Math.hypot(xy[run.length][0] - xy[run.length - 1][0], xy[run.length][1] - xy[run.length - 1][1]);
    expect(jump).not.toBeCloseTo(p.step, 2);
  });

  it('a beam falls from the sky and lands exactly at the hit, then stands and fades with a ripple', () => {
    const track = new BeamTrack({ snare: new EventTrack([{ t: 10, strength: 1 }]) });
    const p = B.pieces.snare;
    const fall = (B.sky - B.drop) / B.fallSpeed;
    expect(beamsAt(track, 10 - fall - 0.05).beams).toHaveLength(0); // still above the sky
    const mid = beamsAt(track, 10 - fall / 2).beams[0];
    expect(mid.landed).toBe(false);
    expect(mid.y0).toBeCloseTo((fall / 2) * B.fallSpeed, 6); // head half way down
    const near = beamsAt(track, 10 - 0.001).beams[0];
    expect(near.y0).toBeCloseTo(0.001 * B.fallSpeed, 6); // reaches the plane at the hit
    const landed = beamsAt(track, 10 + B.attack);
    expect(landed.beams[0].landed).toBe(true);
    expect(landed.beams[0].alpha).toBeCloseTo(1, 6);
    expect(landed.ripples).toHaveLength(1);
    const later = beamsAt(track, 10 + 2 * p.tau);
    expect(later.beams[0].alpha).toBeLessThan(0.2);
    expect(later.ripples[0].radius).toBeGreaterThan(landed.ripples[0].radius);
    expect(beamsAt(track, 10 + Math.max(7 * p.tau, p.rippleLife) + 0.01).beams).toHaveLength(0);
  });

  it('landing pops a flash, and particles burst out and float up, fading', () => {
    const track = new BeamTrack({ kick: new EventTrack([{ t: 10, strength: 1 }]) });
    const im = B.impact;
    const n = B.pieces.kick.bits;
    expect(beamsAt(track, 9.99).glows).toHaveLength(0); // nothing before landing
    const g0 = beamsAt(track, 10 + B.attack).glows;
    expect(g0).toHaveLength(1 + n); // flash + particles
    const flash0 = g0[0];
    const g1 = beamsAt(track, 10 + 0.5).glows; // flash gone (fast), particles still there
    expect(g1).toHaveLength(n);
    for (let j = 0; j < n; j++) {
      expect(g1[j].y).toBeGreaterThan(g0[1 + j].y); // floating up
      expect(Math.hypot(g1[j].x - flash0.x, g1[j].z - flash0.z)).toBeGreaterThan(Math.hypot(g0[1 + j].x - flash0.x, g0[1 + j].z - flash0.z)); // spread out
    }
    expect(beamsAt(track, 10 + 1.2).glows[0].alpha).toBeLessThan(g1[0].alpha);
    expect(beamsAt(track, 10 + im.life + 0.01).glows).toHaveLength(0);
  });

  it('pieces differ in width; the kick column throbs (second-order) after landing', () => {
    const widths = Object.values(B.pieces).map((p) => p.width);
    expect(new Set(widths).size).toBe(widths.length);
    const track = new BeamTrack({ kick: new EventTrack([{ t: 10, strength: 1 }]) });
    const tp = kickPeakTime();
    const w1 = beamsAt(track, 10 + tp).beams[0].width;
    const w2 = beamsAt(track, 10 + tp + 1 / (2 * K.freq)).beams[0].width;
    expect(w1).toBeGreaterThan(w2); // thick, then thinner on the rebound
  });

  it('beams depend only on t (same before and after seeks)', () => {
    const track = new BeamTrack(Object.fromEntries(['kick', 'snare', 'hh'].map((p) => [p, pieceTrack(p)])));
    const order = [11.3, 10.6, 90, 11.3, 10.6];
    const r = order.map((t) => beamsAt(track, t));
    expect(r[3]).toEqual(r[0]);
    expect(r[4]).toEqual(r[1]);
    expect(r[0].beams.length).toBeGreaterThan(0);
  });

  it('kick throws the resting ball, capped', () => {
    const flat = () => 0.3;
    const strong = new EventTrack([{ t: 5, strength: 9 }]);
    const b = new SummitBall(flat, GARDEN.ball, { kicks: strong });
    let top = 0;
    for (let t = 4; t < 7; t += 1 / 60) {
      b.step(t);
      top = Math.max(top, b.air);
    }
    const vmax = K.ballImpulseMax;
    expect(top).toBeGreaterThan(0.05);
    expect(top).toBeLessThanOrEqual((vmax * vmax) / (2 * GARDEN.ball.gravity) + 1e-3);
  });

  it('record turn locked to the downbeats', () => {
    const d = [1, 3, 5, 7];
    const R = GARDEN.record;
    const perBar = (2 * Math.PI * 4) / R.beatsPerTurn;
    expect(recordFrame(0, R, barPos(d, 3)).angle - recordFrame(0, R, barPos(d, 1)).angle).toBeCloseTo(perBar, 9);
    expect(barPos(d, 4)).toBeCloseTo(1.5, 9);
  });
});
