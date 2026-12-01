// Events and notes for a song while its instant analysis is still running (the live sampler moves the
// mountain and the vocal ring meanwhile): no onsets, no beats, no piano notes, so no beams and the record
// stands still. Same shapes as the real data (events.json, piano_notes.json).

export const silentEvents = { onsets: { drums: [] }, beats: { beats: [], downbeats: [] } };

export const silentNotes = { notes: [] };

// piano register split used when a song has no config of its own
export const DEFAULT_REGISTERS = [21, 52, 68, 109];
