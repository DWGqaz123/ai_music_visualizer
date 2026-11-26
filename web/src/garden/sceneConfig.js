import { hexToRgb } from '../colours.js';
import { EventTrack } from '../data/EventTrack.js';
import { bindChannel } from '../data/FeatureSampler.js';
import { EVENTS, readSignal, SIGNALS } from '../scene/signals.js';
import { compileValue } from '../scene/evaluate.js';
import { templateScene } from '../scene/templates.js';
import { BEAM_PIECES, BeamTrack, GARDEN, PRESENCE, Presence } from './gardenState.js';
import { STRINGS } from './guitarState.js';

export const trioScene = () => templateScene('garden-trio');
export const previewScene = (id) => templateScene(id) ?? trioScene();

const legacyDrums = GARDEN.drums.beams;
const pieceOrder = (key) => BEAM_PIECES.includes(key) ? BEAM_PIECES.indexOf(key) : BEAM_PIECES.length;

export function beamConfig(element) {
  const keys = Object.keys(element.pieces).sort((a, b) => pieceOrder(a) - pieceOrder(b) || (a < b ? -1 : 1));
  const pieces = Object.fromEntries(keys.map((key) => {
    const piece = element.pieces[key];
    const event = EVENTS[piece.onsets];
    return [key, {
      ...piece,
      event,
      r: piece.radius,
      step: piece.step ?? 0,
      bits: piece.bits ?? 0,
      ripple: piece.ripple ?? 0,
      rippleLife: piece.rippleLife ?? 0,
      throb: piece.throb ?? false,
      seed: piece.seed ?? 0,
      minStrength: piece.minStrength ?? 0,
    }];
  }));
  const rate = Object.fromEntries(keys.map((key) => [key, pieces[key].refRate ?? Infinity]));
  const colours = Object.fromEntries(keys.map((key) => [key, hexToRgb(pieces[key].color)]));
  return {
    ...legacyDrums,
    sky: element.sky ?? legacyDrums.sky,
    drop: element.drop ?? legacyDrums.drop,
    fallSpeed: element.fallSpeed ?? legacyDrums.fallSpeed,
    bolt: element.bolt ?? legacyDrums.bolt,
    column: element.column ?? legacyDrums.column,
    runGap: element.runGap ?? legacyDrums.runGap,
    anchor: element.anchor ?? 'camera',
    pieces,
    colours,
    density: { power: element.density?.power ?? legacyDrums.density.power, floor: element.density?.floor ?? legacyDrums.density.floor, rate },
  };
}

export function sceneBeamTrack(onsets, config, gamma) {
  const tracks = Object.fromEntries(Object.entries(config.pieces)
    .filter(([, { event }]) => Object.hasOwn(onsets, event.key))
    .map(([key, { event, minStrength }]) => [key, new EventTrack(onsets[event.key], { minStrength })]));
  return Object.keys(tracks).length ? new BeamTrack(tracks, config, gamma) : null;
}

const GUITAR_FIELDS = ['y', 'modes', 'tau1', 'f1', 'pluckAt', 'strumStep', 'amp', 'lift', 'tube', 'tubeLevel',
  'tubeDist', 'shiver', 'brightness'];
export function stringConfig(element) {
  const config = { ...STRINGS };
  for (const field of GUITAR_FIELDS) if (element[field] !== undefined) config[field] = element[field];
  if (element.color) config.color = hexToRgb(element.color);
  return config;
}

const silent = () => 0;
const stringLevels = Array.from({ length: 6 }, (_, i) => `str_${i}`);
const guitarChannels = ['distortion', 'pitch_conf', 'pitch_midi', ...stringLevels];
for (let i = 0; i < 6; i++) for (let p = 0; p < 12; p++) guitarChannels.push(`str_r${i}_${p}`);

export function bindSceneGuitar(sampler, heard) {
  if (!stringLevels.every((key) => sampler.has('guitar', key))) return null;
  const readers = Object.fromEntries(guitarChannels.map((name) => [name, bindChannel(sampler, 'guitar', name) ?? silent]));
  return { sample: (_, name, time) => heard('guitar') ? readers[name](time) : 0 };
}

export function elementGain(element, index, fallback = 1) {
  return compileValue(element.gain ?? fallback, { fallback, path: `elements[${index}].gain` });
}

export function sceneVisibility(element, binary = false) {
  const visibility = element.visibility;
  if (!visibility) return () => binary ? true : 1;
  const { while: signal, onMute = 'zero', hold = PRESENCE.hold } = visibility;
  const stem = SIGNALS[signal].stem;
  const presence = new Presence({ ...PRESENCE, hold });
  return (frame, time, dt) => {
    const level = readSignal(signal, frame, time, NaN, onMute);
    if (!Number.isFinite(level)) {
      presence.reset();
      return binary ? false : 0;
    }
    const show = onMute === 'fade' && stem && !frame.audible(stem) ? presence.fade(false, dt) : presence.update(level, time, dt);
    return binary ? presence.want : show;
  };
}
