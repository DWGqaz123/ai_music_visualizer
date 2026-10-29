// Transcribed piano notes (features/piano_notes.json) sampled at song time t.
// activation(t): per register ring x per circle-of-fifths position, the loudest
// sounding note's envelope vel/127 * exp(-(t - start)/decay), held while the key
// or sustain pedal holds it, then a short linear release. Pure function of t.

export const FIFTHS = Array.from({ length: 12 }, (_, p) => (7 * p) % 12); // pitch class -> fifths position

export class PianoTrack {
  constructor(data, registersMidi) {
    this.notes = data.notes
      .map(([start, end, pitch, velocity, soundingEnd]) => ({ start, end, pitch, velocity, soundingEnd: soundingEnd ?? end }))
      .sort((a, b) => a.start - b.start);
    this.starts = Float64Array.from(this.notes, (n) => n.start);
    this.decay = data.decaySec ?? 1.0;
    this.release = data.releaseSec ?? 0.08;
    this.maxSounding = Math.max(...this.notes.map((n) => n.soundingEnd - n.start)) + this.release;
    // ring boundaries, e.g. [21, 48, 60, 109] -> rings [21,48) [48,60) [60,109)
    this.bounds = registersMidi;
    this.rings = registersMidi.length - 1;
  }

  static async load(url, registersMidi) {
    return new PianoTrack(await fetch(url).then((r) => r.json()), registersMidi);
  }

  ringOf(pitch) {
    for (let r = 0; r < this.rings; r++) if (pitch < this.bounds[r + 1]) return r;
    return this.rings - 1;
  }

  countUpTo(t) {
    let lo = 0;
    let hi = this.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  envelope(n, t) {
    const dt = t - n.start;
    if (dt < 0) return 0;
    const v = (n.velocity / 127) * Math.exp(-dt / this.decay);
    if (t <= n.soundingEnd) return v;
    const r = 1 - (t - n.soundingEnd) / this.release;
    return r > 0 ? v * r : 0;
  }

  // Float32Array(rings * 12): index ring * 12 + fifths position
  activation(t, out = new Float32Array(this.rings * 12)) {
    out.fill(0);
    for (let i = this.countUpTo(t) - 1; i >= 0 && this.notes[i].start > t - this.maxSounding; i--) {
      const n = this.notes[i];
      const e = this.envelope(n, t);
      if (e <= 0) continue;
      const k = this.ringOf(n.pitch) * 12 + FIFTHS[n.pitch % 12];
      if (e > out[k]) out[k] = e;
    }
    return out;
  }

  // most recent k note onsets at or before t, newest first
  recent(t, k) {
    const out = [];
    for (let i = this.countUpTo(t) - 1; i >= 0 && out.length < k; i--) {
      const n = this.notes[i];
      out.push({ ...n, index: i, ring: this.ringOf(n.pitch), fifths: FIFTHS[n.pitch % 12] });
    }
    return out;
  }
}
