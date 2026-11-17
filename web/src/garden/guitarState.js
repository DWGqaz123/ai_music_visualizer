// Guitar string ring (deep layer, a song with a guitar): parameters and the pure per-frame mapping
// (song time t -> string state). No hidden state: pause / seek / reload give the same picture.
//
// Six thin horizontal rings of light round the record, in its plane, low string inside, high outside.
// Each string is one register of the guitar stem (features.py guitar_strings: str_<i>, str_r<i>_<p>).
// A pluck (an onset of the guitar stem) sets the strings vibrating like a plucked string: a sum of
// standing-wave modes, the higher ones dying away faster (tau_n = tau_1 / n, the Karplus-Strong
// picture: every round trip loses a little, high frequencies more).
//   where     the vibration sits on the circle-of-fifths sectors of the pitch classes the string plays,
//             facing the same way as the piano rings' sectors (same chord -> same direction)
//   strum     one onset reaches the strings one after the other, `strumStep` s apart: down strokes
//             (onset nearer a beat, events.json `dir` 1) from the low string out, up strokes back in
//   timbre    distortion (spectral flatness) thickens the strings and adds a fine fast shiver
//   lead      instrumental music: the brightest string follows the guitar's pitch, its sector only
// Displacement of string i at angle theta (rad, x = r cos, z = r sin, as the piano disc):
//   d_i(theta, t) = c_i,p(theta) * sum_n a_n M_i,n(t) sin(n pi u(theta))
//   M_i,n(t)      = sum_k E_i,k cos(2 pi n f1 dt_k) exp(-dt_k / tau_n),  dt_k = t - (t_k + delay_i,k)
// u is the position inside the sector (0..1): each lit sector vibrates like a string fixed at both ends
// (its sector edges). E_i,k = onset strength x the string's level just after the onset.

import { perceive, perceiveTo } from './perceive.js';

const SECTOR = (2 * Math.PI) / 12;

export const STRINGS = {
  count: 6,
  // two radius candidates: tight just outside the record edge (1.55), or wide (the default since
  // 2026-11-11: the student wanted the strings further apart). 2026-11-12, the student: the ring bigger, its
  // inner string clear of the record: wide moved out from 1.66..2.16 to 1.90..2.40, then (bigger again) to
  // 2.05..2.55 (same 0.1 spacing): the inner string 0.5 from the record's edge, more than the strings' swing
  // (amp 0.2); the outer one swings to ~2.75, inside the nearest drum beams (crash from 2.8)
  radii: {
    tight: [1.62, 1.66, 1.70, 1.74, 1.78, 1.82],
    wide: [2.05, 2.15, 2.25, 2.35, 2.45, 2.55],
  },
  y: 0.0, // height of the strings: the record's top face
  modes: 6,
  tau1: 0.8, // s, decay of the first mode; tau_n = tau1 / n
  f1: 2.2, // Hz, visual frequency of the first mode (mode n at n f1: <= 13 Hz, below the frame rate / 2)
  pluckAt: 0.27, // where in a sector the string is plucked (0..1): mode amplitudes a_n = sin(n pi p) / n
  strumStep: 0.015, // s between neighbouring strings in a strum
  maxOnsets: 6, // the most recent onsets that still ring
  excite: 1.0, // displacement scale per unit excitation (world units x amp)
  amp: 0.2, // radial displacement (world units) at full excitation of a fully lit sector (2026-11-12: 0.1 too small)
  lift: 0.6, // vertical share of the displacement (the camera looks from a low angle)
  tube: 0.0035, // tube radius when silent
  tubeLevel: 0.004, // extra at full level
  tubeDist: 0.006, // extra at full distortion
  shiver: 0.012, // displacement of the distortion shiver
  leadFocus: 0.85, // lead mode: share of the pitch's sector in the string's weights
  leadDim: 0.35, // lead mode: brightness of the other strings
  color: [1.0, 0.44, 0.06], // pure orange (2026-11-12; was amber 1.0 0.66 0.24): the bass mountain's 1.0 0.42 0.16 is redder
  brightness: 0.45, // overall factor (2026-11-11: the student found 1.0 too bright)
  fade: 0.8, // s, fade in / out of the whole ring (shown only with a guitar)
};

// mode amplitudes a_n of a string plucked at `pluckAt`
export const modeAmps = (g = STRINGS) => Array.from({ length: g.modes }, (_, k) => Math.sin((k + 1) * Math.PI * g.pluckAt) / (k + 1));

// delay of string i for a stroke (dir 1 down: low string first; -1 up: high string first)
export const strumDelay = (i, dir, g = STRINGS) => (dir < 0 ? g.count - 1 - i : i) * g.strumStep;

