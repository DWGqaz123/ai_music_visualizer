// Music connections (scene format v1, DESIGN.md 工作台的音乐连接): an element's `drive` list, each entry one music
// source -> shaping -> one target property. The workbench edits these entries; the player turns them into the
// expressions it already evaluates (expandDrives), so the files stay readable by the workbench and the
// evaluator stays the same except for the event envelope.
//   source   { signal } | { bands: [lo, hi] } (bass spectrum, the loudest band of the range) |
//            { events, attack, decay } (hits -> linear attack, exponential decay) | { phase: 'beat' | 'bar' }
//   shaping  smooth (s) -> range (input -> 0..1, clipped; 'auto' per source) -> curve (perceived: the
//            brightness curve; linear) -> out [from, to] (the target's value at 0 and at 1)
//   target   brightness (multiplies the element's gain), thickness (a ring's tube), ripple (a ring's six
//            harmonics); one entry per target and element

import { BASS_SPECTRUM } from '../data/bassSpectrum.js';
import { GARDEN } from '../garden/gardenState.js';
import { EVENTS, SIGNALS } from './signals.js';

export const MAX_DRIVES = 4;
export const ENVELOPE = { attack: 0.01, decay: 0.3 };

export const TARGETS = {
  brightness: { label: 'Brightness', out: [0.3, 1.5], limits: [0, 3], curve: 'perceived' },
  thickness: { label: 'Thickness', out: [0.008, 0.026], limits: [0, 0.1], curve: 'linear' },
  ripple: { label: 'Ripple', out: [0, 0.6], limits: [0, 1.5], curve: 'linear' },
};

// the targets an element can be connected to
export const targetsFor = (element) => (element.type === 'harmonic-ring' ? ['brightness', 'thickness', 'ripple'] : ['brightness']);

// ---- sources ----

const STEM_LABEL = {
  bass: 'Bass', drums: 'Drums', piano: 'Piano', vocals: 'Vocals', vocals2: 'Vocals 2', guitar: 'Guitar',
  saxophone: 'Saxophone', brass: 'Brass', strings: 'Strings', other: 'Other',
};
const PIECE_LABEL = { kick: 'Kick', snare: 'Snare', toms: 'Toms', hh: 'Hi-hat', ride: 'Ride', crash: 'Crash' };
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (midi) => `${NOTE[midi % 12]}${Math.floor(midi / 12) - 1}`;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

// a band range of the bass spectrum: band k covers MIDI [24 + 2k, 26 + 2k)
export function bandRangeLabel([lo, hi]) {
  const a = BASS_SPECTRUM.midiLo + BASS_SPECTRUM.bandSemis * lo;
  const b = BASS_SPECTRUM.midiLo + BASS_SPECTRUM.bandSemis * (hi + 1);
  return `${Math.round(hz(a))}–${Math.round(hz(b))} Hz (${noteName(a)}–${noteName(b)})`;
}
export const BAND_LABELS = Array.from({ length: BASS_SPECTRUM.bands }, (_, k) => {
  const m = BASS_SPECTRUM.midiLo + BASS_SPECTRUM.bandSemis * k;
  return `${Math.round(hz(m))} Hz (${noteName(m)})`;
});
export const DEFAULT_BANDS = [2, 7]; // E1 (41 Hz) up to E2 (82 Hz): band 2 starts at MIDI 28, band 7 ends at 40

const option = (key, label, source, needs) => ({ key, label, source, deep: !needs.includes('instant') });
const signalOption = (name, label) => option(name, label, { signal: name }, SIGNALS[name].sources);
const kinds = [['envFast', 'loudness, fast'], ['envSlow', 'loudness, slow'], ['level', 'level']];

