// Pure per-frame mapping: song time t -> all uniform values. No hidden state,
// so any t (after pause, seek, reload) produces the same picture inputs.

import { eventEnvelope } from '../data/EventTrack.js';

const SECTOR = (2 * Math.PI) / 12;

// disc angle of fifths position 0, chosen so that `frontPitchClass` faces the camera (+z, angle pi/2)
export function sectorOffset(frontPitchClass) {
  return Math.PI / 2 - ((7 * frontPitchClass) % 12) * SECTOR;
}

// piano disc inputs: sector activation from the transcription, tonal direction
// (circle-of-fifths DFT k=1 of the MIDI chroma) and the most recent note onsets
export function computePiano(t, { sampler, piano, params }) {
  const off = sectorOffset(params.frontPitchClass);
  const re = sampler.sample('piano', 'midi_tonal_re', t);
  const im = sampler.sample('piano', 'midi_tonal_im', t);
  const fifthsPos = ((Math.atan2(im, re) / (2 * Math.PI)) * 12 + 12) % 12;
  const notes = piano.recent(t, params.maxNotes);
  const n = params.maxNotes;
  return {
    act: piano.activation(t),
    level: sampler.sample('piano', 'midi_register_all', t),
    sectorOffset: off,
    tonalPos: fifthsPos,
    tonalAngle: off + fifthsPos * SECTOR,
    tonalMag: Math.min(1, 3 * sampler.sample('piano', 'midi_tonal_mag', t)),
    notes: {
      t: Array.from({ length: n }, (_, i) => notes[i]?.start ?? -1e4),
      vel: Array.from({ length: n }, (_, i) => (notes[i] ? notes[i].velocity / 127 : 0)),
      sector: Array.from({ length: n }, (_, i) => notes[i]?.fifths ?? 0),
      ring: Array.from({ length: n }, (_, i) => notes[i]?.ring ?? 0),
    },
  };
}

export function computeFrame(t, { sampler, beats, drumTrack, params, bassPitchMedian }) {
  const p = params;
  const bassLevel = sampler.sample('bass', 'level', t);
  const bassFast = sampler.sample('bass', 'env_fast', t);
  const bassSlow = sampler.sample('bass', 'env_slow', t);
  const pitch = sampler.sample('bass', 'pitch_midi', t);
  const conf = sampler.sample('bass', 'pitch_conf', t);

  // AM breathing: A(t) = A0 * (1 + m * env(t)), carrier locked to the beat grid
  const carrier = 0.5 - 0.5 * Math.cos((2 * Math.PI * beats.beatPos(t)) / p.breathBeats);
  const coreScale = 1 + p.breathA0 * (1 + p.breathM * bassSlow) * carrier;

  const semis = Math.max(-12, Math.min(12, pitch - bassPitchMedian)) * Math.min(1, conf * 1.5) * bassLevel;

  const events = drumTrack.recent(t, p.maxEvents);
  // recent kicks (drum events' `low` field = DrumSep kick) for the drums -> core coupling
  const ev = {
    t: new Array(p.maxEvents).fill(-1e4),
    low: new Array(p.maxEvents).fill(0),
  };
  let sync = 0;
  events.forEach((e, i) => {
    ev.t[i] = e.t;
    ev.low[i] = Math.min(e.low, 1.5);
    sync += ev.low[i] * eventEnvelope(t - e.t, p.drumAttack, p.drumTau);
  });

  return {
    coreScale,
    coreLevel: bassLevel,
    coreEnv: bassFast,
    coreLift: semis * p.pitchLift,
    coreHue: semis * 0.03,
    flowAmp: p.flowAmp + p.flowAmpEnv * bassFast,
    events: ev,
    sync,
  };
}
