// The brightness curve (garden/perceive.js) and every state function it goes through: at gamma 1 the values are
// the ones from before the curve existed; at gamma 2 the brightness changes and the geometry does not.
import { describe, expect, it } from 'vitest';
import { EventTrack } from '../src/data/EventTrack.js';
import { BeamTrack, GARDEN, beamsAt, mountainColumns, mountainFrame, vocalFrame } from '../src/garden/gardenState.js';
import { guitarFrame } from '../src/garden/guitarState.js';
import { CURVE, perceive, perceiveTo } from '../src/garden/perceive.js';
import { lyricDrumsAt } from '../src/lyrics/drums.js';
import { vocalBoost } from '../src/lyrics/wall.js';
import { computePiano } from '../src/sim/frameState.js';
import { DEFAULT_PARAMS } from '../src/sim/params.js';

describe('perceive', () => {
  it('gamma 1 gives the value back; 0 and 1 stay for every gamma', () => {
    for (const x of [0, 0.01, 0.2, 0.5, 0.73, 1]) expect(perceive(x, 1)).toBe(x);
    expect(perceive(0.4)).toBe(0.4); // (the default)
    for (const g of [1, 1.5, 2.2, 3]) {
      expect(perceive(0, g)).toBe(0);
      expect(perceive(1, g)).toBe(1);
    }
  });
  it('rises with the value, and is darker in between for a larger gamma', () => {
    for (const g of [1, 1.5, 2, 3]) for (let x = 0; x < 1; x += 0.01) expect(perceive(x + 0.01, g)).toBeGreaterThan(perceive(x, g));
    expect(perceive(0.5, 2)).toBeCloseTo(0.25, 12);
    expect(perceive(0.5, 3)).toBeLessThan(perceive(0.5, 2));
  });
  it('limits values outside 0..1', () => {
    for (const g of [1, 2]) {
      expect(perceive(-0.3, g)).toBe(0);
      expect(perceive(1.7, g)).toBe(1);
    }
  });
  it('perceiveTo: the same up to another top value', () => {
    for (const x of [0, 0.4, 1, 1.5]) expect(perceiveTo(x, 1.5, 1)).toBe(x);
    expect(perceiveTo(1.5, 1.5, 2)).toBe(1.5);
    expect(perceiveTo(0.75, 1.5, 2)).toBeCloseTo(0.375, 12);
    expect(perceiveTo(2, 1.5, 2)).toBe(2); // (above the top: as it is)
  });
  it('the panel: 1 to 3, unchanged by default', () => expect(CURVE).toEqual({ min: 1, max: 3, step: 0.05, value: 1 }));
});

// features that change in time, all inside 0..1
const wave = (k) => (t) => 0.5 + 0.45 * Math.sin(t * (1.3 + k) + k);
const sampler = {
  sample: (stem, name, t) => {
    if (name === 'pitch_midi') return 60 + 5 * Math.sin(t);
    const k = [...`${stem}${name}`].reduce((a, c) => a + c.charCodeAt(0), 0) % 17;
    return wave(k)(t);
  },
};
const TIMES = [0.3, 1.1, 2.05, 2.4, 3.7, 5.2];

