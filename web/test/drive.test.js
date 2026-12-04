// Music connections (scene format v1): the compiled expressions, the event envelope, the schema and the
// workbench's read-back.
import { describe, expect, it } from 'vitest';
import trio from '../../docs/scene-format/examples/garden-trio.soundscape.json';
import halo from '../../docs/scene-format/examples/pulse-halo.soundscape.json';
import example from '../../docs/scene-format/examples/music-connections.soundscape.json';
import { EventTrack } from '../src/data/EventTrack.js';
import {
  addConnection, connectionRows, freeTargets, removeConnection, setConnection, withSource,
} from '../src/community/connectionModel.js';
import { lightFor } from '../src/community/workbenchPalette.js';
import {
  BAND_LABELS, SOURCE_GROUPS, TARGETS, bandRangeLabel, driveExpression, expandDrives, expressionSize, sceneVersion,
  sourceKey, sourceOption,
} from '../src/scene/drive.js';
import { compileValue } from '../src/scene/evaluate.js';
import { bindSignals, readSignal } from '../src/scene/signals.js';
import { parseScene, validateScene } from '../src/scene/validate.js';

const sampler = {
  has: () => true,
  sample: (stem, channel, t) => {
    if (channel === 'pitch_midi') return 62 + 20 * Math.sin(t); // runs past the reference ± 12
    if (channel === 'wind_pitch') return 40 + 50 * (1 + Math.sin(t)) / 2;
    const k = channel.length + stem.length + (Number(channel.split('_')[1]) || 0);
    return 0.6 * (1 + Math.sin(1.3 * t + k)); // 0..1.2: past 1, so the clipping shows
  },
};
const tracks = {
  'drums.kick.onsets': new EventTrack([{ t: 1, strength: 0.8 }, { t: 1.5, strength: 1.4 }, { t: 3, strength: 0.5 }]),
};
const frame = (options = {}) => ({
  readers: bindSignals(sampler), audible: () => true, curve: 1.8, params: {}, vocalPitchRef: 62,
  beatPosition: (t) => 1.7 * t, barPosition: (t) => 0.43 * t, eventTrack: (name) => tracks[name] ?? null, ...options,
});
const TIMES = [0, 0.37, 1, 1.004, 1.2, 1.5, 2.2, 3.01, 5.5, 9];
const unit = (x) => Math.min(1, Math.max(0, x));
const read = (name, t) => readSignal(name, frame(), t);
const fract = (x) => x - Math.floor(x);

// the envelope written out: linear attack, exponential decay, strengths capped at 1, the sum capped at 1; hits
// older than attack + 8 decays (below e^-8) are left out
function envelope(events, t, attack = 0.01, decay = 0.3) {
  let sum = 0;
  for (const e of events) {
    const age = t - e.t;
    if (age < 0 || age > attack + 8 * decay) continue;
    sum += Math.min(1, e.strength) * (age < attack ? age / attack : Math.exp(-(age - attack) / decay));
  }
  return Math.min(1, sum);
}

// every source: its drive source and its value already mapped to 0..1 (Range: Auto)
const SOURCES = {
  loudness: [{ signal: 'bass.envFast' }, (t) => unit(read('bass.envFast', t))],
  bands: [{ bands: [4, 8] }, (t) => unit(Math.max(...[4, 5, 6, 7, 8].map((k) => read(`bass.spectrum.b${k}`, t))))],
  'vocal pitch': [{ signal: 'vocals.pitch' }, (t) => unit((read('vocals.pitch', t) - 50) / 24)],
  'saxophone pitch': [{ signal: 'saxophone.pitch' }, (t) => unit((read('saxophone.pitch', t) - 48) / 36)],
  hits: [{ events: 'drums.kick.onsets', attack: 0.01, decay: 0.3 }, (t) => envelope(tracks['drums.kick.onsets'].events, t)],
  beat: [{ phase: 'beat' }, (t) => fract(1.7 * t)],
  bar: [{ phase: 'bar' }, (t) => fract(0.43 * t)],
  timbre: [{ signal: 'vocals.contour.b3' }, (t) => unit(read('vocals.contour.b3', t))],
};

const value = (d, t, options) => compileValue(driveExpression(d))(frame(options), t);
const drive = (target, source, extra = {}) => ({
  target, source, smooth: 0, range: 'auto', curve: TARGETS[target].curve, out: [...TARGETS[target].out], ...extra,
});

