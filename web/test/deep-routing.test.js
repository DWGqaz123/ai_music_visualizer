// Deep layer routing on the page: names of stand-in instruments, piano rings from a stem's pitch classes.
import { describe, expect, it } from 'vitest';
import { pianoFromStem, ringsFromStem, stemLabels, withFallback } from '../src/sources/deep.js';

describe('stem labels', () => {
  it('names a stand-in by its instrument and what it draws; a role played by its own instrument keeps its name', () => {
    expect(stemLabels({ piano: 'other', vocals: 'vocals', bass: 'bass' })).toEqual({ piano: 'Other → piano rings' });
    expect(stemLabels(undefined)).toEqual({});
  });

  it('always says what the guitar draws: its element is new', () => {
    expect(stemLabels({ piano: 'piano', guitar: 'guitar' })).toEqual({ guitar: 'Guitar → string ring' });
  });
});

describe('piano rings from a stem', () => {
  // a fake sampler: 8 s at 86 fps; the middle ring plays G (pitch class 7) from 2 s, silence before
  const fps = 44100 / 512;
  const frames = Math.round(8 * fps);
  const sampler = {
    frames,
    frameRate: fps,
    has: (stem, name) => stem === 'piano' && name.startsWith('ring_'),
    sample: (stem, name, t) => (name === 'ring_r1_7' && t >= 2 ? 1 : name === 'ring_r1_0' && t >= 2 ? 0.05 : 0),
  };

  it('lights the ring and pitch class that sound, and strikes a hammer pulse when they start', () => {
    const track = ringsFromStem(sampler, 'piano');
    expect(track).not.toBeNull();
    const before = track.activation(1);
    const after = track.activation(4);
    expect(Math.max(...before)).toBe(0);
    // ring 1, circle-of-fifths position of G = 7 * 7 mod 12 = 1
    const g = 1 * 12 + 1;
    expect(after[g]).toBeGreaterThan(0.2);
    expect(after[g]).toBe(Math.max(...after));
    const pulses = track.recent(4, 5);
    expect(pulses.length).toBeGreaterThan(0);
    expect(pulses.at(-1)).toMatchObject({ ring: 1, fifths: 1 });
    expect(pulses.at(-1).start).toBeGreaterThan(1.9);
    expect(pulses.at(-1).start).toBeLessThan(2.4);
  });

  it('is not made without the pitch-class channels', () => {
    expect(ringsFromStem({ ...sampler, has: () => false }, 'piano')).toBeNull();
  });
});

describe('piano channels from a stand-in stem', () => {
  it('reads the tonal direction the garden asks of the piano from the stem behind it', () => {
    const own = { 'other/tonal_all_re': 0.5, 'other/register_all': 0.7, 'piano/level': 0.2 };
    const base = { frames: 10, frameRate: 86, has: (s, n) => `${s}/${n}` in own, sample: (s, n) => own[`${s}/${n}`], channel: (s, n) => [own[`${s}/${n}`]] };
    const s = pianoFromStem(base, 'other');
    expect(s.sample('piano', 'midi_tonal_re', 1)).toBe(0.5);
    expect(s.sample('piano', 'midi_register_all', 1)).toBe(0.7);
    expect(s.has('piano', 'midi_tonal_im')).toBe(false); // not there: the instant layer's
    expect(s.sample('piano', 'level', 1)).toBe(0.2);
  });
});

describe('missing parts of a deep analysis', () => {
  const deepOwn = { 'bass/level': 0.4 };
  const instOwn = { 'bass/level': 0.9, 'vocals/level': 0.8, 'piano/midi_tonal_re': 0.5, 'drums/level': 0.7 };
  const fake = (own) => ({ has: (s, n) => `${s}/${n}` in own, sample: (s, n) => own[`${s}/${n}`], channel: (s, n) => [own[`${s}/${n}`]] });
  const deep = { sampler: fake(deepOwn), events: { onsets: {} }, piano: null, missing: ['vocals', 'piano', 'drums'], guitar: { lead: true } };
  const inst = { sampler: fake(instOwn), events: { onsets: { drums: [{ t: 1, strength: 1 }] } }, piano: { from: 'mix' } };

  it('fills the mountain and the beams from the mix, keeps the vocal ring and the piano rings still', () => {
    const a = withFallback(deep, inst);
    expect(a.sampler.sample('bass', 'level', 1)).toBe(0.4); // the deep layer's own
    expect(a.sampler.sample('drums', 'level', 1)).toBe(0.7); // from the mix
    expect(a.sampler.sample('vocals', 'level', 1)).toBe(0); // no vocals: the ring rests
    expect(a.sampler.sample('piano', 'midi_tonal_re', 1)).toBe(0);
    expect(a.sampler.channel('vocals', 'pitch_midi').length).toBe(1);
    expect(a.events.onsets.drums).toHaveLength(1);
    expect(a.piano.recent(10, 4)).toEqual([]); // not the mix's rings
    expect(a.guitar).toEqual({ lead: true });
  });
});
