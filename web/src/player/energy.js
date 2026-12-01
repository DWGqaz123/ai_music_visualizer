// The progress bar's shape: the whole song's loudness, all frequencies together, in `bins` columns
// (pure). From the decoded mix the player already has (every song has one, at once: no wait for an
// analysis). Each column: the RMS of its stretch of samples (every `stride`th, enough for a column of a
// few seconds), in dB, mapped to 0..1 from `range` dB below the loud end (the 95th percentile) up to it.

export function energyProfile(channels, bins = 400, { stride = 8, range = 30 } = {}) {
  const n = channels[0].length;
  const out = new Float32Array(bins);
  const db = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    const a = Math.floor((b * n) / bins);
    const e = Math.max(a + 1, Math.floor(((b + 1) * n) / bins));
    let sum = 0;
    let count = 0;
    for (const ch of channels) {
      for (let i = a; i < e; i += stride) {
        sum += ch[i] * ch[i];
        count++;
      }
    }
    db[b] = 10 * Math.log10(sum / Math.max(1, count) + 1e-12);
  }
  const top = [...db].sort((x, y) => x - y)[Math.min(bins - 1, Math.floor(bins * 0.95))];
  for (let b = 0; b < bins; b++) out[b] = Math.min(1, Math.max(0, (db[b] - (top - range)) / range));
  return out;
}

// an AudioBuffer's channels (at most two)
export const channelsOf = (buffer) => Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