// the sources the workbench offers, by what they mean in the music; `deep`: needs the deep analysis
export const SOURCE_GROUPS = [
  { group: 'Loudness', options: Object.keys(STEM_LABEL).flatMap((stem) => kinds.map(([k, what]) => signalOption(`${stem}.${k}`, `${STEM_LABEL[stem]} · ${what}`))) },
  { group: 'Frequency', options: [option('bands', 'Bass · frequency band', { bands: DEFAULT_BANDS }, ['instant'])] },
  { group: 'Pitch', options: ['vocals', 'vocals2', 'saxophone'].map((stem) => signalOption(`${stem}.pitch`, `${STEM_LABEL[stem]} · pitch`)) },
  { group: 'Rhythm', options: [
    ...Object.keys(PIECE_LABEL).map((p) => option(`events:drums.${p}.onsets`, `${PIECE_LABEL[p]} hits`, { events: `drums.${p}.onsets`, ...ENVELOPE }, EVENTS[`drums.${p}.onsets`].sources)),
    option('events:drums.onsets', 'Drum hits (all)', { events: 'drums.onsets', ...ENVELOPE }, EVENTS['drums.onsets'].sources),
    option('events:guitar.onsets', 'Guitar plucks', { events: 'guitar.onsets', ...ENVELOPE }, EVENTS['guitar.onsets'].sources),
    option('phase:beat', 'Beat', { phase: 'beat' }, ['instant']),
    option('phase:bar', 'Bar', { phase: 'bar' }, ['instant']),
  ] },
  { group: 'Timbre', options: [
    signalOption('guitar.distortion', 'Guitar · distortion'),
    signalOption('saxophone.bright', 'Saxophone · brightness'),
    ...Array.from({ length: 6 }, (_, i) => signalOption(`vocals.contour.b${i + 1}`, `Vocals · band ${i + 1}`)),
  ] },
];
const OPTIONS = new Map(SOURCE_GROUPS.flatMap((g) => g.options.map((o) => [o.key, o])));

// the select key of a source: a signal's own name, else `bands` / `events:<name>` / `phase:<name>` (signal names
// have no colon; `bands` and `events` keep their own settings)
export function sourceKey(source) {
  if (source.signal) return source.signal;
  if (source.bands) return 'bands';
  if (source.events) return `events:${source.events}`;
  return `phase:${source.phase}`;
}
export const sourceOption = (key) => OPTIONS.get(key) ?? null;

export function sourceLabel(source) {
  if (source.bands) return `Bass · ${bandRangeLabel(source.bands)}`;
  return OPTIONS.get(sourceKey(source))?.label ?? source.signal ?? source.events ?? source.phase;
}

// the sources of a ribbon's or an audio shape's own input (0..1 signals): Loudness and Timbre
export const BUILT_IN_GROUPS = SOURCE_GROUPS.filter((g) => g.group === 'Loudness' || g.group === 'Timbre');

// ---- the expression ----

const PITCH_SPAN = 12;
const SAX_RANGE = [48, 84];

// Range "auto": what 0 and 1 are for this source (numbers or expressions)
export function autoRange(source) {
  if (source.signal === 'vocals.pitch' || source.signal === 'vocals2.pitch') {
    const ref = { signal: 'song.vocalPitchRef' };
    return [{ op: 'sub', args: [ref, PITCH_SPAN] }, { op: 'add', args: [ref, PITCH_SPAN] }];
  }
  if (source.signal === 'saxophone.pitch') return SAX_RANGE;
  return [0, 1];
}

function sourceValue(source) {
  if (source.signal) return { signal: source.signal };
  if (source.phase) return { op: 'fract', args: [{ signal: `${source.phase}.position` }] };
  if (source.events) return { op: 'envelope', events: source.events, attack: source.attack ?? ENVELOPE.attack, decay: source.decay ?? ENVELOPE.decay };
  // the loudest band of the range (max takes at most 8 arguments: groups of 8)
  const bands = [];
  for (let k = source.bands[0]; k <= source.bands[1]; k++) bands.push({ signal: `bass.spectrum.b${k}` });
  const groups = [];
  for (let i = 0; i < bands.length; i += 8) groups.push(bands.length - i === 1 ? bands[i] : { op: 'max', args: bands.slice(i, i + 8) });
  return groups.length === 1 ? groups[0] : { op: 'max', args: groups };
}

// one entry -> its value expression (0..1 shaped, then the target's from..to)
export function driveExpression(d) {
  let x = sourceValue(d.source);
  if (d.smooth > 0) x = { op: 'smooth', of: x, seconds: d.smooth };
  const [lo, hi] = d.range === undefined || d.range === 'auto' ? autoRange(d.source) : d.range;
  x = lo === 0 && hi === 1 ? { op: 'clamp', args: [x, 0, 1] } : { op: 'map', args: [x, lo, hi, 0, 1] };
  if ((d.curve ?? TARGETS[d.target].curve) === 'perceived') x = { op: 'perceive', args: [x] };
  return { op: 'map', args: [x, 0, 1, d.out[0], d.out[1]] };
}

