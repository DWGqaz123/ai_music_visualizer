// Request one PCM chunk at a time, downmix it into a mono buffer and analyse that buffer.

import { analyseMono, copyMono } from './analysis.js';

let mono;
let sampleRate;
let offset = 0;
let startedAt;

self.onmessage = ({ data }) => {
  try {
    if (data.length !== undefined) {
      mono = new Float32Array(data.length);
      sampleRate = data.sampleRate;
      startedAt = Date.now();
    } else {
      copyMono(mono, offset, data.left, data.right);
      offset += data.left.length;
    }
    if (offset < mono.length) {
      self.postMessage({ next: offset });
      return;
    }

    const r = analyseMono(mono, { sampleRate });
    const ms = Date.now() - startedAt;
    const values = new Float32Array(r.frames * r.channels.length);
    r.channels.forEach((c, i) => values.set(c.data, i * r.frames));
    const names = r.channels.map((c) => [c.stem, c.name]);
    self.postMessage({ ok: true, frames: r.frames, names, data: values, events: r.events, act: r.piano.act, notes: r.piano.notes, ms }, [values.buffer, r.piano.act.buffer]);
  } catch (err) {
    self.postMessage({ ok: false, error: err.message });
  }
};
