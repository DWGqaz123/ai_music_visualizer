// Deep layer data of a song (desktop app): the analysis the offline pipeline wrote into the app's cache
// (features, events, piano notes; web stems when they were kept), read through the desktop bridge and
// built into the same objects the curated songs use.
//   loadDeep(source, id)     -> { sampler, events, piano, missing, audio (the optional stem files),
//                                 routing (what the song has, which instrument drives each role),
//                                 guitar ({ lead, bounds } when the string ring has a guitar, else null),
//                                 saxophone ({ median } when the song has a saxophone stem with its horn's
//                                 features, else null: also an analysis older than the horn),
//                                 duet ({ refPitch } with a second singer, else null) }
//   withFallback(deep, inst) -> the mountain and the beams of a role without its instrument from the
//                               instant layer
//   blendSampler(a, b, t0, t1) -> a until t0, b after t1, crossfaded in between (instant -> deep)

import { parseAudioManifest } from '../audio/SongPlayer.js';
import { FeatureSampler, bindChannel } from '../data/FeatureSampler.js';
import { validateDeepAnalysis } from '../data/analysisFormat.js';
import { InstantPianoTrack } from '../data/InstantPianoTrack.js';
import { PianoTrack } from '../data/PianoTrack.js';
import { FRAME_RATE, LEVELS, pianoFromChroma } from '../instant/analysis.js';
import { DEFAULT_REGISTERS, silentNotes } from './silent.js';
import { desktop } from './index.js';

const text = (b) => new TextDecoder().decode(b);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// the stem strip's names of a duet: "Female vocals → vocal ring", "Male vocals → vocal ring 2"
export function duetLabels(instruments = {}) {
  const ring = { vocals: 'vocal ring', vocals2: 'vocal ring 2' };
  return Object.fromEntries(Object.entries(ring).filter(([k]) => instruments[k]).map(([k, r]) => [k, `${cap(instruments[k])} → ${r}`]));
}

// The piano role played by the remainder (no piano in the song): the garden's tonal channels of the notes
// read from `other`'s own chroma DFT, and the rings from its pitch classes per register (features
// ring_r<i>_<p>), made the way the instant layer makes them from the mix.
const NOTES_ALIAS = { midi_tonal_re: 'tonal_all_re', midi_tonal_im: 'tonal_all_im', midi_tonal_mag: 'tonal_all_mag', midi_register_all: 'register_all' };
export function pianoFromStem(sampler, stem) {
  const at = (s, n) => (s === 'piano' && NOTES_ALIAS[n] ? [stem, NOTES_ALIAS[n]] : [s, n]);
  return {
    frames: sampler.frames,
    frameRate: sampler.frameRate,
    has: (s, n) => sampler.has(...at(s, n)),
    bindChannel: (s, n) => bindChannel(sampler, ...at(s, n)),
    sample: (s, n, t) => sampler.sample(...at(s, n), t),
    channel: (s, n) => sampler.channel(...at(s, n)),
  };
}

export function ringsFromStem(sampler, stem) {
  const frames = Math.ceil((sampler.frames / sampler.frameRate) * FRAME_RATE);
  const chroma = Array.from({ length: 36 }, (_, k) => {
    const a = new Float32Array(frames);
    const name = `ring_r${Math.floor(k / 12)}_${k % 12}`;
    for (let m = 0; m < frames; m++) a[m] = Math.max(0, sampler.sample(stem, name, m / FRAME_RATE));
    return a;
  });
  return new InstantPianoTrack(pianoFromChroma(chroma, frames, LEVELS.pianoGain));
}

