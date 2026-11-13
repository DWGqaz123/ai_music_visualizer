// The two vocal rings of a duet (garden/gardenState.js vocalFrame / vocal2Params, sources/deep.js duetLabels).
import { describe, expect, it } from 'vitest';
import { GARDEN, vocal2Params, vocalFrame } from '../src/garden/gardenState.js';
import { duetLabels } from '../src/sources/deep.js';

// two singers: vocals at MIDI 52 (heard), vocals2 at 57 (heard from 2 s), both sure of their pitch
const sampler = (silent2Before = 0) => ({
  sample: (stem, name, t) => {
    const on = stem === 'vocals' || t >= silent2Before;
    if (name === 'level') return on ? 1 : 0;
    if (name === 'env_fast') return on ? 0.8 : 0;
    if (name === 'pitch_midi') return stem === 'vocals' ? 52 : 57;
    if (name === 'pitch_conf') return 1;
    if (name.startsWith('as_a')) return 0.5;
    return 0;
  },
});
const ref = (52 + 57) / 2; // the common reference: the mean of the two medians

describe('duet rings', () => {
  it('the height difference of the two rings is the sung interval', () => {
    const v2 = vocal2Params();
    const a = vocalFrame(3, sampler(), ref, GARDEN.vocal, 'vocals');
    const b = vocalFrame(3, sampler(), ref, v2, 'vocals2');
    expect(b.lift - a.lift).toBeCloseTo(5 * GARDEN.vocal.pitchLift, 9);
  });

  it('a singer who is not singing leaves the ring still', () => {
    const b = vocalFrame(1, sampler(2), ref, vocal2Params(), 'vocals2');
    expect(b.level).toBe(0);
    expect(b.lift).toBe(0);
    expect(b.amps.every((x) => x === 0)).toBe(true);
  });

  it('the second ring: same size, tilted and turning the other way', () => {
    const v = GARDEN.vocal;
    const v2 = vocal2Params();
    expect(v2.radius).toBe(v.radius);
    expect(v2.tilt).toEqual([-v.tilt[0], v.tilt[1], -v.tilt[2]]);
    expect(v2.spin).toBe(-v.spin);
    expect(v2.tumble).toBe(-v.tumble);
    expect(v2.color).toEqual([1.0, 0.2, 0.25]); // bright red
    expect(vocalFrame(10, sampler(), ref, v2, 'vocals2').spin).toBeCloseTo(-vocalFrame(10, sampler(), ref, v, 'vocals').spin, 9);
  });

  it('is a pure function of song time: played up to t or sought to t, the same rings', () => {
    const s = sampler(2);
    let played;
    for (let k = 0; k <= 180; k++) played = vocalFrame(k / 60, s, ref, vocal2Params(), 'vocals2');
    expect(vocalFrame(3, s, ref, vocal2Params(), 'vocals2')).toEqual(played);
  });

  it('names the singers in the stem strip', () => {
    expect(duetLabels({ vocals: 'female vocals', vocals2: 'male vocals', guitar: 'guitar' })).toEqual({ vocals: 'Female vocals → vocal ring', vocals2: 'Male vocals → vocal ring 2' });
    expect(duetLabels({})).toEqual({});
  });
});