describe('music connections: compiled values', () => {
  for (const [name, [source, raw]] of Object.entries(SOURCES)) {
    for (const target of Object.keys(TARGETS)) {
      it(`${name} -> ${target} equals the hand-written mapping`, () => {
        const [from, to] = TARGETS[target].out;
        const shaped = (t) => (TARGETS[target].curve === 'perceived' ? raw(t) ** 1.8 : raw(t));
        for (const t of TIMES) expect(value(drive(target, source), t)).toBeCloseTo(from + (to - from) * shaped(t), 12);
      });
    }
  }

  it('clips the input range, maps a custom range and reverses the output', () => {
    const [, raw] = SOURCES.loudness;
    const source = { signal: 'bass.envFast' };
    const custom = drive('thickness', source, { range: [0.2, 0.8] });
    const reversed = drive('brightness', source, { out: [1.5, 0.3], curve: 'linear' });
    let clipped = 0;
    for (const t of TIMES) {
      const x = read('bass.envFast', t);
      if (x > 1) clipped++;
      expect(value(custom, t)).toBeCloseTo(0.008 + 0.018 * unit((x - 0.2) / 0.6), 12);
      expect(value(reversed, t)).toBeCloseTo(1.5 - 1.2 * raw(t), 12);
    }
    expect(clipped).toBeGreaterThan(0);
    // a reversed input range runs the other way too
    expect(value(drive('ripple', source, { range: [1, 0], out: [0, 1] }), 9)).toBeCloseTo(1 - unit(read('bass.envFast', 9)), 12);
  });

  it('smooths before shaping, and the perceived curve follows the scene curve', () => {
    const source = { signal: 'vocals.envFast' };
    const smoothed = compileValue({ op: 'map', args: [{ op: 'clamp', args: [{ op: 'smooth', seconds: 0.5, of: { signal: 'vocals.envFast' } }, 0, 1] }, 0, 1, 0, 0.6] });
    for (const t of TIMES) expect(value(drive('ripple', source, { smooth: 0.5 }), t)).toBeCloseTo(smoothed(frame(), t), 12);
    const d = drive('brightness', source, { out: [0, 1] });
    expect(value(d, 2, { curve: 1 })).toBeCloseTo(unit(read('vocals.envFast', 2)), 12);
    expect(value(d, 2, { curve: 2.5 })).toBeCloseTo(unit(read('vocals.envFast', 2)) ** 2.5, 12);
  });
});

describe('music connections: hit envelope', () => {
  const d = drive('ripple', { events: 'drums.kick.onsets', attack: 0.02, decay: 0.25 }, { out: [0, 1] });
  it('is 0 before the first hit, peaks after the attack and falls with the decay', () => {
    expect(value(d, 0.99)).toBe(0);
    expect(value(d, 1.01)).toBeCloseTo(0.4, 12);
    expect(value(d, 1.02)).toBeCloseTo(0.8, 12);
    expect(value(d, 1.27)).toBeCloseTo(0.8 * Math.exp(-1), 12);
    expect(value(d, 1.52)).toBe(1); // strength 1.4 counts as 1, the sum is capped
    expect(value(d, 2.9)).toBeLessThan(0.01);
  });
  it('depends on song time only: seeking from elsewhere gives the same values', () => {
    const evaluate = compileValue(driveExpression(d));
    const ctx = frame();
    const forward = TIMES.map((t) => evaluate(ctx, t));
    const shuffled = [7, 2, 9, 0, 5, 3, 8, 1, 6, 4].map((i) => [i, evaluate(ctx, TIMES[i])]);
    for (const [i, v] of shuffled) expect(v).toBe(forward[i]);
  });
  it('is 0 when the stem is muted or the song has no such hits', () => {
    expect(value(d, 1.1, { audible: () => false })).toBe(0);
    expect(value(d, 1.1, { audible: () => false, onMute: 'fade' })).toBeGreaterThan(0);
    expect(value(drive('ripple', { events: 'drums.snare.onsets' }, { out: [0, 1] }), 1.1)).toBe(0);
  });
});