// size of an expression: nodes and depth (the validator's limits apply to each compiled entry too)
export function expressionSize(value, depth = 1) {
  if (typeof value === 'number' || value.signal || value.param || value.op === 'envelope') return { nodes: 1, depth };
  const kids = value.op === 'smooth' ? [value.of] : value.args;
  return kids.map((k) => expressionSize(k, depth + 1)).reduce((a, b) => ({ nodes: a.nodes + b.nodes, depth: Math.max(a.depth, b.depth) }), { nodes: 1, depth });
}

// the element's base brightness: its gain, or the element's own default (the drum beams' is not 1)
const baseGain = (element) => element.gain ?? (element.type === 'event-beams' ? GARDEN.drums.beams.gain : 1);

// the scene the player evaluates: every `drive` turned into the properties it targets (a copy; the input is
// not changed). A scene without drives comes back as it is.
export function expandDrives(scene) {
  if (!scene.elements.some((e) => e.drive?.length)) return scene;
  return {
    ...scene,
    elements: scene.elements.map((element) => {
      if (!element.drive?.length) return element;
      const { drive, ...out } = structuredClone(element);
      for (const d of drive) {
        const value = driveExpression(d);
        if (d.target === 'brightness') out.gain = { op: 'mul', args: [baseGain(element), value] };
        else if (d.target === 'thickness') out.tube = value;
        else out.harmonics = Array.from({ length: 6 }, () => value);
      }
      return out;
    }),
  };
}

// ---- checking (the validator: the schema's anyOf is not checked generically) ----

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const finite = Number.isFinite;

export function checkDrive(d, path, fail) {
  if (!isObject(d)) fail(path, 'expected a connection object');
  for (const key of Object.keys(d)) if (!['target', 'source', 'smooth', 'range', 'curve', 'out'].includes(key)) fail(`${path}.${key}`, 'unknown field');
  const target = TARGETS[d.target];
  if (!target) fail(`${path}.target`, `unknown target "${d.target}"`);
  const s = d.source;
  if (!isObject(s)) fail(`${path}.source`, 'expected a source object');
  const keys = Object.keys(s);
  const only = (allowed) => keys.forEach((k) => allowed.includes(k) || fail(`${path}.source.${k}`, 'unknown field'));
  if (Object.hasOwn(s, 'signal')) {
    only(['signal']);
    if (!SIGNALS[s.signal]) fail(`${path}.source.signal`, `unknown signal "${s.signal}"`);
  } else if (Object.hasOwn(s, 'bands')) {
    only(['bands']);
    const b = s.bands;
    if (!Array.isArray(b) || b.length !== 2 || !b.every((k) => Number.isInteger(k) && k >= 0 && k < BASS_SPECTRUM.bands) || b[0] > b[1]) {
      fail(`${path}.source.bands`, `expected two bands 0–${BASS_SPECTRUM.bands - 1}, low first`);
    }
  } else if (Object.hasOwn(s, 'events')) {
    only(['events', 'attack', 'decay']);
    if (!EVENTS[s.events]) fail(`${path}.source.events`, `unknown event signal "${s.events}"`);
    if (s.attack !== undefined && !(finite(s.attack) && s.attack >= 0.001 && s.attack <= 2)) fail(`${path}.source.attack`, 'number out of range');
    if (s.decay !== undefined && !(finite(s.decay) && s.decay >= 0.01 && s.decay <= 10)) fail(`${path}.source.decay`, 'number out of range');
  } else if (Object.hasOwn(s, 'phase')) {
    only(['phase']);
    if (!['beat', 'bar'].includes(s.phase)) fail(`${path}.source.phase`, 'expected beat or bar');
  } else fail(`${path}.source`, 'expected signal, bands, events or phase');
  if (d.smooth !== undefined && !(finite(d.smooth) && d.smooth >= 0 && d.smooth <= 2)) fail(`${path}.smooth`, 'number out of range');
  if (d.range !== undefined && d.range !== 'auto') {
    if (!Array.isArray(d.range) || d.range.length !== 2 || !d.range.every(finite) || d.range[0] === d.range[1]) fail(`${path}.range`, 'expected "auto" or two different numbers');
  }
  if (d.curve !== undefined && !['perceived', 'linear'].includes(d.curve)) fail(`${path}.curve`, 'expected perceived or linear');
  const [min, max] = target.limits;
  if (!Array.isArray(d.out) || d.out.length !== 2 || !d.out.every((v) => finite(v) && v >= min && v <= max)) fail(`${path}.out`, `expected two numbers ${min}–${max}`);
}

// the version a scene needs: 1 when an element has a connection, else 0 (older players read it)
export const sceneVersion = (scene) => (scene.elements.some((e) => e.drive?.length) ? 1 : 0);
