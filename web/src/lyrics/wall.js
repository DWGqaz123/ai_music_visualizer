// Lyrics on a far wall above the garden (pure; garden/LyricWall.js draws it). What shows is a function of song
// time t alone (seeking gives the same picture); only the wall's turn after the camera is smoothed.
//   wallLines(lyrics, t, …)   what is shown: [{ index, line, slot, alpha, y, scale, level }], slot 'current' |
//                             'translation' (of the current line) | 'backing' (a line all in brackets) |
//                             'next'; y: its centre below the current line's, scale: its letter height, both in
//                             letter heights; level: its brightness factor
//   chorusAt(lyrics, t)       0..1, how far into a chorus (eased in and out over 1 s)
//   heldAt(line, held, t)     the held word being sung (or just sung): { index, scale }, or null
//   heldPush(…)               how far its neighbours move aside, each side
//   vocalBoost(v, strength)   the current line, by the voice's level v (0..1)
//   lineOwners(lines, level)  a duet: which singer each line belongs to ('vocals', 'vocals2' or null)
//   lineVoice(…)              the voice level v driving a line
//   wallGeometry(view, …)     where the wall is and how big its letters are, from the default view
//   wallPose(yaw, target, …)  the wall behind the garden, facing a camera at azimuth `yaw`
//   followYaw(…)              the wall's turn after the camera (first-order, tau): after a drag of the view it
//                             catches up in about a second
//   lineSize(…)               a line's size on the wall (shrunk when too wide)
//   wrapRows(…), breakLine(…) a long current line in two rows: whether, and where
// The lyrics upgrade (2026-11-14, DESIGN.md 歌词升级第一批): the voice drives the word being sung, held words
// swell, backing parts and lines, the chorus, a duet's lines tinted by their singer, translations.

import { PerspectiveCamera, Vector3 } from 'three';
import { perceive } from '../garden/perceive.js';

export const LYRIC_WALL = {
  distance: 75, // world units behind the garden centre, away from the camera (tried 25, 50, 112.5; inside the
  // camera's far plane at 100)
  screenY: 0.3, // the current line's centre, fraction of the view height from the top in the default view (the
  // student's choice, 2026-11-12, after 5.5 %, 8 %, 9 %, 13 %, then level with the garden centre (16.6 %) and
  // 3 units lower (21.3 %)); straight behind the garden, so the garden's upper part passes in front of it
  glyph: 0.03375, // the current line's letter height, fraction of the view height (default view; 75 % of 0.045;
  // tried 0.06, 0.045, 0.0225)
  maxWidth: 0.8, // a line is shrunk to at most this fraction of the view width
  next: { scale: 0.6, level: 0.3, gap: 0.25 }, // the next line: size, brightness, gap below (letter heights)
  fade: 0.4, // s, crossfade between two lines
  gapFade: 1.5, // s, a line fading out after it ends when no line follows straight away
  // (no word-by-word lighting: the sung part used to be full white and the rest 55 %, a word lit left to right
  // over its time; the student found it late against the sound and had it removed, 2026-11-14)
  intensity: 0.45, // white, over the bloom threshold (1.6, then 0.7 at first: too bright, the glow too big)
  glow: 0.35, // the share of the bloom the letters keep (SceneGPU.js lyricMask; the student, 2026-11-14: less glow)
  followTau: 1, // s
  // the lyrics upgrade (starting values)
  vocal: { base: 0.8, range: 0.6 }, // the current line: × (base + range × v) at strength 1
  // a held word: at `scale` as soon as it starts (the student, 2026-11-14: at once, not growing with it, and no
  // brighter), back to its size over `back` s after it ends; the words on its left and right in its row move
  // aside by its growth plus `push` letter sizes each side (the student, 2026-11-14), at most `maxPush`
  held: { scale: 1.12, back: 0.6, push: 0.15, maxPush: 0.45 },
  backing: { scale: 0.7, level: 0.6, drop: 0.15, gap: 0.3 }, // in-line backing (after the line, lower, in
  // letter heights) and backing lines (under the current one)
  chorus: { scale: 1.15, level: 1.3, ease: 1 }, // the current line in a chorus; ease: s, in and out
  translation: { scale: 0.55, level: 0.5 },
  // a current line that would have to shrink below minScale to fit goes into two rows `pitch` letter heights
  // apart (both rows the same size, shrunk only when still too wide), broken nearest its middle: after a space
  // or punctuation first, else between CJK characters; never inside the backing part; the shorter side at
  // least minSide of the line (lyrics upgrade 2, 2026-11-14)
  wrap: { minScale: 0.85, pitch: 1.25, minSide: 0.3 },
  duet: { db: 3, tint: 0.6, blur: 0.12 }, // a line is a singer's when that voice is ≥ db louder over it; tint:
  // the strength of its glow in the singer's ring colour; blur: the glow's size, in letter heights
};

