import { eventEnvelope } from '../data/EventTrack.js';
import { perceive } from '../garden/perceive.js';
import { EVENTS, readSignal } from './signals.js';

const reduce = (fn) => (args) => (frame, time) => {
  let value = args[0](frame, time);
  for (let i = 1; i < args.length; i++) value = fn(value, args[i](frame, time));
  return value;
};
const unary = (fn) => ([a]) => (frame, time) => fn(a(frame, time));
const binary = (fn) => ([a, b]) => (frame, time) => fn(a(frame, time), b(frame, time));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const operators = new Map([
  ['add', [null, reduce((a, b) => a + b)]],
  ['mul', [null, reduce((a, b) => a * b)]],
  ['min', [null, reduce(Math.min)]],
  ['max', [null, reduce(Math.max)]],
  ['sub', [2, binary((a, b) => a - b)]],
  ['abs', [1, unary(Math.abs)]],
  ['sin', [1, unary(Math.sin)]],
  ['cos', [1, unary(Math.cos)]],
  ['pow', [2, binary((a, b) => Math.max(0, a) ** b)]],
  ['clamp', [3, ([a, lo, hi]) => (f, t) => clamp(a(f, t), lo(f, t), hi(f, t))]],
  ['map', [5, ([a, in0, in1, out0, out1]) => (f, t) => {
    const lo = in0(f, t);
    const hi = in1(f, t);
    const start = out0(f, t);
    if (lo === hi) return start;
    return start + (out1(f, t) - start) * clamp((a(f, t) - lo) / (hi - lo), 0, 1);
  }]],
  ['perceive', [1, ([a]) => (f, t) => perceive(a(f, t), f.curve)]],
  // (drive.js only: not allowed in files)
  ['fract', [1, unary((x) => x - Math.floor(x))]],
]);
export const argumentCount = (op) => operators.get(op)?.[0];

// a music connection's hits (drive.js; not allowed in files): the recent hits' min(1, strength) x a linear attack
// and exponential decay, summed and capped at 1. A function of song time: seeking gives the same value.
// frame.eventTrack(name): the song's EventTrack for an event signal, or null; a muted stem gives 0.
const ENVELOPE_HITS = 16;
function envelope({ events, attack, decay }) {
  const stem = EVENTS[events]?.stem;
  const reach = attack + 8 * decay; // (older hits are below e^-8)
  return (frame, time) => {
    const track = frame.eventTrack?.(events);
    if (!track || (frame.onMute !== 'fade' && frame.audible?.(stem) === false)) return 0;
    let sum = 0;
    for (let i = track.countUpTo(time) - 1, n = 0; i >= 0 && n < ENVELOPE_HITS; i--, n++) {
      const e = track.events[i];
      const age = time - e.t;
      if (age > reach) break;
      sum += Math.min(1, e.strength) * eventEnvelope(age, attack, decay);
    }
    return Math.min(1, sum);
  };
}

function compile(value) {
  if (typeof value === 'number') return () => value;
  if (Object.hasOwn(value, 'signal')) {
    const { signal, delay = 0, else: fallback = 0 } = value;
    return (frame, time) => readSignal(signal, frame, Math.max(0, time - delay), fallback);
  }
  if (Object.hasOwn(value, 'param')) {
    const { param } = value;
    return (frame) => frame.params[param];
  }
  if (value.op === 'envelope') return envelope(value);
  if (value.op === 'smooth') {
    const sample = compile(value.of);
    const step = value.seconds / 7;
    return (frame, time) => {
      let sum = 0;
      for (let i = 7; i >= 0; i--) sum += sample(frame, Math.max(0, time - i * step));
      return sum / 8;
    };
  }
  return operators.get(value.op)[1](value.args.map(compile));
}

// Compile one validated property. Keep the warning flag apart from its value, which depends only on the frame.
export function compileValue(value, { fallback = 0, path = 'value', warn = console.warn } = {}) {
  const evaluate = compile(value);
  let warned = false;
  return (frame, time) => {
    const result = evaluate(frame, time);
    if (Number.isFinite(result)) return result;
    if (!warned) {
      warned = true;
      warn(`${path}: non-finite scene value; using the default`);
    }
    return fallback;
  };
}
