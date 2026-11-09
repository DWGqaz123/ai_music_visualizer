// Analysis data for a song that has none yet (an imported file before its features are computed): every
// feature reads 0, no onsets, no beats, no piano notes. The garden draws it as a quiet passage: the
// mountain at rest, the record still, no beams. Same shapes as the real data (FeatureSampler,
// events.json, piano_notes.json), so the garden code does not change.

const ZERO = new Float32Array(1);

export const silentSampler = {
  has: () => false,
  sample: () => 0,
  channel: () => ZERO,
};

export const silentEvents = { onsets: { drums: [] }, beats: { beats: [], downbeats: [] } };

export const silentNotes = { notes: [] };

// piano register split used when a song has no config of its own
export const DEFAULT_REGISTERS = [21, 52, 68, 109];
