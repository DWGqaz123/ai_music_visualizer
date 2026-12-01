// The drums on the lyric wall (pure; garden/LyricWall.js draws it; DESIGN.md 歌词升级第二批): the current line
// shakes, up and down with the kick and sideways with the snare, each hit strength × the kick beams'
// second-order response (garden/gardenState.js kickImpulse: 8 Hz, zeta 0.25); a kick also flashes the line
// × (1 + 0.15 × the same). A function of song time t over the garden's drum hits (BeamTrack: the deep layer's
// DrumSep kick and snare, the instant layer's low and mid band onsets), with the beams' density factor, so a
// busier song gives weaker hits. Nothing while the drums are not heard (muted, another stem soloed) or there
// are none. (Hi-hat flashes and sparks and crash ripples were tried and removed, 2026-11-14.)

import { GARDEN, kickImpulse, kickPeakTime } from '../garden/gardenState.js';
import { perceive } from '../garden/perceive.js';

export const LYRIC_DRUMS = {
  // displacement in letter heights at full strength; the kick flash, at most `max`
  shake: { kick: 0.06, snare: 0.04, flash: 0.15, max: 1.4 },
  window: 1.3, // s: hits older than this do nothing any more
};

const HMAX = kickImpulse(kickPeakTime(GARDEN.drums.kick), GARDEN.drums.kick);

// the drums at t. track: the BeamTrack (events { t, s, piece } sorted, autoDim per piece); heard: the drums
// are heard; shake: the tuning panel's strength (0..2); gamma: the brightness curve (garden/perceive.js): the
// kick's strength goes through it for the flash, not for the shake. Returns { flash (the current line's brightness
// factor), shake: { x, y } (letter heights) }
export function lyricDrumsAt(track, t, { heard = true, shake = 1, gamma = 1 } = {}, d = LYRIC_DRUMS) {
  const out = { flash: 1, shake: { x: 0, y: 0 } };
  if (!track || !heard || !track.events.length) return out;
  let kick = 0;
  for (let i = track.countUpTo(t - d.window); i < track.events.length; i++) {
    const e = track.events[i];
    const age = t - e.t;
    if (age < 0) break;
    if (e.piece !== 'kick' && e.piece !== 'snare') continue;
    const s = Math.min(1, e.s) * (track.autoDim[e.piece] ?? 1); // (weaker when the piece is hit densely)
    const h = kickImpulse(age) / HMAX; // (reused: the kick beams' throb)
    if (e.piece === 'kick') {
      out.shake.y += shake * d.shake.kick * s * h;
      kick += d.shake.flash * (perceive(e.s, gamma) * (track.autoDim[e.piece] ?? 1)) * Math.max(0, h);
    } else out.shake.x += shake * d.shake.snare * s * h;
  }
  out.flash = Math.min(d.shake.max, 1 + shake * kick);
  return out;
}
