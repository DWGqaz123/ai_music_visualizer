// Lyrics on the far wall (lyrics/wall.js): lines and sung part at t, and where the wall is on
// screen with the garden's camera. All lyrics are made up for the tests.
import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { GARDEN } from '../src/garden/gardenState.js';
import { parseLrc, parseYrc } from '../src/lyrics/parse.js';
import { LYRIC_WALL, chorusAt, followYaw, heldAt, heldPush, lineOwners, breakLine, lineSize, lineVoice, vocalBoost, wallGeometry, wallLines, wallPose, wrapRows } from '../src/lyrics/wall.js';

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

  it('is a function of t: played up to t or sought to t, the same', () => {
    const at = (t) => wallLines(lrc, t);
    let played;
    for (let k = 0; k <= 900; k++) played = at(k / 60);
    expect(at(15)).toEqual(played);
  });
});

describe('the lyrics upgrade', () => {
  it('the current line follows the voice: × 0.8 at v = 0, × 1.4 at v = 1; strength 0 leaves it; the whole line alike', () => {
    expect(vocalBoost(0)).toBeCloseTo(0.8, 9);
    expect(vocalBoost(1)).toBeCloseTo(1.4, 9);
    expect(vocalBoost(0.5, 0)).toBe(1);
  });

  it("the voice: the lead's, 0 while muted; a duet: the line's singer, the louder when not known", () => {
    const sample = (stem) => ({ vocals: 0.7, vocals2: 0.3 })[stem];
    const all = () => true;
    expect(lineVoice(sample, all, 1)).toBe(0.7);
    expect(lineVoice(sample, (stem) => stem !== 'vocals', 1)).toBe(0); // muted
    expect(lineVoice(sample, all, 1, { duet: true, owner: 'vocals2' })).toBe(0.3);
    expect(lineVoice(sample, all, 1, { duet: true })).toBe(0.7);
    expect(lineVoice(sample, (stem) => stem !== 'vocals', 1, { duet: true })).toBe(0.3);
  });

  it('a duet: a line is the louder singer\'s by 3 dB or more, else not known', () => {
    const lines = [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }];
    // 0..1: vocals 0.5 vs 0.2 (8 dB); 1..2: 0.3 vs 0.4 (2.5 dB); 2..3: 0.1 vs 0.5 (14 dB)
    const lv = { vocals: [0.5, 0.3, 0.1], vocals2: [0.2, 0.4, 0.5] };
    expect(lineOwners(lines, (stem, t) => lv[stem][Math.min(2, Math.floor(t + 1e-6))])).toEqual(['vocals', null, 'vocals2']);
  });

  it('a held word: full size as soon as it starts (no brighter), back over 0.6 s after it ends; only that word', () => {
    const line = { words: [{ start: 0, end: 0.2 }, { start: 0.2, end: 2.2 }, { start: 2.2, end: 2.4 }] };
    const held = [false, true, false];
    expect(heldAt(line, held, 0.1)).toBeNull();
    expect(heldAt(line, held, 0.2)).toEqual({ index: 1, scale: g.held.scale });
    expect(heldAt(line, held, 1.2)).toEqual({ index: 1, scale: g.held.scale });
    expect(heldAt(line, held, 2.2)).toEqual({ index: 1, scale: g.held.scale });
    expect(heldAt(line, held, 2.2 + g.held.back / 2).scale).toBeCloseTo(1 + (g.held.scale - 1) / 2, 9);
    expect(heldAt(line, held, 2.2 + g.held.back + 0.01)).toBeNull();
  });

  it('the words beside a held word move aside with its swell: half its growth plus 0.15 letter sizes each side', () => {
    const line = { words: [{ start: 0, end: 0.2 }, { start: 0.2, end: 2.2 }, { start: 2.2, end: 2.4 }] };
    const held = [false, true, false];
    const at = (t) => heldPush(heldAt(line, held, t), 96, 96); // (a CJK character: as wide as it is high)
    expect(at(0.1)).toBe(0);
    expect(at(1)).toBeCloseTo(((g.held.scale - 1) * 96) / 2 + g.held.push * 96, 9); // 5.76 + 14.4 px
    expect(at(2.2 + g.held.back / 2)).toBeCloseTo(at(1) / 2, 9); // back together with it
    expect(at(2.2 + g.held.back + 0.01)).toBe(0);
    expect(heldPush({ scale: g.held.scale }, 2000, 96)).toBe(g.held.maxPush * 96); // (a long word: capped)
  });

  it('chorus: eased in and out over 1 s, the current line bigger and brighter; translation and backing under it', () => {
    const r = parseLrc('[00:00.00]verse\n[00:04.00]Hold me tight\n[00:04.00]抱紧我\n[00:06.00](hold me)\n[00:08.00]Never let go\n[00:12.00]verse two\n[00:16.00]hold me tight\n[00:20.00]never let go\n[00:24.00]end', { duration: 30 });
    expect(chorusAt(r, 3)).toBe(0);
    expect(chorusAt(r, 4)).toBeCloseTo(0.5, 9);
    expect(chorusAt(r, 6)).toBe(1);
    expect(chorusAt(r, 12)).toBeCloseTo(0.5, 9); // (its last line ends at 12)
    const at5 = wallLines(r, 5);
    expect(at5.map((x) => [x.slot, x.index])).toEqual([['current', 1], ['translation', 1], ['next', 3]]);
    expect(at5[0]).toMatchObject({ scale: g.chorus.scale, level: g.chorus.level });
    const at7 = wallLines(r, 7);
    expect(at7.map((x) => x.slot)).toEqual(['current', 'translation', 'backing', 'next']);
    expect(at7.map((x) => x.y).every((y, k, ys) => k === 0 || y < ys[k - 1])).toBe(true); // one under another
    expect(wallLines(r, 7, g, { translation: false }).map((x) => x.slot)).toEqual(['current', 'backing', 'next']);
    // a backing line after its line has gone: still shown, in its own time
    const late = parseLrc('[00:01.00]Hold on\n[00:20.00](ooh)\n[00:22.00]Next\n[00:30.00]end', { duration: 40 });
    late.lines[0].end = 3; // (sung over by 3 s, faded out by 4.5 s)
    expect(wallLines(late, 20.5).map((x) => [x.slot, x.index])).toEqual([['backing', 1]]);
    // a song with none of it: as before (the next line straight under the current one)
    expect(wallLines(lrc, 12).map((x) => [x.slot, x.y, x.scale])).toEqual([['current', 0, 1], ['next', -(0.5 + g.next.gap + 0.5 * g.next.scale), g.next.scale]]);
  });

  it('is a function of t: played up to t or sought to t, the same', () => {
    const r = parseYrc('[1000,6000](1000,300,0)a (1300,2500,0)b (3800,300,0)c\n[8000,2000](8000,1000,0)d (9000,1000,0)e', { translation: '[00:01.00]甲' });
    const at = (t) => ({ lines: wallLines(r, t), held: heldAt(r.lines[0], r.heldWords[0], t), ch: chorusAt(r, t) });
    let played;
    for (let k = 0; k <= 240; k++) played = at(k / 60);
    expect(at(4)).toEqual(played);
  });
});

