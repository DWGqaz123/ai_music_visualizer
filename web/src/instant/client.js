// Instant layer for a decoded song: the whole-song analysis in a Web Worker (worker.js), handed back as
// the same objects the curated songs use (FeatureSampler, events, a piano track). Results are kept for
// the session, so coming back to a song does not analyse it again.

import { FeatureSampler } from '../data/FeatureSampler.js';
import { InstantPianoTrack } from '../data/InstantPianoTrack.js';
import { HOP_44K, SR } from './analysis.js';

const cache = new Map(); // song key -> Promise of the analysis

// buffer: the song's decoded AudioBuffer (44.1 kHz). Resolves { sampler, events, piano, ms }.
export function analyseSong(key, buffer) {
  if (!cache.has(key)) {
    const p = new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data: r }) => {
        worker.terminate();
        if (!r.ok) {
          reject(new Error(r.error));
          return;
        }
        const manifest = { sampleRate: SR, hop: HOP_44K, frames: r.frames, source: 'instant', channels: r.names.map(([stem, name], index) => ({ stem, name, index })) };
        resolve({
          sampler: new FeatureSampler(manifest, r.data),
          events: r.events,
          piano: new InstantPianoTrack({ act: r.act, notes: r.notes }),
          ms: r.ms,
        });
      };
      worker.onerror = (e) => {
        worker.terminate();
        reject(new Error(e.message || 'instant analysis failed'));
      };
      // copies: the player keeps its buffer
      const left = buffer.getChannelData(0).slice();
      const right = (buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : buffer.getChannelData(0)).slice();
      worker.postMessage({ left, right, sampleRate: buffer.sampleRate }, [left.buffer, right.buffer]);
    });
    p.catch(() => cache.delete(key)); // a failed run can be tried again
    cache.set(key, p);
  }
  return cache.get(key);
}