describe('music connections: expanding a scene', () => {
  const ring = () => ({ id: 'ring', type: 'harmonic-ring', color: '#b6a4ff', radius: 1.5, tube: 0.028, light: 1 });
  it('multiplies the element gain, sets the tube and the six harmonics, and keeps the input', () => {
    const scene = { ...structuredClone(halo), elements: [{ ...ring(), gain: 0.5, drive: [
      drive('brightness', { signal: 'bass.envFast' }), drive('thickness', { phase: 'beat' }), drive('ripple', { bands: [0, 3] }),
    ] }] };
    const before = structuredClone(scene);
    const [out] = expandDrives(scene).elements;
    expect(scene).toEqual(before);
    expect(out.drive).toBeUndefined();
    expect(out.gain).toEqual({ op: 'mul', args: [0.5, driveExpression(scene.elements[0].drive[0])] });
    expect(out.tube).toEqual(driveExpression(scene.elements[0].drive[1]));
    expect(out.harmonics).toEqual(Array(6).fill(driveExpression(scene.elements[0].drive[2])));
    const beams = trio.elements.find((e) => e.type === 'event-beams');
    const [expanded] = expandDrives({ elements: [{ ...beams, drive: [drive('brightness', { phase: 'bar' })] }] }).elements;
    expect(expanded.gain.args[0]).toBe(0.55); // the beams' own default brightness
    expect(expandDrives(trio)).toBe(trio);
  });
  it('stays inside the expression limits in the worst case', () => {
    const worst = drive('brightness', { bands: [0, BAND_LABELS.length - 1] }, { smooth: 2, range: [0.1, 0.9] });
    const { nodes, depth } = expressionSize({ op: 'mul', args: [1, driveExpression(worst)] });
    expect(nodes).toBeLessThanOrEqual(64);
    expect(depth).toBeLessThanOrEqual(12);
    const pitch = expressionSize({ op: 'mul', args: [1, driveExpression(drive('brightness', { signal: 'vocals.pitch' }, { smooth: 2 }))] });
    expect(pitch.depth).toBeLessThanOrEqual(12);
  });
  it('labels band ranges with hertz and note names', () => {
    expect(bandRangeLabel([2, 7])).toBe('41–82 Hz (E1–E2)');
    expect(sourceOption('bands').source).toEqual({ bands: [2, 7] });
    expect(BAND_LABELS[0]).toBe('33 Hz (C1)');
  });
});

describe('music connections: the format', () => {
  const v1 = (elementDrive, element = {}) => ({
    ...structuredClone(halo), version: 1,
    elements: [{ id: 'ring', type: 'harmonic-ring', color: '#b6a4ff', radius: 1.5, tube: 0.028, light: 1, ...element, drive: elementDrive }],
  });
  it('still reads every v0 example, and the v1 example', () => {
    expect(validateScene(structuredClone(trio))).toEqual(trio);
    expect(validateScene(structuredClone(halo))).toEqual(halo);
    expect(validateScene(structuredClone(example))).toEqual(example);
    expect(sceneVersion(trio)).toBe(0);
    expect(sceneVersion(example)).toBe(1);
  });
  it('accepts each kind of source', () => {
    const all = [
      drive('brightness', { events: 'drums.kick.onsets', attack: 0.005, decay: 1 }),
      drive('thickness', { bands: [0, 23] }, { range: [0.2, 0.7], smooth: 0.4 }),
      drive('ripple', { phase: 'bar' }, { curve: 'perceived' }),
    ];
    expect(validateScene(v1(all)).elements[0].drive).toEqual(all);
    expect(() => validateScene(v1([drive('brightness', { signal: 'saxophone.pitch' })]))).not.toThrow();
  });
  it.each([
    ['an unknown target', [{ ...drive('brightness', { signal: 'bass.envFast' }), target: 'colour' }], /target/],
    ['an unknown signal', [drive('brightness', { signal: 'bass.loudness' })], /unknown signal/],
    ['an unknown hit source', [drive('brightness', { events: 'drums.cowbell.onsets' })], /unknown event/],
    ['bands out of range', [drive('brightness', { bands: [3, 24] })], /bands/],
    ['bands the wrong way round', [drive('brightness', { bands: [8, 4] })], /bands/],
    ['two kinds of source', [drive('brightness', { signal: 'bass.envFast', phase: 'beat' })], /unknown field/],
    ['an output past the limits', [drive('thickness', { phase: 'beat' }, { out: [0, 0.2] })], /out/],
    ['a long smoothing', [drive('ripple', { phase: 'beat' }, { smooth: 3 })], /smooth/],
    ['an empty range', [drive('ripple', { phase: 'beat' }, { range: [0.5, 0.5] })], /range/],
    ['a script in a field', [{ ...drive('ripple', { phase: 'beat' }), url: 'https://example.com' }], /unknown field/],
    ['two connections to one target', [drive('ripple', { phase: 'beat' }), drive('ripple', { phase: 'bar' })], /ripple/],
    ['five connections', Array(5).fill(drive('brightness', { phase: 'beat' })), /4|items/],
  ])('rejects %s', (_, list, pattern) => {
    expect(() => validateScene(v1(list))).toThrow(pattern);
  });
  it('rejects a target the element does not have, and drives in a version 0 file', () => {
    const ribbon = { ...structuredClone(halo), version: 1, elements: [
      { id: 'ribbon', type: 'ribbon', source: 'vocals.envFast', length: 3.6, width: 0.36, drive: [drive('thickness', { phase: 'beat' })] },
    ] };
    expect(() => validateScene(ribbon)).toThrow(/thickness/);
    expect(() => validateScene({ ...v1([drive('ripple', { phase: 'beat' })]), version: 0 })).toThrow(/drive/);
  });
});

