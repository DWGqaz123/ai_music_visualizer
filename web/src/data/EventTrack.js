// Sorted list of onset events {t, strength, ...}. Visual envelopes are computed
// from (t - event.t) every frame, so nothing is "triggered" and pause/seek are
// automatically correct.

export class EventTrack {
  constructor(events, { minStrength = 0 } = {}) {
    this.events = events.filter((e) => e.strength >= minStrength).sort((a, b) => a.t - b.t);
    this.times = Float64Array.from(this.events, (e) => e.t);
  }

  // number of events with time <= t (binary search)
  countUpTo(t) {
    let lo = 0;
    let hi = this.times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // the most recent k events at or before t, newest first, each with its global index
  recent(t, k) {
    const n = this.countUpTo(t);
    const out = [];
    for (let i = n - 1; i >= 0 && out.length < k; i--) out.push({ ...this.events[i], index: i });
    return out;
  }

  inRange(t0, t1) {
    const a = this.countUpTo(t0 - 1e-9);
    const b = this.countUpTo(t1);
    return this.events.slice(a, b);
  }
}

// Visual event envelope (course 4.3): linear attack, exponential decay.
export function eventEnvelope(dt, attack, tau) {
  if (dt < 0) return 0;
  if (dt < attack) return dt / attack;
  return Math.exp(-(dt - attack) / tau);
}
