// Lyrics on a far wall above the garden (pure; garden/LyricWall.js draws it). What shows is a function of song
// time t alone (seeking gives the same picture); only the wall's turn after the camera is smoothed.
//   wallLines(lyrics, t)      the lines shown: [{ index, line, slot: 'current' | 'next', alpha }]
//   sungPos(line, t)          how far the line is sung, in words (2.5 = two words and half of the third)
//   wallGeometry(view, …)     where the wall is and how big its letters are, from the default view
//   wallPose(yaw, target, …)  the wall behind the garden, facing a camera at azimuth `yaw`
//   followYaw(…)              the wall's turn after the camera (first-order, tau): after a drag of the view it
//                             catches up in about a second
//   lineSize(…)               a line's size on the wall (shrunk when too wide)

import { PerspectiveCamera, Vector3 } from 'three';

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
  unsung: 0.55, // brightness of the part not sung yet
  intensity: 0.45, // white, over the bloom threshold (1.6, then 0.7 at first: too bright, the glow too big)
  followTau: 1, // s
};

const clamp01 = (x) => Math.min(1, Math.max(0, x));

// index of the last line that starts at or before t (-1: none)
function lineAt(lines, t) {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// a line's visibility at t: in over `fade` centred on its start; out over `fade` centred on the next line's
// start, or over gapFade from its own end, whichever is sooner
function lineAlpha(lines, k, t, g) {
  const line = lines[k];
  const h = g.fade / 2;
  const fadeIn = clamp01((t - (line.start - h)) / g.fade);
  const next = lines[k + 1];
  const cross = next ? clamp01((next.start + h - t) / g.fade) : 1;
  const gap = clamp01(1 - (t - line.end) / g.gapFade);
  return Math.min(fadeIn, cross, gap);
}

export function wallLines(lyrics, t, g = LYRIC_WALL) {
  const lines = lyrics?.lines;
  if (!lines?.length) return [];
  const i = lineAt(lines, t + g.fade / 2);
  const out = [];
  for (const k of [i - 1, i]) {
    if (k < 0) continue;
    const alpha = lineAlpha(lines, k, t, g);
    if (alpha <= 0) continue;
    out.push({ index: k, line: lines[k], slot: 'current', alpha });
    // its next line underneath, with it
    if (lines[k + 1]) out.push({ index: k + 1, line: lines[k + 1], slot: 'next', alpha });
  }
  return out;
}

// words sung at t, continuous: words over, plus the part of the one being sung
export function sungPos(line, t) {
  let pos = 0;
  for (const w of line.words) {
    if (t >= w.end) pos++;
    else {
      if (t > w.start) pos += (t - w.start) / (w.end - w.start);
      break;
    }
  }
  return pos;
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

// a line on the wall: its texture is texW x texH px with letters fontPx high. { w, h } world size of the
// plane, scale (1, or less when the line was shrunk to maxWidth)
export function lineSize(texW, texH, fontPx, geo, slot = 'current', g = LYRIC_WALL) {
  const k = slot === 'next' ? g.next.scale : 1;
  const h0 = (geo.glyph * k * texH) / fontPx;
  const w0 = (h0 * texW) / texH;
  const scale = Math.min(1, (g.maxWidth * geo.viewWidth) / w0);
  return { w: w0 * scale, h: h0 * scale, scale };
}