describe('music connections: the workbench', () => {
  const ring = () => ({ id: 'ring', type: 'harmonic-ring', color: '#b6a4ff', radius: 1.5, tube: 0.028, light: lightFor('bass.envFast') });
  const roundTrip = (element) => {
    const scene = { ...structuredClone(halo), elements: [element] };
    scene.version = sceneVersion(scene);
    return parseScene(JSON.stringify(scene, null, 2)).elements[0];
  };
  const shown = (element) => connectionRows(element).map(({ id, kind, drive: d, source }) => ({ id, kind, d, source }));

  it('shows a ring light as a Brightness connection and keeps writing it as light', () => {
    const element = ring();
    expect(shown(element)).toEqual([{ id: 'brightness', kind: 'light', d: { ...drive('brightness', { signal: 'bass.envFast' }), out: [0.15, 1.15] }, source: undefined }]);
    const [row] = connectionRows(element);
    setConnection(element, 'brightness', withSource(row.drive, 'vocals.envFast'));
    expect(element.light).toEqual(lightFor('vocals.envFast'));
    expect(element.drive).toBeUndefined();
    expect(freeTargets(element)).toEqual(['thickness', 'ripple']);
  });

  it('turns an edited ring light into a connection that looks the same', () => {
    const element = ring();
    const [row] = connectionRows(element);
    setConnection(element, 'brightness', withSource(row.drive, 'events:drums.kick.onsets'));
    expect(element.light).toBe(1);
    expect(element.drive).toEqual([{ ...drive('brightness', { events: 'drums.kick.onsets', attack: 0.01, decay: 0.3 }), out: [0.15, 1.15] }]);
    // the same brightness as before for the same source: 0.15 + perceive(signal), times light 1
    const again = ring();
    setConnection(again, 'brightness', { ...connectionRows(again)[0].drive, smooth: 0.001 });
    const plain = compileValue(lightFor('bass.envFast'))(frame(), 2.2);
    expect(compileValue(expandDrives({ elements: [again] }).elements[0].gain)(frame(), 2.2)).toBeCloseTo(plain, 3);
  });

  it('adds, edits and removes connections, one per target', () => {
    const element = ring();
    expect(addConnection(element, 'brightness')).toBeNull();
    addConnection(element, 'thickness', 'phase:beat');
    addConnection(element, 'ripple', 'bands');
    expect(freeTargets(element)).toEqual([]);
    expect(connectionRows(element).map((r) => r.id)).toEqual(['brightness', 'thickness', 'ripple']);
    removeConnection(element, 'brightness');
    expect(element.light).toBe(1);
    expect(freeTargets(element)).toEqual(['brightness']);
    removeConnection(element, 'thickness');
    removeConnection(element, 'ripple');
    expect(element.drive).toBeUndefined();
    const template = { ...ring(), light: { op: 'mul', args: [2, { signal: 'bass.level' }] } };
    expect(connectionRows(template)).toEqual([{ id: 'brightness', kind: 'template' }]);
    removeConnection(template, 'brightness');
    expect(template.light).toBe(1);
  });

  it('shows a ribbon input as the built-in row, which stays', () => {
    const ribbon = { id: 'ribbon', type: 'ribbon', source: 'vocals.envFast', length: 3.6, width: 0.36 };
    expect(shown(ribbon)).toEqual([{ id: 'built-in', kind: 'built-in', d: undefined, source: 'vocals.envFast' }]);
    setConnection(ribbon, 'built-in', 'guitar.distortion');
    removeConnection(ribbon, 'built-in');
    expect(ribbon.source).toBe('guitar.distortion');
    expect(freeTargets(ribbon)).toEqual(['brightness']);
  });

  it('reads back every connection with the same settings', () => {
    for (const { options } of SOURCE_GROUPS) {
      for (const { key } of options) {
        for (const target of Object.keys(TARGETS)) {
          const element = { ...ring(), light: 1 };
          addConnection(element, target, key);
          const [row] = connectionRows(element);
          const edited = { ...row.drive, smooth: 0.25, out: [TARGETS[target].out[1], TARGETS[target].out[0]] };
          setConnection(element, target, edited);
          const back = connectionRows(roundTrip(element));
          expect(back).toEqual(connectionRows(element));
          expect(sourceKey(back[0].drive.source)).toBe(key);
          expect(sourceOption(key)).not.toBeNull();
        }
      }
    }
    const lit = roundTrip(ring());
    expect(connectionRows(lit)[0].kind).toBe('light');
  });

  it('keeps the templates at version 0 and byte for byte', () => {
    for (const template of [trio, halo]) {
      const scene = structuredClone(template);
      scene.version = sceneVersion(scene);
      expect(JSON.stringify(validateScene(scene), null, 2)).toBe(JSON.stringify(template, null, 2));
    }
  });
});
