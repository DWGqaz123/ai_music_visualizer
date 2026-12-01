import { compileValue } from '../scene/evaluate.js';
import { GARDEN } from './gardenState.js';

// The output belongs to this compiled ring. The renderer consumes it before the next sample.
export function compileHarmonicRing(element, path) {
  const compile = (value, fallback, key) => compileValue(value ?? fallback, { fallback, path: `${path}.${key}` });
  const vector = (items, key, defaults = []) => items.map((v, i) => compile(v, defaults[i] ?? 0, `${key}[${i}]`));
  const position = vector(element.transform?.position ?? GARDEN.vocal.center, 'transform.position', GARDEN.vocal.center);
  const rotate = (element.transform?.rotate ?? []).map(({ angle }, i) => compile(angle, 0, `transform.rotate[${i}].angle`));
  const harmonics = vector(element.harmonics ?? [], 'harmonics');
  const gain = compile(element.gain, 1, 'gain');
  const light = compile(element.light, 0.04, 'light');
  const phase = compile(element.phase, 0, 'phase');
  const tube = compile(element.tube, GARDEN.vocal.tube, 'tube');
  const out = { position: [0, 0, 0], rotate: rotate.map(() => 0), harmonics: harmonics.map(() => 0), gain: 1, light: 0, phase: 0, tube: 0 };
  return (frame, time) => {
    for (let i = 0; i < position.length; i++) out.position[i] = position[i](frame, time);
    for (let i = 0; i < rotate.length; i++) out.rotate[i] = rotate[i](frame, time);
    for (let i = 0; i < harmonics.length; i++) out.harmonics[i] = harmonics[i](frame, time);
    out.gain = gain(frame, time);
    out.light = light(frame, time);
    out.phase = phase(frame, time);
    out.tube = tube(frame, time);
    return out;
  };
}

