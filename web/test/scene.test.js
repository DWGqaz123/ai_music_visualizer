import { describe, expect, it, vi } from 'vitest';
import trio from '../../docs/scene-format/examples/garden-trio.soundscape.json';
import { compileValue } from '../src/scene/evaluate.js';
import { ribbonSurface, ribbonVertices } from '../src/scene/ribbon.js';
import { SIGNALS, bindSignals, readSignal } from '../src/scene/signals.js';
import { parseScene, validateScene } from '../src/scene/validate.js';

const fixture = () => structuredClone(trio);
const ring = (scene) => scene.elements[0];

describe('scene validation', () => {
  it('validates a ribbon and samples the same surface when seeking back', () => {
    const element = { id: 'ribbon', type: 'ribbon', source: 'vocals.envFast', length: 3.6, width: 0.36 };
    const scene = fixture();
    scene.elements.push(element);
    expect(validateScene(scene).elements.at(-1)).toEqual(element);
    const { positions } = ribbonSurface();
    ribbonVertices(positions, element, 2, 0.3);
    const first = positions.slice();
    ribbonVertices(positions, element, 8, 0.7);
    expect(positions).not.toEqual(first);
    ribbonVertices(positions, element, 2, 0.3);
    expect(positions).toEqual(first);
    element.source = 'missing.input';
    expect(() => validateScene(scene)).toThrow(/source.*unknown signal/i);
  });

  it('accepts the garden example and preserves text metadata verbatim', () => {
    const scene = fixture();
    scene.meta.name = '<img src=x onerror=alert(1)>';
    expect(parseScene(JSON.stringify(scene))).toEqual(scene);
  });

  it('round-trips layout fields on every supported layer type', () => {
    const scene = fixture();
    for (const element of scene.elements) element.layout = {
      x: -2, y: 1, z: 0.6, rotation: 25, rotationX: -20, rotationY: 40, scale: 1.5, flipX: true, flipY: false,
    };
    expect(parseScene(JSON.stringify(scene))).toEqual(scene);
  });

  it.each([
    ['unsupported version', (s) => { s.version = 1; }, /version.*update/i],
    ['wrong format', (s) => { s.format = 'another-format'; }, /format/],
    ['missing metadata', (s) => { delete s.meta; }, /meta/],
    ['long name', (s) => { s.meta.name = 'a'.repeat(81); }, /meta\.name/],
    ['camera dimensions', (s) => { s.stage.camera.position.pop(); }, /stage\.camera\.position/],
    ['stage curve range', (s) => { s.stage.curve = 4; }, /stage\.curve/],
    ['unknown field', (s) => { ring(s).script = 'test'; }, /elements\[0\]\.script/],
    ['unknown element', (s) => { ring(s).type = 'image'; }, /elements\[0\]\.type/],
    ['unknown audio shape', (s) => { s.elements.push({ id: 'shape', type: 'audio-shape', shape: 'plane', source: 'bass.envFast' }); }, /\.shape/],
    ['unknown signal', (s) => { ring(s).light = { signal: 'vocal.level' }; }, /elements\[0\]\.light\.signal.*vocal\.level/],
    ['unknown event', (s) => { s.elements[1].pieces.kick.onsets = 'bass.onsets'; }, /pieces\.kick\.onsets/],
    ['event used as a value', (s) => { ring(s).light = { signal: 'drums.onsets' }; }, /unknown signal/i],
    ['unknown parameter', (s) => { ring(s).gain = { param: 'missing' }; }, /gain\.param/],
    ['unknown operation', (s) => { ring(s).light = { op: 'divide', args: [1, 2] }; }, /light\.op/],
    ['wrong arity', (s) => { ring(s).light = { op: 'sub', args: [1] }; }, /light\.args/],
    ['invalid number', (s) => { ring(s).radius = Infinity; }, /radius/],
    ['invalid colour', (s) => { ring(s).color = '#fff'; }, /color/],
    ['invalid ID', (s) => { ring(s).id = 'Vocal ring'; }, /elements\[0\]\.id/],
    ['invalid rotation axis', (s) => { ring(s).transform.rotate[0].axis = 'yaw'; }, /rotate\[0\]\.axis/],
    ['nonpositive layout scale', (s) => { ring(s).layout = { scale: 0 }; }, /layout\.scale/],
    ['nonboolean layout flip', (s) => { s.elements[1].layout = { flipY: 1 }; }, /layout\.flipY/],
    ['nonboolean layer visibility', (s) => { ring(s).layer = { hidden: 'true' }; }, /layer\.hidden/],
    ['empty layer name', (s) => { ring(s).layer = { name: '' }; }, /layer\.name/],
    ['out-of-range layout rotation', (s) => { s.elements[2].layout = { rotation: 200 }; }, /layout\.rotation/],
    ['out-of-range layout depth', (s) => { ring(s).layout = { z: 9 }; }, /layout\.z/],
    ['out-of-range layout tilt', (s) => { ring(s).layout = { rotationY: 181 }; }, /layout\.rotationY/],
    ['too many harmonics', (s) => { ring(s).harmonics = Array(9).fill(0); }, /harmonics/],
    ['negative delay', (s) => { ring(s).light = { signal: 'vocals.level', delay: -1 }; }, /light\.delay/],
    ['invalid hold', (s) => { ring(s).visibility.hold = -1; }, /visibility\.hold/],
    ['zero smoothing window', (s) => { ring(s).light = { op: 'smooth', seconds: 0, of: 0 }; }, /light\.seconds/],
    ['nested smooth', (s) => { ring(s).light = { op: 'smooth', seconds: 1, of: { op: 'smooth', seconds: 1, of: 0 } }; }, /smooth.*nest/i],
    ['duplicate element', (s) => { s.elements[1].id = ring(s).id; }, /elements\[1\]\.id/],
    ['duplicate parameter', (s) => { s.params.push(s.params[0]); }, /params\[1\]\.id/],
    ['invalid parameter range', (s) => { s.params[0].value = 3; }, /params\[0\]\.value/],
    ['too many parameters', (s) => { s.params = Array(33).fill(s.params[0]); }, /params/],
    ['duplicate garden part', (s) => { s.elements.push({ id: 'second-ball', type: 'garden', part: 'ball' }); }, /part.*duplicate/i],
    ['ball without mountain', (s) => { s.elements = s.elements.filter((e) => e.part !== 'mountain'); }, /ball.*mountain/i],
    ['garden visibility', (s) => { s.elements.at(-1).visibility = { while: 'vocals.level' }; }, /visibility/],
    ['guitar string count', (s) => { s.elements[2].radii.pop(); }, /radii/],
    ['guitar part requirement', (s) => { s.elements[2].stem = 'bass'; }, /elements\[2\]\.stem/],
    ['non-integral drum shards', (s) => { s.elements[1].pieces.kick.bits = 1.5; }, /pieces\.kick\.bits/],
    ['element count', (s) => { s.elements = Array(65).fill(s.elements[0]); }, /elements/],
    ['value depth', (s) => {
      ring(s).light = Array.from({ length: 13 }).reduce((of) => ({ op: 'abs', args: [of] }), 1);
    }, /depth/i],
    ['value node count', (s) => {
      ring(s).light = { op: 'add', args: Array(8).fill({ op: 'add', args: Array(8).fill(1) }) };
    }, /64 nodes/i],
    ['total value nodes', (s) => {
      const light = { op: 'add', args: Array(7).fill({ op: 'add', args: Array(8).fill(1) }) };
      s.elements = Array.from({ length: 32 }, (_, i) => ({ type: 'harmonic-ring', id: `ring-${i}`, radius: 1, tube: 0.1, light }));
    }, /2000 nodes/i],
  ])('rejects %s', (_, mutate, error) => {
    const scene = fixture();
    mutate(scene);
    expect(() => validateScene(scene)).toThrow(error);
  });

  it('rejects oversize UTF-8 input, malformed JSON, and dangerous dictionary keys', () => {
    expect(() => parseScene('弦'.repeat(90_000))).toThrow(/256 KB/);
    expect(() => parseScene('{')).toThrow(/JSON/);
    const text = JSON.stringify(trio).replace('"kick":{', '"__proto__":{');
    expect(() => parseScene(text)).toThrow(/__proto__/);
  });
});

