// Web Worker: runs the instant analysis (analysis.js) off the main thread. In: { left, right, sampleRate }
// (Float32Arrays, transferred). Out: { ok, frames, names, data, events, act, notes, ms } with the
// channel-major feature data and the piano activation transferred back, or { ok: false, error }.

import { analyse } from './analysis.js';

self.onmessage = ({ data: { left, right, sampleRate } }) => {
  try {
    const r = analyse(left, right, { sampleRate });
    const data = new Float32Array(r.frames * r.channels.length);
    r.channels.forEach((c, i) => data.set(c.data, i * r.frames));
    const names = r.channels.map((c) => [c.stem, c.name]);
    self.postMessage({ ok: true, frames: r.frames, names, data, events: r.events, act: r.piano.act, notes: r.piano.notes, ms: r.ms }, [data.buffer, r.piano.act.buffer]);
  } catch (err) {
    self.postMessage({ ok: false, error: err.message });
  }
};
