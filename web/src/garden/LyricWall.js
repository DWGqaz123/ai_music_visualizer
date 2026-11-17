// Lyrics on a far wall behind the garden (desktop sources with lyrics): the current line in white letters, its
// translation and the backing lines sung with it under it, the next line smaller and dimmer below; the sung
// line as a whole follows the voice (no word-by-word lighting: tried, then dropped by the student); the current
// line alone shakes with the kick and the snare (lyrics/drums.js). What shows is
// lyrics/wall.js (functions of t); this draws it.
// Each line is drawn once with Canvas 2D into a texture (system fonts, none shipped), with each word's left /
// right edge, its backing part after it (smaller, dimmer, lower). Each frame a line's brightness across its
// texture (the voice, a held word) goes into a small column texture; a held word swells in the shader (sampled scaled about its centre, the other words where they are).
// A duet's line has a blurred copy of its letters, tinted in its singer's ring colour round the letters.
// Textures are kept for the lines round the current one only. The "wall" is no object of its own: a group of
// invisible planes 75 units behind the garden, turned after the camera's azimuth (not its pitch) with a 1 s lag,
// so the letters move a little against the garden.
// The letters keep only part of the bloom (LYRIC_WALL.glow: their material marks them in the scene pass's
// `lyricMask` channel, SceneGPU.js).