describe('scene values and signal mapping', () => {
  const sampler = {
    has: (stem, channel) => (
      (stem === 'vocals' && channel === 'level') ||
      (stem === 'guitar' && /^str_[0-5]$/.test(channel))
    ),
    sample: (stem, channel, time) => (stem === 'guitar' ? Number(channel.at(-1)) / 10 : time),
  };
  const frame = ({ source = sampler, ...options } = {}) => ({
    readers: bindSignals(source), audible: () => true, curve: 1.8, params: { scale: 2 }, ...options,
  });

  it('maps channel names and retains source information', () => {
    const ctx = frame({ vocalPitchRef: 62, beatPosition: (t) => t * 2, barPosition: (t) => t / 2 });
    expect(SIGNALS['vocals.level'].sources).toEqual(['instant', 'deep']);
    expect(SIGNALS['guitar.stringMax'].sources).toEqual(['deep']);
    expect(readSignal('guitar.stringMax', ctx, 2)).toBe(0.5);
    expect(readSignal('vocals.envFast', ctx, 2, 0.3)).toBe(0.3);
    expect(readSignal('song.vocalPitchRef', ctx, 2)).toBe(62);
    expect(readSignal('beat.position', ctx, 2)).toBe(4);
    expect(readSignal('bar.position', ctx, 2)).toBe(1);
  });

  it('honors channel availability, zeroing muted tracks and preserving fade samples', () => {
    const ctx = frame({ audible: () => false });
    expect(readSignal('vocals.level', ctx, 0.7, 9)).toBe(0);
    expect(readSignal('vocals.level', ctx, 0.7, 9, 'fade')).toBe(0.7);
    expect(readSignal('vocals.envFast', ctx, 0.7, 9)).toBe(9);
    const limited = { ...sampler, has: (s, n) => sampler.has(s, n) && n !== 'str_4' };
    expect(readSignal('guitar.stringMax', frame({ source: limited }), 0, 9)).toBe(9);
  });

  it('evaluates delay, eight-point smoothing and parameters as functions of song time', () => {
    const expression = { op: 'mul', args: [
      { op: 'smooth', seconds: 0.7, of: { signal: 'vocals.level', delay: 0.2 } },
      { param: 'scale' },
    ] };
    const evaluate = compileValue(expression);
    const ctx = frame();
    expect(evaluate(ctx, 1)).toBeCloseTo(0.9, 14);
    expect(evaluate(ctx, 0)).toBe(0);
    expect(evaluate(ctx, 1)).toBeCloseTo(0.9, 14);
  });

  it.each([
    ['add', [2, -3, 4], 3], ['mul', [2, -3, 4], -24], ['min', [2, -3, 4], -3],
    ['max', [2, -3, 4], 4], ['sub', [2, -3], 5], ['abs', [-3], 3],
    ['sin', [Math.PI / 2], 1], ['cos', [0], 1], ['clamp', [6, -1, 4], 4],
    ['map', [2, 0, 1, 2, -2], -2], ['map', [3, 1, 1, 2, 5], 2],
    ['pow', [-3, 2], 0], ['perceive', [0.5], 0.5 ** 1.8],
  ])('evaluates %s', (op, args, result) => {
    expect(compileValue({ op, args })(frame(), 0)).toBeCloseTo(result, 14);
  });

  it('uses the property default and warns only once about a non-finite result', () => {
    const warn = vi.fn();
    const evaluate = compileValue({ op: 'pow', args: [0, -1] }, { fallback: 0.1, path: 'elements[0].tube', warn });
    expect(evaluate(frame(), 2)).toBe(0.1);
    expect(evaluate(frame(), 3)).toBe(0.1);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('elements[0].tube'));
  });
});
