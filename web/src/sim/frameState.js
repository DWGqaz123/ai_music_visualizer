// Pure per-frame mappings: song time t -> piano ring inputs and the HUD sync box. No hidden state, so
// any t (after pause, seek, reload) gives the same values.

import { eventEnvelope } from '../data/EventTrack.js';
import { perceive } from '../garden/perceive.js';

const SECTOR = (2 * Math.PI) / 12;

// disc angle of fifths position 0, chosen so that `frontPitchClass` faces the camera (+z, angle pi/2)
export function sectorOffset(frontPitchClass) {
  return Math.PI / 2 - ((7 * frontPitchClass) % 12) * SECTOR;
}

// piano disc inputs: sector activation from the transcription, tonal direction
// (circle-of-fifths DFT k=1 of the MIDI chroma) and the most recent note onsets. gamma: the brightness curve
// (garden/perceive.js): glowLevel and notes.glow are the level and the notes' velocities as they drive the
// particles' brightness; the hammer's push and the particles' size use `vel` itself (the sector activation
// goes through the curve in the shader, ParticleSimGPU.js)
export function computePiano(t, { sampler, piano, params, gamma = 1 }) {
  const off = sectorOffset(params.frontPitchClass);
  const re = sampler.sample('piano', 'midi_tonal_re', t);
  const im = sampler.sample('piano', 'midi_tonal_im', t);
  const fifthsPos = ((Math.atan2(im, re) / (2 * Math.PI)) * 12 + 12) % 12;
  const notes = piano.recent(t, params.maxNotes);
  const n = params.maxNotes;
  const level = sampler.sample('piano', 'midi_register_all', t);
  const vel = Array.from({ length: n }, (_, i) => (notes[i] ? notes[i].velocity / 127 : 0));
  return {
    act: piano.activation(t),
    level,
    glowLevel: perceive(level, gamma),
    sectorOffset: off,
    tonalPos: fifthsPos,
    tonalAngle: off + fifthsPos * SECTOR,
    tonalMag: Math.min(1, 3 * sampler.sample('piano', 'midi_tonal_mag', t)),
    notes: {
      t: Array.from({ length: n }, (_, i) => notes[i]?.start ?? -1e4),
      vel,
      glow: vel.map((v) => perceive(v, gamma)),
      sector: Array.from({ length: n }, (_, i) => notes[i]?.fifths ?? 0),
      ring: Array.from({ length: n }, (_, i) => notes[i]?.ring ?? 0),
    },
  };
}

// brightness of the HUD sync box: the drum envelope of the recent drum events (attack / decay from
// params), each weighted by its low band (kick). Used to check audio/visual sync in recordings.
export function drumSync(t, drumTrack, params) {
  let sync = 0;
  for (const e of drumTrack.recent(t, params.maxEvents)) sync += Math.min(e.low, 1.5) * eventEnvelope(t - e.t, params.drumAttack, params.drumTau);
  return sync;
}