export async function loadDeep(source, id) {
  const file = (rel) => desktop.deep.file(source, id, rel);
  const [summary, manifest, f32, events, files] = await Promise.all([
    file('features/deep.json').then((b) => JSON.parse(text(b))),
    file('features/manifest.json').then((b) => JSON.parse(text(b))),
    file('features/features.f32'),
    file('features/events.json').then((b) => JSON.parse(text(b))),
    file('web/audio.json').then((b) => parseAudioManifest('web', b), () => null), // cached stems are optional
  ]);
  validateDeepAnalysis(summary, manifest, f32.byteLength);
  const data = new Float32Array(f32.buffer.slice(f32.byteOffset, f32.byteOffset + f32.byteLength));
  let sampler = new FeatureSampler(manifest, data);
  const { routing } = summary;
  const { piano: p, guitar: g } = routing.roles;
  let piano = null;
  if (p?.instrument === 'piano') piano = new PianoTrack(JSON.parse(text(await file('features/piano_notes.json'))), DEFAULT_REGISTERS);
  else if (p?.instrument === 'other') {
    piano = ringsFromStem(sampler, 'other');
    sampler = pianoFromStem(sampler, 'other');
  }
  const guitar = g ? { lead: !!g.lead, bounds: manifest.stems.guitar.strings.registersMidi } : null;
  const wind = manifest.stems?.saxophone?.wind;
  const saxophone = wind ? { median: wind.median } : null;
  const duet = routing.roles.vocals2 && manifest.duet ? { refPitch: manifest.duet.refPitch } : null;
  const audio = files && {
    ...files,
    labels: duet ? duetLabels(summary.instruments) : {},
    async bytes(rel) {
      const b = await file(rel);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
  };
  const missing = summary.missing.filter((m) => !(m === 'piano' && piano));
  return { sampler, events, piano, missing, audio, routing, guitar, saxophone, duet };
}

// deep analysis with the instant layer for a role without its instrument: the mountain (no bass) and the
// beams (no drums). The vocal ring and the piano rings are not filled from the mix: each instrument drives
// only its own object, so a song without vocals (or without piano and remainder) leaves that object
// still, as a quiet passage does.
const STILL = new Set(['vocals', 'piano']);
const nothing = new Float32Array(1);
export function withFallback(deep, inst) {
  const from = (stem, name) => (deep.sampler.has(stem, name) ? deep.sampler : STILL.has(stem) ? null : inst.sampler);
  const sampler = {
    has: (stem, name) => from(stem, name)?.has(stem, name) ?? false,
    bindChannel(stem, name) {
      const source = from(stem, name);
      return source ? bindChannel(source, stem, name) : null;
    },
    sample: (stem, name, t) => from(stem, name)?.sample(stem, name, t) ?? 0,
    channel: (stem, name) => from(stem, name)?.channel(stem, name) ?? nothing,
  };
  const onsets = { ...deep.events.onsets };
  if (deep.missing.includes('drums')) for (const [k, v] of Object.entries(inst.events.onsets)) if (k === 'drums' || k.startsWith('drums/')) onsets[k] = v;
  return { ...deep, sampler, events: { ...deep.events, onsets }, piano: deep.piano ?? new PianoTrack(silentNotes, DEFAULT_REGISTERS) };
}

// a until t0, b from t1, linear crossfade between (song time)
export function blendSampler(a, b, t0, t1) {
  const k = (t) => Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  return {
    has: (stem, name) => b.has(stem, name),
    bindChannel(stem, name) {
      const next = bindChannel(b, stem, name);
      if (!next) return null;
      const previous = bindChannel(a, stem, name);
      return (t) => {
        const w = k(t);
        if (w >= 1) return next(t);
        const value = previous?.(t) ?? 0;
        return w <= 0 ? value : value + (next(t) - value) * w;
      };
    },
    sample: (stem, name, t) => {
      const w = k(t);
      if (w >= 1) return b.sample(stem, name, t);
      const va = a.has(stem, name) ? a.sample(stem, name, t) : 0;
      return w <= 0 ? va : va + (b.sample(stem, name, t) - va) * w;
    },
    channel: (stem, name) => b.channel(stem, name),
  };
}
