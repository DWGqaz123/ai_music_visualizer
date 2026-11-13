// Lyrics on the far wall (lyrics/wall.js): lines and sung part at t, and where the wall is on
// screen with the garden's camera. All lyrics are made up for the tests.
import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { GARDEN } from '../src/garden/gardenState.js';
import { parseLrc, parseYrc } from '../src/lyrics/parse.js';
import { LYRIC_WALL, followYaw, lineSize, sungPos, wallGeometry, wallLines, wallPose } from '../src/lyrics/wall.js';

const g = LYRIC_WALL;
// LRC: lines back to back; the third ends where an empty line starts, then a gap
const lrc = parseLrc('[00:10.00]星星在闪\n[00:14.00]Walking slow tonight\n[00:18.00]最后\n[00:20.00]\n[00:30.00]Again\n', { duration: 40 });
const shown = (t) => wallLines(lrc, t).map((x) => [x.index, x.slot, +x.alpha.toFixed(2)]);

describe('lines on the wall at t', () => {
  it('the current line with the next one under it; nothing before the first', () => {
    expect(shown(5)).toEqual([]);
    expect(shown(9.8)).toEqual([]); // (fading in over 9.8 .. 10.2)
    expect(shown(10)).toEqual([[0, 'current', 0.5], [1, 'next', 0.5]]);
    expect(shown(12)).toEqual([[0, 'current', 1], [1, 'next', 1]]);
  });

  it('a change of line: crossfaded over 0.4 s round the boundary', () => {
    expect(shown(13.8)).toEqual([[0, 'current', 1], [1, 'next', 1]]);
    expect(shown(14)).toEqual([[0, 'current', 0.5], [1, 'next', 0.5], [1, 'current', 0.5], [2, 'next', 0.5]]);
    expect(shown(14.2)).toEqual([[1, 'current', 1], [2, 'next', 1]]);
  });

  it('a gap after a line: it fades out over 1.5 s, the next comes in at its start', () => {
    expect(shown(20)).toEqual([[2, 'current', 1], [3, 'next', 1]]);
    expect(shown(20.75)).toEqual([[2, 'current', 0.5], [3, 'next', 0.5]]);
    expect(shown(25)).toEqual([]);
    expect(shown(30)).toEqual([[3, 'current', 0.5]]); // the last line: nothing under it
  });

  it('the sung part: word by word, smoothly inside a word; estimated for a line-timed song', () => {
    const w = parseYrc('[1000,2000](1000,500,0)月(1500,500,0)光(2500,500,0)下').lines[0]; // a pause after 光
    expect(sungPos(w, 0.5)).toBe(0);
    expect(sungPos(w, 1.25)).toBeCloseTo(0.5, 9);
    expect(sungPos(w, 2.2)).toBe(2); // the pause: up to the end of 光
    expect(sungPos(w, 3)).toBe(3);
    expect(sungPos(lrc.lines[1], 15)).toBeCloseTo(0.75, 9); // 14..18, three words: 1.33 s each
  });

  it('is a function of t: played up to t or sought to t, the same', () => {
    const at = (t) => ({ lines: wallLines(lrc, t), sung: sungPos(lrc.lines[1], t) });
    let played;
    for (let k = 0; k <= 900; k++) played = at(k / 60);
    expect(at(15)).toEqual(played);
  });
});

describe('the wall following the camera', () => {
  it('a drag: the wall catches up with the 1 s lag (first order), the shorter way round', () => {
    let yaw = followYaw(null, 0, 1 / 60);
    for (let k = 0; k < 60; k++) yaw = followYaw(yaw, Math.PI / 6, 1 / 60); // the view turned 30 deg at once
    expect((Math.PI / 6 - yaw) / (Math.PI / 6)).toBeCloseTo(Math.exp(-1), 6); // 1 / e left after 1 s
    for (let k = 0; k < 900; k++) yaw = followYaw(yaw, Math.PI / 6, 1 / 60);
    expect(yaw).toBeCloseTo(Math.PI / 6, 6);
    let y2 = followYaw(null, Math.PI - 0.05, 1 / 60);
    y2 = followYaw(y2, -Math.PI + 0.05, 1 / 60);
    expect(y2).toBeGreaterThan(Math.PI - 0.05); // across +-180 deg: forwards, not the long way back
  });
});

// ---- on screen: the default view and a whole turn of the camera ----

