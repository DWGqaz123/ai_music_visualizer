// The workbench's music connections of one element (DESIGN.md 工作台的音乐连接): the rows the inspector shows and
// the edits it makes. Pure: reads and changes the element only.
//   built-in  a ribbon's or audio shape's own `source` (motion and glow); not removable
//   light     a harmonic ring's `light` written as lightFor(signal): shown as a Brightness connection and
//             written back as `light` while it keeps those settings
//   template  a ring's other `light` expression: shown, removable, not editable
//   drive     an entry of the element's `drive` list (scene format v1)

import { MAX_DRIVES, TARGETS, autoRange, sourceOption, targetsFor } from '../scene/drive.js';
import { SIGNALS } from '../scene/signals.js';
import { lightFor } from './workbenchPalette.js';

export const LIGHT_OUT = [0.15, 1.15];
const hasBuiltIn = (element) => element.type === 'ribbon' || element.type === 'audio-shape';
const unitRange = (source) => autoRange(source).every((v, i) => v === i);

// the signal of a `light` written by lightFor, else null
export function lightSignal(light) {
  const signal = light?.args?.[1]?.args?.[0]?.signal;
  return SIGNALS[signal] && JSON.stringify(light) === JSON.stringify(lightFor(signal)) ? signal : null;
}

const lightDrive = (signal) => ({
  target: 'brightness', source: { signal }, smooth: 0, range: 'auto', curve: 'perceived', out: [...LIGHT_OUT],
});

// a drive that lightFor can still write (then the ring keeps its `light` and the file its version)
function asLight(d) {
  const signal = d.source.signal;
  return signal && unitRange(d.source) && !(d.smooth > 0) && (d.range ?? 'auto') === 'auto'
    && (d.curve ?? 'perceived') === 'perceived' && d.out[0] === LIGHT_OUT[0] && d.out[1] === LIGHT_OUT[1] ? signal : null;
}

// the rows, in order; `id` is the row's target ('built-in' for the built-in input)
export function connectionRows(element) {
  const rows = [];
  if (hasBuiltIn(element)) rows.push({ id: 'built-in', kind: 'built-in', source: element.source });
  if (element.type === 'harmonic-ring' && typeof element.light === 'object') {
    const signal = lightSignal(element.light);
    rows.push(signal ? { id: 'brightness', kind: 'light', drive: lightDrive(signal) } : { id: 'brightness', kind: 'template' });
  }
  for (const drive of element.drive ?? []) rows.push({ id: drive.target, kind: 'drive', drive });
  return rows;
}

// the targets a new connection can use
export function freeTargets(element) {
  const used = new Set(connectionRows(element).map(({ id }) => id));
  return (element.drive?.length ?? 0) >= MAX_DRIVES ? [] : targetsFor(element).filter((t) => !used.has(t));
}

// a new connection's settings: the target's defaults
export const newDrive = (target, key = 'bass.envFast') => ({
  target, source: structuredClone(sourceOption(key).source), smooth: 0, range: 'auto',
  curve: TARGETS[target].curve, out: [...TARGETS[target].out],
});

export function addConnection(element, target, key) {
  if (!freeTargets(element).includes(target)) return null;
  const drive = newDrive(target, key);
  element.drive = [...(element.drive ?? []), drive];
  return drive;
}

// replace the connection of `id` with `drive` (the built-in row takes a signal name instead)
export function setConnection(element, id, drive) {
  const row = connectionRows(element).find((r) => r.id === id);
  if (!row || row.kind === 'template') return;
  if (row.kind === 'built-in') {
    element.source = drive;
    return;
  }
  if (row.kind === 'light') {
    const signal = asLight(drive);
    if (signal) {
      element.light = lightFor(signal);
      return;
    }
    // light = 1: the ring's colour times the scene gain, as before; the gain now carries the connection
    element.light = 1;
    element.drive = [drive, ...(element.drive ?? [])];
    return;
  }
  element.drive = element.drive.map((d) => (d === row.drive ? drive : d));
}

export function removeConnection(element, id) {
  const row = connectionRows(element).find((r) => r.id === id);
  if (!row || row.kind === 'built-in') return;
  if (row.kind === 'drive') {
    element.drive = element.drive.filter((d) => d !== row.drive);
    if (!element.drive.length) delete element.drive;
  } else element.light = 1;
}

// a source change keeps the other settings, except a custom range (it belonged to the old source)
export function withSource(drive, key) {
  const source = structuredClone(sourceOption(key).source);
  if (source.events && drive.source.events) Object.assign(source, { attack: drive.source.attack, decay: drive.source.decay });
  if (source.bands && drive.source.bands) source.bands = [...drive.source.bands];
  return { ...drive, source, range: 'auto' };
}