import * as THREE from 'three/webgpu';
import { abs, float, max, mrt, step, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { lyricDrumsAt } from '../lyrics/drums.js';
import { LYRIC_WALL, breakLine, followYaw, heldAt, heldPush, lineSize, lineVoice, vocalBoost, wallGeometry, wallLines, wallPose, wrapRows } from '../lyrics/wall.js';

const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const FONT_PX = 96; // letter size in the texture
const TEX_H = Math.round(FONT_PX * 1.6); // (room for a held word's swell and a duet's glow)
const PAD = Math.round(FONT_PX * 0.5); // (room for the words pushed aside by a held word)
const MAX_TEX_W = 4096;
const KEEP = [-2, 4]; // textures kept round the current line
const PLANES = 12; // two lines crossfading, each with its translation, backing lines and next line
const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;
const BLANK = new THREE.CanvasTexture(Object.assign(document.createElement('canvas'), { width: 1, height: 1 }));

const MEASURE = document.createElement('canvas').getContext('2d');

// a line's words, then its backing part's, laid out on one row at letter size px: [{ text, w, px, backing,
// x0, x1 }] (x from 0); the backing part smaller, 0.3 letter sizes after the line
function measure(words, backing, px) {
  const gapOf = (a, b, size) => (CJK.test(a.text.slice(-1)) && CJK.test(b.text[0]) ? 0.08 : 0.3) * size;
  const bpx = px * LYRIC_WALL.backing.scale;
  const items = [...words.map((w) => ({ text: w.text, px, backing: false })), ...backing.map((w) => ({ text: w.text, px: bpx, backing: true }))];
  let x = 0;
  items.forEach((it, i) => {
    MEASURE.font = `500 ${it.px}px ${FONT}`;
    it.w = MEASURE.measureText(it.text).width;
    if (i) x += it.backing && !items[i - 1].backing ? 0.3 * px : gapOf(items[i - 1], it, it.px);
    it.x0 = x;
    it.x1 = x + it.w;
    x = it.x1;
  });
  return items;
}

// a line's texture: white letters on transparent, in one row or two (broken by breakLine; each row centred);
// edges: its words' and its backing part's [left, right] in u, rowV: the v of each one's row centre.
// paint(ctx): draws the letters again (the glow layer)
function drawLine(words, backing = [], rows = 1) {
  let px = FONT_PX;
  let items = measure(words, backing, px);
  const k = rows === 2 ? breakLine(items) : -1;
  const parts = k > 0 ? [items.slice(0, k), items.slice(k)] : [items];
  const rowW = (r) => r[r.length - 1].x1 - r[0].x0;
  let widest = Math.max(...parts.map(rowW));
  if (widest + 2 * PAD > MAX_TEX_W) {
    px = Math.floor((FONT_PX * (MAX_TEX_W - 2 * PAD)) / widest);
    items = measure(words, backing, px);
    parts.splice(0, parts.length, ...(k > 0 ? [items.slice(0, k), items.slice(k)] : [items]));
    widest = Math.max(...parts.map(rowW));
  }
  const pitch = LYRIC_WALL.wrap.pitch * px;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(widest + 2 * PAD);
  canvas.height = TEX_H + (parts.length - 1) * Math.round(pitch);
  const H = canvas.height;
  // each item's place: its row centred
  const placed = parts.flatMap((r, ri) => {
    const off = PAD + (widest - rowW(r)) / 2 - r[0].x0;
    return r.map((it) => ({ ...it, x: it.x0 + off, y: TEX_H / 2 + ri * Math.round(pitch) }));
  });
  const paint = (c) => {
    c.textBaseline = 'middle';
    c.fillStyle = '#fff';
    for (const it of placed) {
      // the backing part: smaller, dimmer, a little lower
      c.font = `500 ${it.px}px ${FONT}`;
      c.globalAlpha = it.backing ? LYRIC_WALL.backing.level : 1;
      c.fillText(it.text, it.x, it.y + (it.backing ? LYRIC_WALL.backing.drop * px : 0));
    }
    c.globalAlpha = 1;
  };
  paint(canvas.getContext('2d'));
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  return {
    tex, glow: null, paint, w: canvas.width, h: H, fontPx: px, rows: parts.length,
    edges: placed.map((it) => [it.x / canvas.width, (it.x + it.w) / canvas.width]),
    rowV: placed.map((it) => 1 - it.y / H), // (the texture is flipped: v up)
    rowH: (pitch / 2) / H,
  };
}

// the blurred copy of a line's letters (a duet's tinted glow), drawn when first needed
function glowOf(e) {
  if (!e.glow) {
    const canvas = Object.assign(document.createElement('canvas'), { width: e.w, height: e.h });
    const ctx = canvas.getContext('2d');
    ctx.filter = `blur(${Math.round(LYRIC_WALL.duet.blur * e.fontPx)}px)`;
    e.paint(ctx);
    e.paint(ctx); // (twice: a fuller glow)
    e.glow = new THREE.CanvasTexture(canvas);
  }
  return e.glow;
}

export class LyricWall {
  constructor(view, g = LYRIC_WALL) {
    this.g = g;
    this.view = view; // the default camera view (GARDEN.camera): the wall's height and letter size
    this.yaw = null; // the wall's turn after the camera (followYaw)
    this.lyrics = null; // parsed lyrics of the current song, or null
    this.gain = 1; // brightness (tuning panel)
    this.translation = true; // translations shown (tuning panel)
    this.vocalGlow = 1; // how much the voice drives the current line (tuning panel)
    this.duetTint = g.duet.tint; // a duet's coloured glow (tuning panel)
    this.owners = null; // a duet: per line 'vocals' | 'vocals2' | null (lineOwners)
    this.colors = { vocals: [1, 1, 1], vocals2: [1, 1, 1] }; // the two vocal rings' colours
    this.shown = true; // key L
    this.fade = 1; // out while the garden changes song
    this.lastAt = null;
    this.shake = 1; // the shake and the kick flash (tuning panel)
    this.curve = 1; // the brightness curve (garden/perceive.js): the voice and the kick flash as brightness
    this.cache = new Map(); // `${line index}:${'line' | 'tr'}:${rows}` -> drawLine()
    this.rowsOf = new Map(); // line index -> 1 or 2 rows as the current line
    this.cacheOf = null; // the lyrics the cache belongs to
    this.geo = null;
    this.mesh = new THREE.Group(); // the wall
    this.colour = uniform(new THREE.Color(1, 1, 1)); // the letters' colour (the Colours panel)
    this.planes = Array.from({ length: PLANES }, () => this.plane());
    this.planes.forEach((p) => this.mesh.add(p.mesh));
  }

  plane() {
    const hA = uniform(-1); // the held word's [left, right] in u (none: -1), its row's centre and half height
    const hB = uniform(-1); // in v, and its swell
    const hV = uniform(0.5);
    const hH = uniform(0.5);
    const hS = uniform(1);
    const hD = uniform(0); // how far the words beside it move aside, each side, in u
    const level = uniform(0); // brightness × visibility × the voice × the kick flash
    const tint = uniform(new THREE.Color(0, 0, 0)); // the duet glow's colour × strength
    const u = uv().x;
    const v = uv().y;
    const c = hA.add(hB).mul(0.5);
    const inRow = step(abs(v.sub(hV)), hH); // the held word's row (a line in two rows: the other one stays)
    const d = hD.mul(inRow);
    // in its row the words on its left move left by d, those on its right right by d: read from u ± d, and
    // only where that is still their side of the held word
    const left = step(u, c);
    const uP = u.add(d.mul(left.mul(2).sub(1)));
    const side = left.mul(step(uP, hA)).add(float(1).sub(left).mul(step(hB, uP))); // (1: a neighbour's place)
    const keep = float(1).sub(inRow).add(inRow.mul(side));
    const uS = c.add(u.sub(c).div(hS)); // where the swollen held word is read from
    const vS = hV.add(v.sub(hV).div(hS));
    const inHeld = (x, y) => step(hA, x).mul(step(x, hB)).mul(step(abs(y.sub(hV)), hH));
    const map = texture(BLANK, vec2(uP, v));
    const mapS = texture(BLANK, vec2(uS, vS));
    const glow = texture(BLANK, vec2(uP, v));
    const aA = map.a.mul(float(1).sub(inHeld(uP, v))).mul(keep); // the letters, the held word left out
    const aB = mapS.a.mul(inHeld(uS, vS)); // the held word, swollen
    const letters = max(aA, aB);
    const halo = glow.a.mul(float(1).sub(letters));
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    mat.colorNode = vec4(vec3(letters).mul(this.colour).add(tint.mul(halo)).mul(level), 1);
    mat.mrtNode = mrt({ lyricMask: vec4(1, 1, 1, letters) }); // (additive: the mask is the letters' coverage)
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.visible = false;
    return { mesh, map, mapS, glow, hA, hB, hV, hH, hS, hD, level, tint };
  }

  // how many rows a line takes as the current line: two when one would shrink below wrap.minScale and it has
  // a place to break
  rows(index, line) {
    let n = this.rowsOf.get(index);
    if (n === undefined) {
      const items = measure(line.words, line.backing?.words ?? [], FONT_PX);
      const w = items[items.length - 1].x1 + 2 * PAD;
      n = wrapRows(w, TEX_H, FONT_PX, this.geo, 1, this.g) === 2 && breakLine(items, this.g) > 0 ? 2 : 1;
      this.rowsOf.set(index, n);
    }
    return n;
  }

  entry(index, kind, line, rows = 1) {
    const key = `${index}:${kind}:${rows}`;
    let e = this.cache.get(key);
    if (!e) {
      e = kind === 'tr' ? drawLine([{ text: line.translation }]) : drawLine(line.words, line.backing?.words, rows);
      this.cache.set(key, e);
    }
    return e;
  }

  // textures of other songs, and of lines far from the current one, are let go
  prune(lyrics, around) {
    const drop = (k, e) => {
      e.tex.dispose();
      e.glow?.dispose();
      this.cache.delete(k);
    };
    if (this.cacheOf !== lyrics) {
      for (const [k, e] of this.cache) drop(k, e);
      this.rowsOf.clear();
      this.cacheOf = lyrics;
    }
    for (const [k, e] of this.cache) {
      const i = Number(k.split(':')[0]);
      if (i < around + KEEP[0] || i > around + KEEP[1]) drop(k, e);
    }
  }

  // camera: the scene camera; target: the orbit target (the garden centre); want: shown at all (not while
  // the garden changes song); now: real time, s; voice: { sample(stem, name, t), heard(stem), duet } (the
  // features the current line follows: lineVoice); drums: { track (the garden's BeamTrack), heard }
  update(t, { camera, target, want = true, now, voice = null, drums = null }) {
    const g = this.g;
    const dt = Math.min(0.1, now - (this.lastAt ?? now));
    this.lastAt = now;
    this.fade = Math.min(1, Math.max(0, this.fade + ((want ? 1 : -1) * dt) / g.fade));
    if (!this.geo || this.geo.aspect !== camera.aspect) {
      this.geo = { ...wallGeometry(this.view, camera.fov, camera.aspect, g), aspect: camera.aspect };
      this.cacheOf = null; // (where long lines break depends on the view's width)
    }
    const geo = this.geo;
    // the wall turns after the camera's azimuth
    this.yaw = followYaw(this.yaw, Math.atan2(camera.position.x - target.x, camera.position.z - target.z), dt, g.followTau);
    const pose = wallPose(this.yaw, target, geo, g);
    this.mesh.position.set(...pose.position);
    this.mesh.rotation.y = pose.rotationY;

    for (const p of this.planes) p.mesh.visible = false;
    const gain = this.gain * this.fade;
    if (!this.lyrics || !this.shown || gain <= 0) return;
    // the drums: the shake moves the current line only (the student, 2026-11-14: not the whole wall)
    const dr = lyricDrumsAt(drums?.track, t, { heard: drums?.heard, shake: this.shake, gamma: this.curve });
    const sx = dr.shake.x * geo.glyph;
    const sy = dr.shake.y * geo.glyph;
    const items = wallLines(this.lyrics, t, g, { translation: this.translation, rows: (k) => this.rows(k, this.lyrics.lines[k]) }).slice(0, PLANES);
    const cur = items.find((x) => x.slot === 'current');
    this.prune(this.lyrics, cur?.index ?? 0);
    const sizes = items.map((it) => {
      const e = this.entry(it.index, it.slot === 'translation' ? 'tr' : 'line', it.line, it.slot === 'current' ? it.rows : 1);
      return { e, size: lineSize(e.w, e.h, e.fontPx, geo, it.scale, g) };
    });
    items.forEach((it, i) => {
      const p = this.planes[i];
      const { e, size } = sizes[i];
      p.mesh.scale.set(size.w, size.h, 1);
      const current = it.slot === 'current';
      p.mesh.position.set(current ? sx : 0, it.y * geo.glyph + (current ? sy : 0), 0);
      p.map.value = e.tex;
      p.mapS.value = e.tex;
      // the current line follows the voice and flashes with the kick; a held word swollen
      const v = voice && current ? lineVoice(voice.sample, voice.heard, t, { duet: voice.duet, owner: this.owners?.[it.index] }) : 0;
      p.level.value = it.alpha * gain * g.intensity * it.level * (current ? vocalBoost(v, this.vocalGlow, g, this.curve) * dr.flash : 1);
      const held = current ? heldAt(it.line, this.lyrics.heldWords?.[it.index], t, g) : null;
      const [a, b] = held ? e.edges[held.index] : [-1, -1];
      p.hA.value = a;
      p.hB.value = b;
      p.hV.value = held ? e.rowV[held.index] : 0.5;
      p.hH.value = e.rowH * 1.2;
      p.hS.value = held ? held.scale : 1;
      p.hD.value = held ? heldPush(held, (b - a) * e.w, e.fontPx, g) / e.w : 0;
      // a duet's line: a glow in its singer's colour
      const owner = it.slot === 'current' && this.duetTint > 0 ? this.owners?.[it.index] : null;
      p.glow.value = owner ? glowOf(e) : BLANK;
      const k = owner ? this.duetTint : 0;
      const col = owner ? this.colors[owner] : [0, 0, 0];
      p.tint.value.setRGB(col[0] * k, col[1] * k, col[2] * k);
      p.mesh.visible = true;
    });
  }
}