const clamp01 = (x) => Math.min(1, Math.max(0, x));

// the lines sung by the lead (backing lines left out), as indices into lyrics.lines (kept per lyrics)
const mains = new WeakMap();
function mainLines(lyrics) {
  let m = mains.get(lyrics);
  if (!m) {
    m = lyrics.lines.map((l, i) => (l.isBacking ? -1 : i)).filter((i) => i >= 0);
    mains.set(lyrics, m);
  }
  return m;
}

// position (in `main`) of the last main line that starts at or before t (-1: none)
function lineAt(lines, main, t) {
  let lo = 0;
  let hi = main.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[main[mid]].start <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// a line's visibility at t: in over `fade` centred on its start; out over `fade` centred on the next line's
// start (next: that line, or none), or over gapFade from its own end, whichever is sooner
function lineAlpha(line, next, t, g) {
  const h = g.fade / 2;
  const fadeIn = clamp01((t - (line.start - h)) / g.fade);
  const cross = next ? clamp01((next.start + h - t) / g.fade) : 1;
  const gap = clamp01(1 - (t - line.end) / g.gapFade);
  return Math.min(fadeIn, cross, gap);
}

const ease = (x) => x * x * (3 - 2 * x);

// how far into a chorus at t, 0..1: eased in over `ease` s round a chorus run's first start, out round its
// last end (the runs kept per lyrics)
const runs = new WeakMap();
export function chorusAt(lyrics, t, g = LYRIC_WALL) {
  let r = runs.get(lyrics);
  if (!r) {
    r = [];
    let cur = null;
    for (const k of mainLines(lyrics)) {
      const l = lyrics.lines[k];
      if (l.section === 'chorus') {
        if (cur) cur.end = l.end;
        else r.push((cur = { start: l.start, end: l.end }));
      } else cur = null;
    }
    runs.set(lyrics, r);
  }
  const h = g.chorus.ease / 2;
  let a = 0;
  for (const x of r) a = Math.max(a, Math.min(clamp01((t - (x.start - h)) / g.chorus.ease), clamp01((x.end + h - t) / g.chorus.ease)));
  return ease(a);
}

// opts: translation (shown); rows(index): 1 or 2, how many rows the line takes as the current line
export function wallLines(lyrics, t, g = LYRIC_WALL, { translation = true, rows = () => 1 } = {}) {
  const { lines } = lyrics;
  const main = mainLines(lyrics);
  const i = lineAt(lines, main, t + g.fade / 2);
  const ch = chorusAt(lyrics, t, g);
  const out = [];
  const gap = g.next.gap;
  for (const j of [i - 1, i]) {
    if (j < 0) continue;
    const k = main[j];
    const line = lines[k];
    const next = main[j + 1] !== undefined ? lines[main[j + 1]] : null;
    const alpha = lineAlpha(line, next, t, g);
    const inChorus = line.section === 'chorus' ? ch : 0;
    const scale = 1 + (g.chorus.scale - 1) * inChorus;
    const n = rows(k);
    if (alpha > 0) out.push({ index: k, line, slot: 'current', alpha, y: 0, scale, rows: n, level: 1 + (g.chorus.level - 1) * inChorus });
    // under it, in order: its translation, the backing lines sung with it, the next line
    let bottom = -(scale * (1 + (n - 1) * g.wrap.pitch)) / 2;
    const below = (s) => {
      const y = bottom - gap - s / 2;
      bottom = y - s / 2;
      return y;
    };
    if (alpha > 0 && translation && line.translation) out.push({ index: k, line, slot: 'translation', alpha, y: below(g.translation.scale), scale: g.translation.scale, level: g.translation.level });
    const until = main[j + 1] ?? lines.length;
    // (in its own time: it may come after the line has gone)
    for (let b = k + 1; b < until; b++) {
      const a = lineAlpha(lines[b], null, t, { ...g, gapFade: g.fade });
      if (a > 0) out.push({ index: b, line: lines[b], slot: 'backing', alpha: a, y: below(g.backing.scale), scale: g.backing.scale, level: g.backing.level });
    }
    if (next && alpha > 0) out.push({ index: main[j + 1], line: next, slot: 'next', alpha, y: below(g.next.scale), scale: g.next.scale, level: g.next.level });
  }
  return out;
}

// how far the words beside a held word move aside, each side, in the texture's px: half its growth plus the
// extra push, both following its swell (held: heldAt()'s; width: the word's, fontPx: the letter size)
export function heldPush(held, width, fontPx, g = LYRIC_WALL) {
  if (!held) return 0;
  const a = (held.scale - 1) / (g.held.scale - 1); // 0..1, how swollen
  return Math.min(g.held.maxPush * fontPx, ((held.scale - 1) * width) / 2 + g.held.push * fontPx * a);
}

// the wall, from the default view (view: { position, target }; fov in degrees, aspect): { height (of the
// current line's centre above the target), glyph (world letter height), viewWidth (world width of the view
// at the wall), depth (from the camera, along its view) }. The wall stands `distance` behind the target,
// square to the camera's level direction; the line straight behind the garden centre, as high as puts it at
// screenY in the default view (so a change of distance does not move it on screen).
export function wallGeometry(view, fov, aspect, g = LYRIC_WALL) {
  const cam = new PerspectiveCamera(fov, aspect, 0.05, 1000);
  const target = new Vector3(...view.target);
  cam.position.set(...view.position);
  cam.lookAt(target);
  cam.updateMatrixWorld(true);
  const level = target.clone().sub(cam.position).setY(0).normalize();
  const wallPoint = target.clone().addScaledVector(level, g.distance);
  // the ray through the view's centre column at screenY, to the wall
  const dir = new Vector3(0, 1 - 2 * g.screenY, 0.5).unproject(cam).sub(cam.position).normalize();
  const hit = cam.position.clone().addScaledVector(dir, wallPoint.clone().sub(cam.position).dot(level) / dir.dot(level));
  const fwd = cam.getWorldDirection(new Vector3());
  const depth = hit.clone().sub(cam.position).dot(fwd);
  const viewHeight = 2 * Math.tan((fov * Math.PI) / 360) * depth;
  return { height: hit.y - target.y, glyph: g.glyph * viewHeight, viewWidth: viewHeight * aspect, depth };
}

// the wall at the camera azimuth yaw (OrbitControls: the camera at target + (sin yaw, ., cos yaw)):
// { position, rotationY } (the wall's +z faces the camera)
export function wallPose(yaw, target, geo, g = LYRIC_WALL) {
  return {
    position: [target.x - Math.sin(yaw) * g.distance, target.y + geo.height, target.z - Math.cos(yaw) * g.distance],
    rotationY: yaw,
  };
}

// the wall's yaw following the camera's, first order (the shorter way round)
export function followYaw(wall, cam, dt, tau = LYRIC_WALL.followTau) {
  if (wall === null) return cam;
  let d = cam - wall;
  d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
  return wall + d * (1 - Math.exp(-dt / tau));
}

// a line on the wall: its texture is texW x texH px with letters fontPx high, shown k letter heights high.
// { w, h } world size of the plane, scale (1, or less when the line was shrunk to maxWidth)
export function lineSize(texW, texH, fontPx, geo, k = 1, g = LYRIC_WALL) {
  const h0 = (geo.glyph * k * texH) / fontPx;
  const w0 = (h0 * texW) / texH;
  const scale = Math.min(1, (g.maxWidth * geo.viewWidth) / w0);
  return { w: w0 * scale, h: h0 * scale, scale };
}

// the current line, by the voice: × (base + range × v) at strength 1, unchanged at strength 0; v through the
// brightness curve `gamma` (garden/perceive.js)
export function vocalBoost(v, strength = 1, g = LYRIC_WALL, gamma = 1) {
  return 1 + strength * (g.vocal.base - 1 + g.vocal.range * perceive(v, gamma));
}

// the held word being sung or just sung (held: the line's heldWords): full size from its start to its end,
// then back over `back` s (eased). { index, scale } or null
export function heldAt(line, held, t, g = LYRIC_WALL) {
  let best = null;
  line.words.forEach((w, i) => {
    if (!held?.[i] || t < w.start || t > w.end + g.held.back) return;
    const a = t <= w.end ? 1 : ease(1 - clamp01((t - w.end) / g.held.back));
    if (!best || a > best.a) best = { index: i, a };
  });
  return best && { index: best.index, scale: 1 + (g.held.scale - 1) * best.a };
}

// a duet: whose line each is, from the two voices' levels over it (level(stem, t), 0..1): the louder by at
// least `db` (mean level in dB, sampled every 50 ms), else null
export function lineOwners(lines, level, g = LYRIC_WALL) {
  const db = (stem, l) => {
    let sum = 0;
    let n = 0;
    for (let t = l.start; t < l.end; t += 0.05, n++) sum += level(stem, t);
    return 20 * Math.log10(Math.max(1e-6, n ? sum / n : 0));
  };
  return lines.map((l) => {
    const d = db('vocals', l) - db('vocals2', l);
    return d >= g.duet.db ? 'vocals' : d <= -g.duet.db ? 'vocals2' : null;
  });
}

// the voice driving a line at t (0..1): its singer's env_fast in a duet (the louder of the two when the line's
// singer is not known), else the lead's; a voice not heard (muted, another stem soloed) is 0.
// sample(stem, name, t): the song's features; heard(stem); owner: lineOwners()'s for the line
export function lineVoice(sample, heard, t, { duet = false, owner = null } = {}) {
  const env = (stem) => (heard(stem) ? sample(stem, 'env_fast', t) : 0);
  if (!duet) return env('vocals');
  return owner ? env(owner) : Math.max(env('vocals'), env('vocals2'));
}

// a current line in one row or two: two when one row would have to shrink below wrap.minScale
export function wrapRows(texW, texH, fontPx, geo, k = 1, g = LYRIC_WALL) {
  return lineSize(texW, texH, fontPx, geo, k, g).scale >= g.wrap.minScale ? 1 : 2;
}

const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const ENDS_PUNCT = /[\p{P}\p{S}]$/u;
const STARTS_PUNCT = /^[\p{Pe}\p{Pf}\p{Po}]/u; // closing brackets, closing quotes, commas, stops

// where a long line breaks into two rows: items, its words then its backing part's, on one row ({ text, x0,
// x1, backing } in px). The break goes before the returned item (-1: nowhere). Candidates are the gaps
// between words, never inside the backing part (between it and the line is fine) nor before punctuation
// (a comma that is a word of its own, as in some word-timed lyrics); both sides at least
// wrap.minSide of the line; after a space or punctuation first (Latin words always have a space between them),
// else between CJK characters; nearest the middle.
export function breakLine(items, g = LYRIC_WALL) {
  const n = items.length;
  if (n < 2) return -1;
  const x0 = items[0].x0;
  const total = items[n - 1].x1 - x0;
  const mid = x0 + total / 2;
  let best = null;
  for (let k = 1; k < n; k++) {
    const a = items[k - 1];
    const b = items[k];
    if (a.backing && b.backing) continue;
    if (STARTS_PUNCT.test(b.text)) continue; // (punctuation stays with the word before it)
    if (Math.min(a.x1 - x0, items[n - 1].x1 - b.x0) < g.wrap.minSide * total) continue;
    const cjkPair = CJK_CHAR.test(a.text.slice(-1)) && CJK_CHAR.test(b.text[0]) && !ENDS_PUNCT.test(a.text) && !b.backing;
    const c = { k, rank: cjkPair ? 1 : 0, dist: Math.abs((a.x1 + b.x0) / 2 - mid) };
    if (!best || c.rank < best.rank || (c.rank === best.rank && c.dist < best.dist)) best = c;
  }
  return best ? best.k : -1;
}
