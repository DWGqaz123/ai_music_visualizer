// Brass and strings: parameters and the pure per-frame mappings (song time t -> shape). No hidden
// state, so pause / seek / reload give the same picture. Prototype, shown by wind-lab.html only.
//   brass    a crown of twelve horns round the record, one per pitch class (the piano's circle-of-fifths
//            sectors); a chord opens its horns, an attack punches them outwards
//   strings  four sections of fine threads arching behind the garden, low to high; the bow is a light that
//            runs along them and turns round at each new bow (onset)
// src: { at(name, t) -> value } with names listed in wind-lab.js

export const WIND = {
  brass: {
    radius: 1.66,
    y: 0.12,
    tilt: 0.75, // rad above the horizontal
    rest: 0.1,
    length: 0.75, // length of a fully sounding horn
    punch: 0.45, // extra at an attack
    punchTau: 0.16,
    mouth: 0.17, // radius of the mouth
    color: [1.0, 0.74, 0.22],
  },
  strings: {
    sections: 4,
    threads: 9, // per section
    points: 160,
    from: 1.1 * Math.PI, // arc behind the garden
    to: 1.9 * Math.PI,
    radius: [2.75, 3.35],
    y: [0.25, 2.05], // low section .. high section
    spread: 0.36, // height of one section
    arch: 0.5, // the middle is higher than the ends
    sway: 0.05,
    bow: 1.5, // bow strokes per arc and second at most
    color: [0.3, 0.95, 0.68],
  },
};

const smooth = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

// centre line of the tube at age `a` (s): [x, y, z, radius, light]
export function saxPoint(src, t, a, s = WIND.sax) {
  const at = t - a;
  let pitch = 0;
  let wsum = 0;
  let level = 0;
  for (let k = -3; k <= 3; k++) {
    const x = Math.max(0, Math.min(t, at + k * s.glide)); // (never past the note sounding now)
    const w = Math.exp(-(k * k) / 4);
    pitch += w * src.at('pitch', x);
    level += w * src.at('level', x);
    wsum += w;
  }
  pitch /= wsum;
  level = at < 0 ? 0 : level / wsum;
  const semis = Math.max(-16, Math.min(16, pitch - src.median));
  const bright = at < 0 ? 0 : src.at('bright', at);
  const now = src.at('level', t);
  const fade = (1 - a / s.memory) ** 1.4;
  const flare = Math.exp(-a / s.bellLen);
  const phi = s.front + a * s.sweep;
  const hook = now * s.hook * (Math.exp(-a / 0.09) * 1.3 - 1.2 * Math.exp(-(((a - 0.26) / 0.16) ** 2)));
  const R = s.radius + now * 0.16 * Math.exp(-a / 0.1);
  const y = s.y + semis * s.perSemi + a * s.rise + hook;
  const sound = smooth(0.02, 0.2, level);
  const radius = sound * (s.tube + s.tubeLevel * level * level * (0.35 + 0.65 * fade)) + s.bell * now * flare ** 2;
  const light = sound * fade * (0.35 + 0.65 * level) * (0.6 + 0.8 * bright) + now * flare * 0.6;
  return [R * Math.cos(phi), y, R * Math.sin(phi), radius, light];
}

// one horn per pitch class: { length, light }
export function brassFrame(src, t, b = WIND.brass) {
  const level = src.at('level', t);
  let punch = 0;
  for (const [on, strength] of src.onsets) if (on <= t && t - on < 1) punch += strength * (1 - Math.exp(-(t - on) / 0.012)) * Math.exp(-(t - on) / b.punchTau);
  punch = Math.min(1.2, punch);
  return Array.from({ length: 12 }, (_, p) => {
    const w = level * smooth(0.12, 0.7, src.chroma(p, t)); // only the notes of the chord
    return { length: w < 0.03 ? 0 : b.rest + w * (b.length + punch * b.punch), open: w, light: w * (0.45 + 0.9 * punch) };
  });
}

// the bow: position 0..1 along the arc and direction, from the onsets before t (alternating strokes)
export function bowAt(all, t, gap = 0.45) {
  const onsets = [];
  for (const o of all) if (!onsets.length || o[0] - onsets.at(-1)[0] >= gap) onsets.push(o);
  let k = -1;
  while (k + 1 < onsets.length && onsets[k + 1][0] <= t) k++;
  const t0 = k < 0 ? 0 : onsets[k][0];
  const t1 = onsets[k + 1]?.[0] ?? t0 + 2;
  const u = 1 - (1 - Math.min(1, (t - t0) / Math.max(0.4, t1 - t0))) ** 1.5;
  return { pos: k % 2 === 0 ? u : 1 - u, attack: Math.exp(-(t - t0) / 0.25) };
}

// thread `j` of section `i` at arc position u: [x, y, z]
export function stringPoint(i, j, u, lv, t, s = WIND.strings) {
  const f = j / (s.threads - 1);
  const sec = i / (s.sections - 1);
  const th = s.from + (s.to - s.from) * u;
  const R = s.radius[0] + (s.radius[1] - s.radius[0]) * (0.7 * sec + 0.3 * f);
  const breathe = 1 + 0.9 * lv;
  const ends = Math.sin(Math.PI * u);
  const base = s.y[0] + (s.y[1] - s.y[0]) * sec;
  const wave = Math.sin(u * 9 + t * 0.9 + i * 1.9 + f * 2.2) * s.sway + Math.sin(u * 21 - t * 1.7 + j) * s.sway * 0.35;
  const y = base + s.arch * ends + (f - 0.5) * s.spread * breathe * (0.3 + 0.7 * ends) + wave * (0.5 + 1.6 * lv);
  return [R * Math.cos(th), y, R * Math.sin(th)];
}