const W = 1280;
const H = 760;
const FOV = 45;
// a two-minute made-up song: Chinese and English in turn, short and long lines
const zh = ['夜色温柔', '我在等一阵风吹过山谷和河流', '灯火慢慢亮起来', '心跳和雨声一样轻轻地落在窗台上面一直到天亮'];
const en = ['Hold on', 'Walking down the empty road again tonight', 'Every light is calling me', 'We were only dreaming of a place where the morning never ends and nobody leaves'];
const song = parseLrc(Array.from({ length: 30 }, (_, i) => `[${String(Math.floor((i * 4) / 60)).padStart(2, '0')}:${String((i * 4) % 60).padStart(2, '0')}.00]${(i % 2 ? en : zh)[(i >> 1) % 4]}`).join('\n'), { duration: 120 });
// the texture as LyricWall draws it, roughly: a CJK character one font size, a Latin letter 0.55
const FONT_PX = 96;
const texOf = (text) => ({ w: [...text].reduce((a, ch) => a + (/[㐀-鿿]/.test(ch) ? 1 : 0.55) * FONT_PX, 0) + 48, h: Math.round(FONT_PX * 1.35) });

describe('the wall on screen over a whole turn of the camera', () => {
  it('straight behind the garden, inside the view, too long lines shrunk', () => {
    const geo = wallGeometry(GARDEN.camera, FOV, W / H);
    const target = new Vector3(...GARDEN.camera.target);
    const off0 = new Vector3(...GARDEN.camera.position).sub(target);
    let yaw = null;
    let shrunk = 0;
    let checked = 0;
    const centreY = []; // the current line's centre on screen, fraction of the height from the top
    for (let t = 0; t < 120; t += 1 / 30) {
      // the view dragged round once in two minutes (the camera no longer turns by itself)
      const camYaw = (2 * Math.PI * t) / 120;
      yaw = followYaw(yaw, camYaw, 1 / 30);
      if (Math.abs(t - Math.round(t)) > 1e-6) continue;
      const cam = new PerspectiveCamera(FOV, W / H, 0.05, 100); // (SceneGPU's far plane)
      cam.position.copy(target).add(off0.clone().applyAxisAngle(new Vector3(0, 1, 0), camYaw));
      cam.lookAt(target);
      cam.updateMatrixWorld(true);
      const pose = wallPose(yaw, target, geo);
      const centre = new Vector3(...pose.position);
      const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw)); // the wall's +x
      const garden = target.clone().project(cam);
      for (const it of wallLines(song, t + 0.5)) {
        if (it.alpha < 1) continue;
        const tex = texOf(it.line.text);
        const size = lineSize(tex.w, tex.h, FONT_PX, geo, it.slot);
        const y = it.slot === 'next' ? -(0.5 + g.next.gap + 0.5 * g.next.scale) * geo.glyph : 0;
        // the letters' box (the texture's middle part, FONT_PX of its height)
        const half = (size.h * FONT_PX) / tex.h / 2;
        const pts = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => centre.clone().addScaledVector(right, (sx * size.w) / 2).add(new Vector3(0, y + sy * half, 0)).project(cam)));
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        checked++;
        // inside the view
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1);
        expect(Math.max(...xs)).toBeLessThanOrEqual(1);
        expect(Math.max(...ys), `t ${t}: ${it.line.text}`).toBeLessThanOrEqual(1);
        // no wider than 80 % of the view (+2 %: the camera looks down on the upright wall, and the wall is
        // turned up to the lag, so its ends are a little nearer than its centre)
        expect((Math.max(...xs) - Math.min(...xs)) / 2).toBeLessThanOrEqual(g.maxWidth + 0.02);
        if (size.scale < 1) shrunk++;
        if (it.slot === 'current') {
          // straight behind the garden centre, below it, inside the camera's far plane; on screen at screenY
          // in the default view
          expect(centre.y).toBeLessThan(target.y);
          expect(cam.position.distanceTo(centre)).toBeLessThan(100 - 10);
          if (t === 0) expect((1 - (Math.min(...ys) + Math.max(...ys)) / 2) / 2).toBeCloseTo(g.screenY, 2);
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          expect(cy, `t ${t}`).toBeGreaterThan(garden.y);
          // with the wall caught up (the view still): straight across from the garden's centre
          const still = new Vector3(...wallPose(camYaw, target, geo).position).project(cam);
          expect(still.x).toBeCloseTo(garden.x, 6);
          centreY.push((1 - cy) / 2);
        }
      }
    }
    console.log(`lyric wall: the current line's centre ${(centreY[0] * 100).toFixed(1)} % from the top; ${checked} line-seconds checked; shrunk ${shrunk}`);
    // a line too long for the view is shrunk to 80 % of its width
    const long = lineSize(80 * FONT_PX, Math.round(FONT_PX * 1.35), FONT_PX, geo);
    expect(long.scale).toBeLessThan(1);
    expect(long.w).toBeCloseTo(g.maxWidth * geo.viewWidth, 9);
  });
});