// register of a MIDI pitch among the strings (bounds: the features' registersMidi)
export function stringOf(midi, bounds) {
  for (let i = 0; i < bounds.length - 1; i++) if (midi < bounds[i + 1]) return i;
  return bounds.length - 2;
}

// string state at t. src: { sampler (guitar channels; read 0 when muted), onsets (EventTrack of the
// guitar onsets; empty when muted), lead (bool), bounds (registersMidi) }. gamma: the brightness curve
// (perceive.js): in `glow` the level and the excitation go through it (the 0.06 floor does not), and
// `glowLevel` is the level as the shader's light along the string uses it; the vibration and the tube's
// thickness use `level` and `modes` as they are
export function guitarFrame(t, { sampler, onsets, lead = false, bounds = [40, 46, 52, 58, 64, 72, 88] }, g = STRINGS, out = null, gamma = 1) {
  const n = g.count;
  const m = g.modes;
  out ??= { level: new Float32Array(n), glow: new Float32Array(n), glowLevel: new Float32Array(n), chroma: new Float32Array(n * 12), modes: new Float32Array(n * m), distortion: 0, lead: null };
  out.modes.fill(0);
  for (let i = 0; i < n; i++) {
    const lv = sampler.sample('guitar', `str_${i}`, t);
    out.level[i] = lv;
    for (let p = 0; p < 12; p++) out.chroma[i * 12 + p] = lv > 0.005 ? sampler.sample('guitar', `str_r${i}_${p}`, t) : 0;
  }
  out.distortion = sampler.sample('guitar', 'distortion', t);
  // plucks: the most recent onsets, each reaching the strings one after the other
  const recent = onsets.recent(t, g.maxOnsets); // (a later onset reaches no string before t)
  for (const e of recent) {
    for (let i = 0; i < n; i++) {
      const t0 = e.t + strumDelay(i, e.dir ?? 1, g);
      const dt = t - t0;
      if (dt < 0 || dt > 6 * g.tau1) continue;
      // the string's level just after the pluck: a register that does not sound is not plucked
      const E = Math.min(1.5, e.strength) * sampler.sample('guitar', `str_${i}`, t0 + 0.04);
      for (let k = 0; k < m; k++) {
        const h = k + 1;
        out.modes[i * m + k] += E * Math.cos(2 * Math.PI * h * g.f1 * dt) * Math.exp(-dt / (g.tau1 / h));
      }
    }
  }
  // lead (instrumental music): the string of the guitar's pitch carries the light, in its sector
  out.lead = null;
  if (lead) {
    const conf = sampler.sample('guitar', 'pitch_conf', t);
    const pitch = sampler.sample('guitar', 'pitch_midi', t);
    if (conf > 0.3 && Number.isFinite(pitch)) {
      const s = stringOf(pitch, bounds);
      const pc = ((Math.round(pitch) % 12) + 12) % 12;
      out.lead = { string: s, pc, amount: Math.min(1, conf) };
      for (let p = 0; p < 12; p++) {
        const c = out.chroma[s * 12 + p];
        out.chroma[s * 12 + p] = (1 - g.leadFocus * out.lead.amount) * c + (p === pc ? g.leadFocus * out.lead.amount : 0);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    let ex = 0;
    for (let k = 0; k < m; k++) ex += Math.abs(out.modes[i * m + k]);
    const dim = out.lead && out.lead.string !== i ? g.leadDim : 1;
    out.glowLevel[i] = perceive(out.level[i], gamma);
    out.glow[i] = dim * (0.06 + 0.55 * out.glowLevel[i] + 0.35 * perceiveTo(Math.min(1.5, ex), 1.5, gamma));
  }
  return out;
}

// position of an angle on the sectors: the pitch class of its sector and where in the sector (0..1)
// off: angle of fifths position 0 (frameState.sectorOffset, shared with the piano rings)
export function sectorAt(theta, off) {
  const pos = (theta - off) / SECTOR;
  const k = Math.round(pos);
  const fifths = ((k % 12) + 12) % 12;
  return { pc: (fifths * 7) % 12, u: pos - k + 0.5 };
}

// radial displacement of string i at angle theta (the shader computes the same, plus the shiver)
export function stringOffset(f, i, theta, off, g = STRINGS, amps = modeAmps(g)) {
  const { pc, u } = sectorAt(theta, off);
  const w = f.chroma[i * 12 + pc];
  let d = 0;
  for (let k = 0; k < g.modes; k++) d += amps[k] * f.modes[i * g.modes + k] * Math.sin((k + 1) * Math.PI * u);
  return g.amp * g.excite * w * d;
}
