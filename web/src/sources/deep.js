// Deep layer data of a song (desktop app): the analysis the offline pipeline wrote into the app's cache
// (features, events, piano notes; web stems when they were kept), read through the desktop bridge and
// built into the same objects the curated songs use.
//   loadDeep(source, id)     -> { sampler, events, piano, missing, bytes (for the stems player), hasStems,
//                                 routing (what the song has, which instrument drives each role), labels,
//                                 guitar ({ lead, bounds } when the string ring has a guitar, else null) }
//   withFallback(deep, inst) -> a part the deep layer is missing comes from the instant layer
//   blendSampler(a, b, t0, t1) -> a until t0, b after t1, crossfaded in between (instant -> deep)

import { FeatureSampler } from '../data/FeatureSampler.js';
import { InstantPianoTrack } from '../data/InstantPianoTrack.js';
import { PianoTrack } from '../data/PianoTrack.js';
import { FRAME_RATE, LEVELS, pianoFromChroma } from '../instant/analysis.js';
import { DEFAULT_REGISTERS, silentNotes } from './silent.js';
import { desktop } from './index.js';

const text = (b) => new TextDecoder().decode(b);

// what each role draws, for the stem strip: when another instrument stands in ("Other → piano rings"),
// and always for the guitar, whose element is new ("Guitar → string ring")
const ROLE_VISUAL = { bass: 'mountain', drums: 'beams', piano: 'piano rings', vocals: 'vocal ring', guitar: 'string ring' };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
export function stemLabels(instruments = {}) {
  const out = {};
  for (const [role, inst] of Object.entries(instruments)) if ((inst !== role || role === 'guitar') && ROLE_VISUAL[role]) out[role] = `${cap(inst)} → ${ROLE_VISUAL[role]}`;
  return out;
}

// the piano role's transcription channels (tonal direction of the notes) from a stand-in stem's own
// chroma: the same circle-of-fifths DFT, computed on its audio
const NOTES_ALIAS = { midi_tonal_re: 'tonal_all_re', midi_tonal_im: 'tonal_all_im', midi_tonal_mag: 'tonal_all_mag', midi_register_all: 'register_all' };
export function pianoFromStem(sampler, stem) {
  const at = (s, n) => (s === 'piano' && NOTES_ALIAS[n] && !sampler.has(s, n) && sampler.has(stem, NOTES_ALIAS[n]) ? [stem, NOTES_ALIAS[n]] : [s, n]);
  return {
    frames: sampler.frames,
    frameRate: sampler.frameRate,
    has: (s, n) => sampler.has(...at(s, n)),
    sample: (s, n, t) => sampler.sample(...at(s, n), t),
    channel: (s, n) => sampler.channel(...at(s, n)),
  };
}

// piano rings from a stem's pitch classes per register (features ring_r<i>_<p>, written when the piano
// role has no transcription: a guitar, the remainder, or a piano Transkun did not run on), the same way
// the instant layer makes them from the mix
export function ringsFromStem(sampler, stem) {
  if (!sampler.has(stem, 'ring_r0_0')) return null;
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
  const [summary, manifest, f32, events] = await Promise.all([
    file('features/deep.json').then((b) => JSON.parse(text(b))),
    file('features/manifest.json').then((b) => JSON.parse(text(b))),
    file('features/features.f32'),
    file('features/events.json').then((b) => JSON.parse(text(b))),
  ]);
  const data = new Float32Array(f32.buffer.slice(f32.byteOffset, f32.byteOffset + f32.byteLength));
  let sampler = new FeatureSampler(manifest, data);
  let missing = summary.missing ?? [];
  const routing = summary.routing ?? null;
  let piano = null;
  if (!missing.includes('piano transcription')) {
    try {
      piano = new PianoTrack(JSON.parse(text(await file('features/piano_notes.json'))), DEFAULT_REGISTERS);
    } catch {
      missing.push('piano transcription');
    }
  }
  if (!piano) {
    // no notes: the rings from the pitch classes of the stem behind the piano role
    const inst = routing?.roles?.piano?.instrument;
    const stem = inst === 'other' ? 'other' : 'piano';
    piano = inst ? ringsFromStem(sampler, stem) : null;
    if (piano) {
      sampler = pianoFromStem(sampler, stem);
      missing = missing.filter((m) => m !== 'piano transcription' && m !== 'piano');
    }
  }
  // the string ring: only with a guitar behind its role and its features
  const g = routing?.roles?.guitar;
  const guitar = g?.instrument === 'guitar' && sampler.has('guitar', 'str_0')
    ? { lead: !!g.lead, bounds: manifest.stems?.guitar?.strings?.registersMidi ?? undefined }
    : null;
  let hasStems = false;
  try {
    hasStems = !!JSON.parse(text(await file('web/audio.json'))).compressed;
  } catch {
    // stems not kept
  }
  // SongPlayer reads "web/..." through this
  const bytes = async (rel) => {
    const b = await file(rel);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  return { sampler, events, piano, missing, hasStems, bytes, tier: summary.tier, routing, labels: stemLabels(summary.instruments), guitar };
}

// deep analysis with its missing parts from the instant layer: the mountain and the beams (a role
// without an instrument, the drum pieces without DrumSep). The vocal ring and the piano rings are not
// filled from the mix: each instrument drives only its own object, so a song without vocals (or without
// piano and remainder) leaves that object still, as a quiet passage does.
const STILL = new Set(['vocals', 'piano']);
const nothing = new Float32Array(1);
export function withFallback(deep, inst) {
  const from = (stem, name) => (deep.sampler.has(stem, name) ? deep.sampler : STILL.has(stem) ? null : inst.sampler);
  const sampler = {
    has: (stem, name) => deep.sampler.has(stem, name) || STILL.has(stem) || inst.sampler.has(stem, name),
    sample: (stem, name, t) => from(stem, name)?.sample(stem, name, t) ?? 0,
    channel: (stem, name) => from(stem, name)?.channel(stem, name) ?? nothing,
  };
  const onsets = { ...deep.events.onsets };
  const noDrums = deep.missing.includes('drums');
  if (noDrums || deep.missing.includes('drum pieces')) for (const [k, v] of Object.entries(inst.events.onsets)) if (k.startsWith('drums/') || (noDrums && k === 'drums')) onsets[k] = v;
  return { sampler, events: { ...deep.events, onsets }, piano: deep.piano ?? new PianoTrack(silentNotes, DEFAULT_REGISTERS), guitar: deep.guitar ?? null };
}

// a until t0, b from t1, linear crossfade between (song time)
export function blendSampler(a, b, t0, t1) {
  const k = (t) => Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  return {
    has: (stem, name) => b.has(stem, name),
    sample: (stem, name, t) => {
      const w = k(t);
      if (w >= 1) return b.sample(stem, name, t);
      const va = a.has(stem, name) ? a.sample(stem, name, t) : 0;
      return w <= 0 ? va : va + (b.sample(stem, name, t) - va) * w;
    },
    channel: (stem, name) => b.channel(stem, name),
  };
}
