// Deep layer data of a song (desktop app): the analysis the offline pipeline wrote into the app's cache
// (features, events, piano notes; web stems when they were kept), read through the desktop bridge and
// built into the same objects the curated songs use.
//   loadDeep(source, id)     -> { sampler, events, piano, missing, bytes (for the stems player), hasStems }
//   withFallback(deep, inst) -> a part the deep layer is missing comes from the instant layer
//   blendSampler(a, b, t0, t1) -> a until t0, b after t1, crossfaded in between (instant -> deep)

import { FeatureSampler } from '../data/FeatureSampler.js';
import { PianoTrack } from '../data/PianoTrack.js';
import { DEFAULT_REGISTERS } from './silent.js';
import { desktop } from './index.js';

const text = (b) => new TextDecoder().decode(b);

export async function loadDeep(source, id) {
  const file = (rel) => desktop.deep.file(source, id, rel);
  const [summary, manifest, f32, events] = await Promise.all([
    file('features/deep.json').then((b) => JSON.parse(text(b))),
    file('features/manifest.json').then((b) => JSON.parse(text(b))),
    file('features/features.f32'),
    file('features/events.json').then((b) => JSON.parse(text(b))),
  ]);
  const data = new Float32Array(f32.buffer.slice(f32.byteOffset, f32.byteOffset + f32.byteLength));
  const missing = summary.missing ?? [];
  let piano = null;
  if (!missing.includes('piano transcription')) {
    try {
      piano = new PianoTrack(JSON.parse(text(await file('features/piano_notes.json'))), DEFAULT_REGISTERS);
    } catch {
      missing.push('piano transcription');
    }
  }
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
  return { sampler: new FeatureSampler(manifest, data), events, piano, missing, hasStems, bytes, tier: summary.tier };
}

// deep analysis with its missing parts from the instant layer: feature channels it lacks, the piano
// rings without a transcription, the drum pieces without DrumSep
export function withFallback(deep, inst) {
  const sampler = {
    has: (stem, name) => deep.sampler.has(stem, name) || inst.sampler.has(stem, name),
    sample: (stem, name, t) => (deep.sampler.has(stem, name) ? deep.sampler : inst.sampler).sample(stem, name, t),
    channel: (stem, name) => (deep.sampler.has(stem, name) ? deep.sampler : inst.sampler).channel(stem, name),
  };
  const onsets = { ...deep.events.onsets };
  if (deep.missing.includes('drum pieces')) for (const [k, v] of Object.entries(inst.events.onsets)) if (k.startsWith('drums/')) onsets[k] = v;
  return { sampler, events: { ...deep.events, onsets }, piano: deep.piano ?? inst.piano };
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