describe('the curve in the state functions', () => {
  it('bass peaks: brightness through the curve, heights not', () => {
    const cols = mountainColumns();
    const levels = Float32Array.from({ length: 24 }, (_, k) => (k * 0.37) % 1);
    const before = mountainFrame(cols, levels); // (no gamma: as before the curve)
    const one = mountainFrame(cols, levels, GARDEN.mountain, { height: null, glow: null }, 1);
    const two = mountainFrame(cols, levels, GARDEN.mountain, { height: null, glow: null }, 2);
    expect(one).toEqual(before);
    expect(two.height).toEqual(before.height);
    let changed = 0;
    before.glow.forEach((g, k) => {
      expect(two.glow[k]).toBeCloseTo(g * g, 6);
      if (Math.abs(two.glow[k] - g) > 1e-3) changed++;
    });
    expect(changed).toBeGreaterThan(cols.length / 2);
  });

  it('vocal rings: glowLevel and glowEnv through the curve, everything else as it is', () => {
    for (const t of TIMES) {
      const one = vocalFrame(t, sampler, 60, GARDEN.vocal, 'vocals', 1);
      const two = vocalFrame(t, sampler, 60, GARDEN.vocal, 'vocals', 2);
      expect(one).toEqual(vocalFrame(t, sampler, 60));
      expect(one.glowLevel).toBe(one.level); // (what the ring's colour used before the curve)
      expect(one.glowEnv).toBe(one.env);
      expect(two.glowLevel).toBeCloseTo(one.level ** 2, 12);
      expect(two.glowEnv).toBeCloseTo(one.env ** 2, 12);
      const { glowLevel: a, glowEnv: b, ...geometry2 } = two;
      const { glowLevel: c, glowEnv: d, ...geometry1 } = one;
      expect(geometry2).toEqual(geometry1); // level (the tube), amps, lift, spin…
    }
  });

  const hit = (t, strength) => ({ t, strength });
  const tracks = (kick, snare = []) => Object.fromEntries(['kick', 'snare', 'toms', 'hh', 'ride', 'crash'].map((p) => [p, new EventTrack(p === 'kick' ? kick : p === 'snare' ? snare : [])]));
  const kicks = [hit(10, 0.5), hit(10.6, 0.8), hit(11.2, 1.3), hit(11.8, 0.3)];

  it('drum beams: the hit strength through the curve, the density factor and the shapes not', () => {
    const one = new BeamTrack(tracks(kicks), GARDEN.drums.beams, 1);
    const two = new BeamTrack(tracks(kicks), GARDEN.drums.beams, 2);
    one.events.forEach((e, i) => {
      expect(e.a).toBe(Math.min(1, e.s) * one.dim[e.piece]); // (as before the curve)
      expect(two.events[i].a).toBeCloseTo(Math.min(1, e.s) ** 2 * two.dim[e.piece], 12);
    });
    expect(new BeamTrack(tracks(kicks)).events).toEqual(one.events);
    // live, and with a manual piece factor
    const live = new BeamTrack(tracks(kicks));
    live.setCurve(2);
    expect(live.events).toEqual(two.events);
    live.setDim('kick', 0.5);
    expect(live.events[0].a).toBeCloseTo(0.5 ** 2 * 0.5, 12);
    live.setCurve(1);
    expect(live.events[0].a).toBeCloseTo(0.5 * 0.5, 12);
    // the picture: alphas change, places and sizes do not
    for (const t of [9.9, 10.05, 10.7, 11.3]) {
      const a = beamsAt(one, t);
      const b = beamsAt(two, t);
      const shape = (x) => ({ ...x, alpha: 0 });
      for (const k of ['beams', 'ripples', 'glows']) expect(b[k].map(shape)).toEqual(a[k].map(shape));
      expect(b.beams.length).toBeGreaterThan(0); // (before it lands: the falling beam only)
      if (t > 10) expect(b.ripples.length * b.glows.length).toBeGreaterThan(0);
      expect(b.beams[0].alpha).toBeLessThan(a.beams[0].alpha);
    }
  });

  it('lyrics: the kick flash through the curve, the shake not; the voice through the curve', () => {
    const tr = new BeamTrack(tracks(kicks, [hit(10.3, 0.6)]));
    let dimmer = 0;
    for (let t = 10; t < 12.5; t += 0.013) {
      const before = lyricDrumsAt(tr, t);
      const one = lyricDrumsAt(tr, t, { gamma: 1 });
      const two = lyricDrumsAt(tr, t, { gamma: 2 });
      expect(one).toEqual(before);
      expect(two.shake).toEqual(before.shake);
      expect(two.flash).toBeLessThanOrEqual(before.flash);
      if (two.flash < before.flash - 1e-4) dimmer++;
    }
    expect(dimmer).toBeGreaterThan(10);
    for (const v of [0, 0.3, 0.8, 1]) expect(vocalBoost(v, 1, undefined, 1)).toBe(vocalBoost(v));
    expect(vocalBoost(0.5, 1, undefined, 2)).toBeCloseTo(0.8 + 0.6 * 0.25, 12);
    expect(vocalBoost(0, 1, undefined, 2)).toBeCloseTo(0.8, 12); // (the ends stay)
    expect(vocalBoost(1, 1, undefined, 2)).toBeCloseTo(1.4, 12);
  });

  it('guitar strings: level and excitation through the curve, the floor and the vibration not', () => {
    const onsets = new EventTrack([{ t: 2, strength: 0.9, dir: 1 }]);
    const src = { sampler, onsets };
    for (const t of TIMES) {
      const before = guitarFrame(t, src);
      const one = guitarFrame(t, src, undefined, null, 1);
      const two = guitarFrame(t, src, undefined, null, 2);
      expect(one).toEqual(before);
      expect(one.glowLevel).toEqual(one.level);
      for (const k of ['level', 'chroma', 'modes', 'distortion', 'lead']) expect(two[k]).toEqual(one[k]);
      two.glow.forEach((g, i) => {
        expect(g).toBeLessThanOrEqual(one.glow[i]);
        expect(g).toBeGreaterThanOrEqual(0.06 - 1e-7); // the floor is not dimmed
        expect(two.glowLevel[i]).toBeCloseTo(one.level[i] ** 2, 6);
      });
      expect(Math.max(...one.glow.map((g, i) => g - two.glow[i]))).toBeGreaterThan(0.01);
    }
    // silent: the floor alone, for every gamma
    const silent = guitarFrame(1, { sampler: { sample: () => 0 }, onsets: new EventTrack([]) }, undefined, null, 2.5);
    silent.glow.forEach((g) => expect(g).toBeCloseTo(0.06, 6));
  });

  it('piano rings: the level and the notes\' velocities as brightness, the notes themselves not', () => {
    const notes = [{ start: 1.9, velocity: 100, fifths: 3, ring: 1 }, { start: 1.2, velocity: 40, fifths: 7, ring: 0 }];
    const piano = { recent: () => notes, activation: () => new Float32Array(36) };
    const params = DEFAULT_PARAMS;
    const before = computePiano(2, { sampler, piano, params });
    const one = computePiano(2, { sampler, piano, params, gamma: 1 });
    const two = computePiano(2, { sampler, piano, params, gamma: 2 });
    expect(one).toEqual(before);
    expect(one.glowLevel).toBe(one.level);
    expect(one.notes.glow).toEqual(one.notes.vel);
    expect(two.glowLevel).toBeCloseTo(one.level ** 2, 12);
    expect(two.notes.glow[0]).toBeCloseTo((100 / 127) ** 2, 12);
    expect(two.notes.glow[1]).toBeCloseTo((40 / 127) ** 2, 12);
    const { glowLevel: a, notes: n2, ...rest2 } = two;
    const { glowLevel: b, notes: n1, ...rest1 } = one;
    expect(rest2).toEqual(rest1);
    expect({ ...n2, glow: 0 }).toEqual({ ...n1, glow: 0 });
  });
});
