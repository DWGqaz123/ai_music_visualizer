// The player owns the decoded buffer. Only one small PCM chunk is sent at a
// time, and the worker writes each chunk directly into its mono analysis input.

import { FeatureSampler } from '../data/FeatureSampler.js';
import { ANALYSIS_SCHEMA_VERSION } from '../data/analysisFormat.js';
import { InstantPianoTrack } from '../data/InstantPianoTrack.js';
import { HOP_44K, SR } from './analysis.js';
import { InstantCache } from './cache.js';

const CHUNK_SAMPLES = 256 * 1024; // up to 1 MiB per channel in each transfer
const cache = new InstantCache();
const pending = new Map();

function runWorker(buffer, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (complete, value) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      signal?.removeEventListener('abort', abort);
      complete(value);
    };
    const fail = (err) => finish(reject, err);
    const abort = () => fail(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });

    worker.onmessage = ({ data: r }) => {
      if (settled) return;
      try {
        if (r.next !== undefined) {
          const size = Math.min(CHUNK_SAMPLES, buffer.length - r.next);
          const left = new Float32Array(size);
          buffer.copyFromChannel(left, 0, r.next);
          if (buffer.numberOfChannels === 1) {
            worker.postMessage({ left }, [left.buffer]);
          } else {
            const right = new Float32Array(size);
            buffer.copyFromChannel(right, 1, r.next);
            worker.postMessage({ left, right }, [left.buffer, right.buffer]);
          }
          return;
        }
        if (!r.ok) throw new Error(r.error);
        const manifest = {
          schemaVersion: ANALYSIS_SCHEMA_VERSION, sampleRate: SR, hop: HOP_44K,
          frames: r.frames, source: 'instant',
          channels: r.names.map(([stem, name], index) => ({ stem, name, index })),
        };
        finish(resolve, {
          sampler: new FeatureSampler(manifest, r.data),
          events: r.events,
          piano: new InstantPianoTrack({ act: r.act, notes: r.notes }),
          ms: r.ms,
        });
      } catch (err) {
        fail(err);
      }
    };
    worker.onerror = (e) => fail(new Error(e.message || 'instant analysis failed'));
    worker.onmessageerror = () => fail(new Error('Could not read instant analysis from the worker'));
    try {
      worker.postMessage({ length: buffer.length, sampleRate: buffer.sampleRate });
    } catch (err) {
      fail(err);
    }
  });
}

// A signal belongs to one song session. A different session can start its own
// job for the same key while a cancelled job is settling.
export function analyseSong(key, buffer, { signal } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const result = cache.get(key);
  if (result) return Promise.resolve(result);
  const active = pending.get(key);
  if (active && active.signal === signal) return active.promise;

  const promise = runWorker(buffer, signal).then((data) => {
    cache.store(key, data);
    return data;
  }).finally(() => {
    if (pending.get(key)?.promise === promise) pending.delete(key);
  });
  pending.set(key, { signal, promise });
  promise.catch(() => {}); // the caller may attach after a song finishes loading
  return promise;
}
