// Continuous beat position from offline beat times: beatPos(t) = i + fraction
// between beat i and i+1. Outside the beat list it extrapolates with the
// nearest inter-beat interval. Deterministic in t, so seek-safe.

export class BeatGrid {
  constructor(beats) {
    this.beats = Float64Array.from(beats);
  }

  beatPos(t) {
    const b = this.beats;
    const n = b.length;
    if (n < 2) return 0;
    if (t <= b[0]) return (t - b[0]) / (b[1] - b[0]);
    if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / (b[n - 1] - b[n - 2]);
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (b[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo + (t - b[lo]) / (b[lo + 1] - b[lo]);
  }
}
