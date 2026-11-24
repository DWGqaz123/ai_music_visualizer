// The saxophone's horn (deep layer, a song with a saxophone stem): parameters and the pure mapping (song
// time t -> the tube). No hidden state: pause / seek / reload give the same picture.
//   the bell    the note sounding now: its mouth opens with the level; just behind it the tube dips and
//               comes up again, the saxophone's J
//   the tube    the last `memory` seconds of the melody, trailing back along a spiral round the garden:
//               height = pitch, thickness = level, light = level and brightness of the tone
// src: { pitch(t), level(t), bright(t), median } (features.py wind_features and the level's fast envelope)

import { perceive } from './perceive.js';

export const SAX = {
  memory: 5.5, // s of melody kept in the tube
  segments: 260,
  sides: 18,
  front: 1.12, // rad, angle of the bell (PI / 2 = towards the camera)
  sweep: 1.02, // rad per second of age
  radius: 1.5, // from the garden axis (over the record's edge, inside the string ring)
  y: 0.95, // height of the median pitch
  perSemi: 0.047, // height per semitone
  rise: 0.06, // height per second of age: the old notes drift up
  tube: 0.008,
  tubeLevel: 0.05,
  bell: 0.15, // extra radius at the bell's mouth at full level
  bellLen: 0.17, // s of the tube over which the bell flares
  hook: 0.2, // the last part bends down and up into the bell (the saxophone's J)
  glide: 0.028, // s, smoothing step of the drawn pitch: steps become short curves, vibrato stays
  color: [1.0, 0.72, 0.3], // pale gold: 0.11 (OKLab) from the guitar strings' orange
  fade: 0.8, // s, fade in / out of the whole horn
};

const smooth = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

// centre line of the tube at age `a` (s): [x, y, z, radius, light]
export function saxPoint(src, t, a, s = SAX, gamma = 1) {
  const at = t - a;
  let pitch = 0;
  let wsum = 0;
  let level = 0;
  for (let k = -3; k <= 3; k++) {
    const x = Math.max(0, Math.min(t, at + k * s.glide)); // (never past the note sounding now)
    const w = Math.exp(-(k * k) / 4);
    pitch += w * src.pitch(x);
    level += w * src.level(x);
    wsum += w;
  }
  pitch /= wsum;
  level = at < 0 ? 0 : level / wsum;
  const semis = Math.max(-16, Math.min(16, pitch - src.median));
  const bright = at < 0 ? 0 : src.bright(at);
  const now = src.level(t);
  const fade = (1 - a / s.memory) ** 1.4;
  const flare = Math.exp(-a / s.bellLen);
  const phi = s.front + a * s.sweep;
  const hook = now * s.hook * (Math.exp(-a / 0.09) * 1.3 - 1.2 * Math.exp(-(((a - 0.26) / 0.16) ** 2)));
  const R = s.radius + now * 0.16 * Math.exp(-a / 0.1);
  const y = s.y + semis * s.perSemi + a * s.rise + hook;
  const sound = smooth(0.02, 0.2, level);
  const radius = sound * (s.tube + s.tubeLevel * level * level * (0.35 + 0.65 * fade)) + s.bell * now * flare ** 2;
  const light = sound * fade * (0.35 + 0.65 * perceive(level, gamma)) * (0.6 + 0.8 * perceive(bright, gamma)) + perceive(now, gamma) * flare * 0.6;
  return [R * Math.cos(phi), y, R * Math.sin(phi), radius, light];
}

// the whole tube, ages packed towards the bell: [x, y, z, radius, light, age] per segment
export function saxTube(src, t, s = SAX, gamma = 1) {
  return Array.from({ length: s.segments }, (_, i) => {
    const a = s.memory * (i / (s.segments - 1)) ** 1.7;
    return [...saxPoint(src, t, a, s, gamma), a];
  });
}
