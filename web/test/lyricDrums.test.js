// The drums on the lyric wall (src/lyrics/drums.js): the current line's kick / snare shake and the kick flash.
// Made-up drum hits.
import { describe, expect, it } from 'vitest';
import { BeamTrack, GARDEN, kickImpulse } from '../src/garden/gardenState.js';
import { lyricDrumsAt } from '../src/lyrics/drums.js';

const hits = (times, strength = 1) => ({ events: times.map((t) => ({ t, strength })) });
// a track of the pieces given (the others empty)
const track = (pieces) => new BeamTrack(Object.fromEntries(['kick', 'snare', 'toms', 'hh', 'ride', 'crash'].map((p) => [p, pieces[p] ?? hits([])])));
const every = (rate, from = 0, to = 60) => Array.from({ length: Math.floor((to - from) * rate) }, (_, i) => from + i / rate);

describe('the shake and the kick flash', () => {
  const k = GARDEN.drums.kick;
  it('a kick: up and down as the kick beams\' second-order response (8 Hz, zeta 0.25); a snare: sideways', () => {
    const tr = track({ kick: hits([10, 60]), snare: hits([30]) });
    const y = (age) => lyricDrumsAt(tr, 10 + age).shake.y;
    const w = 2 * Math.PI * k.freq;
    const wd = w * Math.sqrt(1 - k.zeta ** 2);
    const T = (2 * Math.PI) / wd;
    expect(k.freq).toBe(8);
    expect(k.zeta).toBe(0.25);
    // the same shape as kickImpulse, scaled: one period later smaller by e^(-zeta w T)
    expect(y(0.02 + T) / y(0.02)).toBeCloseTo(Math.exp(-k.zeta * w * T), 6);
    expect(y(0.02) / kickImpulse(0.02)).toBeCloseTo(y(0.05) / kickImpulse(0.05), 6);
    expect(Math.abs(y(T / 2))).toBeLessThan(1e-9); // (crosses zero after half a period)
    expect(lyricDrumsAt(tr, 10.02).shake.x).toBe(0);
    expect(lyricDrumsAt(tr, 30.02).shake.y).toBe(0);
    expect(lyricDrumsAt(tr, 30.02).shake.x).toBeGreaterThan(0);
    expect(lyricDrumsAt(tr, 10.02).flash).toBeGreaterThan(1); // the kick flash
  });

  it('"Lyric shake" at 0: no shake, no kick flash; hi-hats and crashes do nothing', () => {
    const tr = track({ kick: hits(every(2)), snare: hits(every(1, 0.25)), hh: hits(every(4)), crash: hits(every(0.2)) });
    for (let t = 5; t < 20; t += 0.013) expect(lyricDrumsAt(tr, t, { shake: 0 })).toEqual({ flash: 1, shake: { x: 0, y: 0 } });
    const cymbals = track({ hh: hits(every(8)), ride: hits(every(2)), crash: hits(every(0.5)) });
    for (let t = 5; t < 20; t += 0.013) expect(lyricDrumsAt(cymbals, t)).toEqual({ flash: 1, shake: { x: 0, y: 0 } });
  });

  it('drums muted or none: nothing at all', () => {
    const tr = track({ kick: hits(every(2)), snare: hits(every(1, 0.25)), hh: hits(every(4)), crash: hits(every(0.2)) });
    const none = { flash: 1, shake: { x: 0, y: 0 } };
    for (const t of [5.01, 7.3, 12.02]) {
      expect(lyricDrumsAt(tr, t, { heard: false })).toEqual(none);
      expect(lyricDrumsAt(track({}), t)).toEqual(none);
      expect(lyricDrumsAt(null, t)).toEqual(none);
    }
  });

  it('is a function of t: the same whether played up to t or sought', () => {
    const tr = track({ kick: hits(every(2)), snare: hits(every(1, 0.25)), hh: hits(every(4)), crash: hits(every(0.2)) });
    let played;
    for (let t = 0; t <= 12; t += 1 / 60) played = lyricDrumsAt(tr, 12);
    expect(lyricDrumsAt(tr, 12)).toEqual(played);
  });
});
