// Guitar string ring (garden/guitarState.js): plucks, strums, the sectors, lead mode, mute, seeking.
import { describe, expect, it } from 'vitest';
import { EventTrack } from '../src/data/EventTrack.js';
import { STRINGS, guitarFrame, sectorAt, stringOf, stringOffset, strumDelay } from '../src/garden/guitarState.js';
import { sectorOffset } from '../src/sim/frameState.js';

// a fake guitar: every string sounds (level 0.8) from 1 s; string 2 plays G (pitch class 7)
const level = (t) => (t >= 1 ? 0.8 : 0);
const channels = (extra = {}) => (stem, name, t) => {
  if (stem !== 'guitar') return 0;
  if (name in extra) return extra[name](t);
  if (/^str_\d$/.test(name)) return level(t);
  if (name === 'str_r2_7') return t >= 1 ? 1 : 0;
  return 0;
};
const sampler = (extra) => ({ sample: channels(extra) });
const pluck = (t, dir = 1) => ({ t, strength: 1, dir });

describe('string ring state', () => {
  it('does not move before a pluck, rings after it and dies away', () => {
    const onsets = new EventTrack([pluck(2)]);
    const sum = (f) => f.modes.reduce((a, x) => a + Math.abs(x), 0);
    expect(sum(guitarFrame(1.9, { sampler: sampler(), onsets }))).toBe(0);
    const ringing = sum(guitarFrame(2.1, { sampler: sampler(), onsets }));
    const later = sum(guitarFrame(4.5, { sampler: sampler(), onsets }));
    expect(ringing).toBeGreaterThan(1);
    expect(later).toBeLessThan(ringing * 0.1);
  });

  it('higher modes die away faster (tau_n = tau_1 / n)', () => {
    const onsets = new EventTrack([pluck(2)]);
    // at a whole period of every mode (cos = 1) the modes are just their decays
    const dt = 1 / STRINGS.f1;
    const f = guitarFrame(2 + dt, { sampler: sampler(), onsets });
    const m = STRINGS.modes;
    expect(f.modes[0 * m + 0]).toBeCloseTo(0.8 * Math.exp(-dt / STRINGS.tau1), 3);
    expect(f.modes[0 * m + 2]).toBeCloseTo(0.8 * Math.exp((-dt * 3) / STRINGS.tau1), 3);
  });

  it('a down stroke reaches the low string first, an up stroke the high one', () => {
    expect(strumDelay(0, 1)).toBe(0);
    expect(strumDelay(5, 1)).toBeCloseTo(5 * STRINGS.strumStep);
    expect(strumDelay(5, -1)).toBe(0);
    const m = STRINGS.modes;
    const at = (dir) => guitarFrame(2 + 0.03, { sampler: sampler(), onsets: new EventTrack([pluck(2, dir)]) });
    const down = at(1);
    const up = at(-1);
    // 30 ms after a down stroke: strings 0..2 ring, 3..5 not yet; the other way round for an up stroke
    expect(down.modes[0 * m]).not.toBe(0);
    expect(down.modes[5 * m]).toBe(0);
    expect(up.modes[5 * m]).not.toBe(0);
    expect(up.modes[0 * m]).toBe(0);
  });

  it('a register that does not sound is not plucked', () => {
    const quiet = sampler({ str_4: () => 0 });
    const f = guitarFrame(2.2, { sampler: quiet, onsets: new EventTrack([pluck(2)]) });
    expect(f.modes.slice(4 * STRINGS.modes, 5 * STRINGS.modes).every((x) => x === 0)).toBe(true);
  });

  it('vibrates in the sector of the pitch it plays, facing the same way as the piano rings', () => {
    const off = sectorOffset(3); // the piano's front pitch class
    const f = guitarFrame(2.1, { sampler: sampler(), onsets: new EventTrack([pluck(2)]) });
    // G is 1 step round the circle of fifths (7 * 7 mod 12 = 1): its sector centre
    const g = off + (1 * 2 * Math.PI) / 12;
    expect(sectorAt(g, off).pc).toBe(7);
    expect(sectorAt(g, off).u).toBeCloseTo(0.5, 9);
    // a quarter into the sector it moves (pluck modes), a sector away (D) it does not; nor at the edges
    const in1 = Math.abs(stringOffset(f, 2, g - 0.25 * (2 * Math.PI) / 12, off));
    expect(in1).toBeGreaterThan(0.002);
    expect(stringOffset(f, 2, g + (2 * Math.PI) / 12, off)).toBe(0);
    expect(Math.abs(stringOffset(f, 2, g + 0.5 * (2 * Math.PI) / 12 - 1e-9, off))).toBeLessThan(1e-6);
    // the other strings play nothing here
    expect(stringOffset(f, 0, g, off)).toBe(0);
  });

  it('lead mode: the string of the pitch is the bright one, its sector carries the weight', () => {
    // A4 = MIDI 69: string 4 [64, 72), pitch class 9
    const lead = sampler({ pitch_midi: () => 69.2, pitch_conf: () => 0.9 });
    const f = guitarFrame(2, { sampler: lead, onsets: new EventTrack([]), lead: true });
    expect(stringOf(69.2, [40, 46, 52, 58, 64, 72, 88])).toBe(4);
    expect(f.lead).toEqual({ string: 4, pc: 9, amount: 0.9 });
    expect(f.chroma[4 * 12 + 9]).toBeGreaterThan(0.7);
    expect(Math.max(...f.glow)).toBe(f.glow[4]);
    expect(f.glow[0]).toBeLessThan(f.glow[4] * 0.5);
    // without the lead role nothing is singled out
    expect(guitarFrame(2, { sampler: lead, onsets: new EventTrack([]) }).lead).toBeNull();
  });

  it('a muted guitar rests: no plucks, no light from the strings', () => {
    const muted = { sample: () => 0 };
    const f = guitarFrame(2.1, { sampler: muted, onsets: new EventTrack([]) });
    expect(f.modes.every((x) => x === 0)).toBe(true);
    expect(f.level.every((x) => x === 0)).toBe(true);
  });

  it('is a pure function of song time: playing up to t or seeking to t gives the same strings', () => {
    const onsets = new EventTrack([pluck(1.2), pluck(1.5, -1), pluck(1.75), pluck(2.0, -1)]);
    const src = { sampler: sampler(), onsets };
    // play frame by frame (60 fps, reusing the state object as the page does), then seek to the same t
    const last = 139; // t = 2.3167 s, while four strokes ring
    let played;
    for (let k = 0; k <= last; k++) played = guitarFrame(k / 60, src, STRINGS, played);
    const t = last / 60;
    const seek = guitarFrame(t, src);
    const replay = guitarFrame(t, src);
    expect(Array.from(replay.modes)).toEqual(Array.from(seek.modes));
    const off = sectorOffset(3);
    for (let a = 0; a < 2 * Math.PI; a += 0.1) expect(stringOffset(played, 2, a, off)).toBeCloseTo(stringOffset(seek, 2, a, off), 9);
  });
});