describe('long lines in two rows', () => {
  // made-up items on one row: CJK characters 96 px, Latin letters 53 px, 20 px gaps
  const row = (words) => {
    let x = 0;
    return words.map(([text, backing]) => {
      const w = /[㐀-鿿]/.test(text) ? 96 * [...text].length : 53 * text.length;
      const it = { text, x0: x, x1: x + w, backing: !!backing };
      x += w + 20;
      return it;
    });
  };
  const at = (items, k) => [items.slice(0, k).map((i) => i.text).join(' '), items.slice(k).map((i) => i.text).join(' ')];

  it('Chinese with punctuation: after the punctuation when it is near enough the middle; never before it', () => {
    const items = row([...'我们一直走到天亮，也不肯停下来直到河流'].map((c) => [c]));
    expect(at(items, breakLine(items))[0]).toBe('我 们 一 直 走 到 天 亮 ，'.replace(' ，', ' ，')); // (the comma is a word of its own here)
    expect(items[breakLine(items)].text).not.toBe('，');
  });

  it('Chinese without punctuation: between characters, nearest the middle', () => {
    const items = row([...'心跳和雨声一样轻轻地落在窗台上面一直到天亮'].map((c) => [c]));
    expect(breakLine(items)).toBe(10);
  });

  it('English: between words, nearest the middle; punctuation off-centre does not win when a side would be under 30 %', () => {
    const items = row('We were only dreaming of a place where the morning never ends'.split(' ').map((w) => [w]));
    expect(at(items, breakLine(items))).toEqual(['We were only dreaming of a place', 'where the morning never ends']);
    const comma = row(['Oh,', 'we', 'were', 'only', 'dreaming', 'of', 'a', 'place', 'where', 'the', 'morning', 'never', 'ends'].map((w) => [w]));
    expect(breakLine(comma)).toBeGreaterThan(1); // ("Oh," alone is under 30 %)
  });

  it('a backing part is never cut; the break may come between it and the line', () => {
    const items = row([['Hold'], ['me'], ['tight'], ['tonight'], ['hold', 1], ['me', 1], ['tight', 1], ['tonight', 1], ['baby', 1]]);
    expect(breakLine(items)).toBe(4);
    // the only place outside the backing part leaves too little on one side: nowhere (one row, shrunk)
    const inner = row([['Hold'], ['on'], ['hold', 1], ['me', 1], ['tight', 1], ['tonight', 1], ['baby', 1], ['love', 1]]);
    expect(breakLine(inner)).toBe(-1);
  });

  it('only when it would shrink below 85 %: shrinking a little keeps one row', () => {
    const geo = wallGeometry(GARDEN.camera, FOV, W / H);
    const fit = (g.maxWidth * geo.viewWidth * FONT_PX) / geo.glyph; // the widest texture at full size
    expect(wrapRows(fit * 1.1, 154, FONT_PX, geo)).toBe(1); // shrunk to 91 %
    expect(wrapRows(fit * 1.25, 154, FONT_PX, geo)).toBe(2); // would be 80 %
    // two rows: the translation and the next line move down by a row
    const r = parseLrc('[00:01.00]Hold on\n[00:01.00]坚持\n[00:05.00]Next\n[00:09.00]end');
    const one = wallLines(r, 2);
    const two = wallLines(r, 2, g, { rows: () => 2 });
    expect(two.map((x) => x.y)).toEqual(one.map((x, k) => (k ? x.y - (g.wrap.pitch * 1) / 2 : 0)));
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
const estW = (x, px) => [...x].reduce((a, ch) => a + (/[㐀-鿿]/.test(ch) ? 1 : 0.55) * px, 0);
// a line's words, then its backing part's, on one row, as LyricWall lays them out (roughly)
const itemsOf = (line) => {
  let x = 0;
  return [...line.words.map((w) => ({ text: w.text, px: FONT_PX, backing: false })), ...(line.backing?.words ?? []).map((w) => ({ text: w.text, px: FONT_PX * g.backing.scale, backing: true }))].map((it, i) => {
    if (i) x += 0.3 * FONT_PX;
    const r = { ...it, x0: x, x1: x + estW(it.text, it.px) };
    x = r.x1;
    return r;
  });
};
const texOf = (text, backing = '') => ({ w: estW(text, FONT_PX) + (backing ? 0.3 * FONT_PX + estW(backing, FONT_PX * g.backing.scale) : 0) + 2 * 34, h: Math.round(FONT_PX * 1.6) });
// a current line's texture: one row, or two when it would shrink below wrap.minScale ({ w, h, rows })
const lineTex = (line, geo) => {
  const items = itemsOf(line);
  const one = { w: items[items.length - 1].x1 + 68, h: Math.round(FONT_PX * 1.6), rows: 1 };
  const k = breakLine(items);
  if (wrapRows(one.w, one.h, FONT_PX, geo) === 1 || k <= 0) return one;
  const rowW = (r) => r[r.length - 1].x1 - r[0].x0;
  return { w: Math.max(rowW(items.slice(0, k)), rowW(items.slice(k))) + 68, h: one.h + Math.round(g.wrap.pitch * FONT_PX), rows: 2 };
};
// the same song with all of the upgrade: translations (the same time tag twice), backing parts and lines, a
// chorus (two repeated lines in a row)
const richSong = parseLrc(Array.from({ length: 30 }, (_, i) => {
  const at = `[${String(Math.floor((i * 4) / 60)).padStart(2, '0')}:${String((i * 4) % 60).padStart(2, '0')}.00]`;
  if (i % 7 === 3) return `${at}(ooh ${i % 2 ? 'yeah yeah' : '啊啊'})`;
  const chorus = i % 10 >= 5 && i % 10 <= 6;
  // (and now and then a very long line: two rows)
  const long = i % 9 === 8 ? (i % 2 ? ' and every road we walked along the river until the morning came back home again to the light we left on the water' : '我们一直走到天亮也不肯停下来直到河流和山谷都安静下来，风吹过窗台上面的灯火慢慢亮起来照着回家的路') : '';
  const text = chorus ? (i % 10 === 5 ? 'Hold me tight (hold me)' : '别放开我的手（不放开）') : `${(i % 2 ? en : zh)[(i >> 1) % 4]}${long}${i % 3 === 0 ? (i % 2 ? ' (all night)' : '（一直）') : ''}`;
  return `${at}${text}\n${at}${i % 2 ? '每一盏灯都在呼唤我，直到天亮' : 'Every light is calling me until the morning'}`;
}).join('\n'), { duration: 120 });

describe('the wall on screen over a whole turn of the camera', () => {
  it.each([['plain', song], ['with translations, backing and a chorus', richSong]])('%s: straight behind the garden, inside the view, too long lines shrunk, nothing overlapping', (name, lyr) => {
    expect(name === 'plain' || (lyr.lines.some((l) => l.translation) && lyr.lines.some((l) => l.isBacking) && lyr.lines.some((l) => l.backing) && lyr.lines.some((l) => l.section === 'chorus'))).toBe(true);
    const geo = wallGeometry(GARDEN.camera, FOV, W / H);
    const target = new Vector3(...GARDEN.camera.target);
    const off0 = new Vector3(...GARDEN.camera.position).sub(target);
    let yaw = null;
    let shrunk = 0;
    let wrapped = 0;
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
      const boxes = [];
      for (const it of wallLines(lyr, t + 0.5, g, { rows: (k) => lineTex(lyr.lines[k], geo).rows })) {
        if (it.alpha < 1) continue;
        const tex = it.slot === 'translation' ? texOf(it.line.translation) : it.slot === 'current' ? lineTex(it.line, geo) : texOf(it.line.text, it.line.backing?.text);
        if (tex.rows === 2) wrapped++;
        const size = lineSize(tex.w, tex.h, FONT_PX, geo, it.scale);
        const y = it.y * geo.glyph;
        // the letters' box (the texture's middle part, FONT_PX of its height)
        const half = (size.h * FONT_PX * (1 + ((tex.rows ?? 1) - 1) * g.wrap.pitch)) / tex.h / 2; // (both rows)
        const pts = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => centre.clone().addScaledVector(right, (sx * size.w) / 2).add(new Vector3(0, y + sy * half, 0)).project(cam)));
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        boxes.push([Math.min(...ys), Math.max(...ys), it.slot]);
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
          if (t === 0 && name === 'plain') expect((1 - (Math.min(...ys) + Math.max(...ys)) / 2) / 2).toBeCloseTo(g.screenY, 2);
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          expect(cy, `t ${t}`).toBeGreaterThan(garden.y);
          // with the wall caught up (the view still): straight across from the garden's centre
          const still = new Vector3(...wallPose(camYaw, target, geo).position).project(cam);
          expect(still.x).toBeCloseTo(garden.x, 6);
          centreY.push((1 - cy) / 2);
        }
      }
      // the lines under one another do not overlap (translation, backing line, next line)
      boxes.sort((a, b) => b[1] - a[1]);
      for (let k = 1; k < boxes.length; k++) expect(boxes[k][1], `t ${t}: ${boxes[k - 1][2]} over ${boxes[k][2]}`).toBeLessThanOrEqual(boxes[k - 1][0] + 1e-9);
    }
    if (name !== 'plain') expect(wrapped).toBeGreaterThan(0); // (the very long lines: two rows)
    console.log(`lyric wall (${name}): ${wrapped} line-seconds in two rows; the current line's centre ${(centreY[0] * 100).toFixed(1)} % from the top; ${checked} line-seconds checked; shrunk ${shrunk}`);
    // a line too long for the view is shrunk to 80 % of its width
    const long = lineSize(80 * FONT_PX, Math.round(FONT_PX * 1.35), FONT_PX, geo);
    expect(long.scale).toBeLessThan(1);
    expect(long.w).toBeCloseTo(g.maxWidth * geo.viewWidth, 9);
  });
});
