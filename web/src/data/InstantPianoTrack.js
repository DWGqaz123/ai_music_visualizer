// Piano rings from the instant analysis (instant/analysis.js: chroma of the mix in three registers),
// with the PianoTrack interface so the garden does not change:
//   activation(t) -> Float32Array(36), index ring * 12 + circle-of-fifths position
//   recent(t, k)  -> the k most recent hammer pulses at or before t, newest first ({ start, velocity, ring, fifths })

import { FRAME_RATE } from '../instant/analysis.js';

export class InstantPianoTrack {
  constructor({ act, notes }) {
    this.act = act;
    this.frames = act.length / 36;
    this.notes = notes;
    this.starts = Float64Array.from(notes, (n) => n.start);
    this.rings = 3;
  }

  activation(t) {
    const m = Math.min(this.frames - 1, Math.max(0, Math.round(t * FRAME_RATE)));
    return this.act.subarray(m * 36, m * 36 + 36);
  }

  recent(t, k) {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    const out = [];
    for (let i = lo - 1; i >= 0 && out.length < k; i--) out.push({ ...this.notes[i], index: i });
    return out;
  }
}
