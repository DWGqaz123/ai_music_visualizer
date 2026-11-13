// Lyrics on a far wall above the garden (desktop sources with lyrics): the current line in white letters with
// a bloom glow, the next one smaller and dimmer underneath; the sung part lights up from left to right (no
// shake with the drums: tried, then dropped by the student). What shows is lyrics/wall.js (functions of t);
// this draws it.
// Each line is drawn once with Canvas 2D into a texture (system fonts, none shipped), with each word's
// left / right edge; the shader lights the letters left of the sung edge. Textures are kept for the lines
// round the current one only. The "wall" is no object of its own: a group of invisible planes 25 units behind
// the garden, turned after the camera's azimuth (not its pitch) with a 1 s lag, so the letters move a little
// against the garden.

import * as THREE from 'three/webgpu';
import { float, mix, smoothstep, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
import { LYRIC_WALL, followYaw, lineSize, sungPos, wallGeometry, wallLines, wallPose } from '../lyrics/wall.js';

const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const FONT_PX = 96; // letter size in the texture
const TEX_H = Math.round(FONT_PX * 1.35);
const PAD = Math.round(FONT_PX * 0.25);
const MAX_TEX_W = 4096;
const KEEP = [-2, 3]; // textures kept round the current line
const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;

// a line's texture: white letters on transparent, each word's [left, right] in u (0..1)
function drawLine(line) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const layout = (px) => {
    ctx.font = `500 ${px}px ${FONT}`;
    const widths = line.words.map((w) => ctx.measureText(w.text).width);
    const gaps = line.words.slice(0, -1).map((w, i) => (CJK.test(w.text.slice(-1)) && CJK.test(line.words[i + 1].text[0]) ? 0.08 : 0.3) * px);
    const total = widths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
    return { widths, gaps, total };
  };
  let px = FONT_PX;
  let l = layout(px);
  if (l.total + 2 * PAD > MAX_TEX_W) {
    px = Math.floor((px * (MAX_TEX_W - 2 * PAD)) / l.total);
    l = layout(px);
  }
  canvas.width = Math.ceil(l.total + 2 * PAD);
  canvas.height = TEX_H;
  ctx.font = `500 ${px}px ${FONT}`;
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  const edges = [];
  let x = PAD;
  line.words.forEach((w, i) => {
    ctx.fillText(w.text, x, TEX_H / 2);
    edges.push([x / canvas.width, (x + l.widths[i]) / canvas.width]);
    x += l.widths[i] + (l.gaps[i] ?? 0);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  return { tex, edges, w: canvas.width, h: TEX_H, fontPx: px };
}

// the sung edge in u: pos words sung (sungPos)
function sungU(entry, pos) {
  const n = entry.edges.length;
  if (pos <= 0) return 0;
  if (pos >= n) return 1;
  const j = Math.floor(pos);
  const [a, b] = entry.edges[j];
  return a + (pos - j) * (b - a);
}

export class LyricWall {
  constructor(view, g = LYRIC_WALL) {
    this.g = g;
    this.view = view; // the default camera view (GARDEN.camera): the wall's height and letter size
    this.yaw = null; // the wall's turn after the camera (followYaw)
    this.lyrics = null; // parsed lyrics of the current song, or null
    this.gain = 1; // brightness (tuning panel)
    this.shown = true; // key L
    this.fade = 1; // out while the garden changes song
    this.lastAt = null;
    this.cache = new Map(); // line index -> drawLine()
    this.cacheOf = null; // the lyrics the cache belongs to
    this.geo = null;
    this.mesh = new THREE.Group();
    this.planes = Array.from({ length: 4 }, () => this.plane());
    this.planes.forEach((p) => this.mesh.add(p.mesh));
  }

  plane() {
    const blank = new THREE.CanvasTexture(document.createElement('canvas'));
    const map = texture(blank, uv()); // (its .value is swapped to the line shown)
    const sung = uniform(0); // u of the sung edge
    const soft = uniform(0.01); // its softness, in u
    const level = uniform(0); // brightness × visibility
    const unsung = uniform(this.g.unsung);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const a = map.a;
    const lit = float(1).sub(smoothstep(sung.sub(soft), sung.add(soft), uv().x));
    mat.colorNode = vec4(vec3(mix(unsung, float(1), lit).mul(level)), a);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.visible = false;
    return { mesh, map, sung, soft, level, unsung };
  }

  entry(index, line) {
    let e = this.cache.get(index);
    if (!e) {
      e = drawLine(line);
      this.cache.set(index, e);
    }
    return e;
  }

  // textures of other songs, and of lines far from the current one, are let go
  prune(lyrics, around) {
    if (this.cacheOf !== lyrics) {
      for (const e of this.cache.values()) e.tex.dispose();
      this.cache.clear();
      this.cacheOf = lyrics;
    }
    for (const [i, e] of this.cache) {
      if (i < around + KEEP[0] || i > around + KEEP[1]) {
        e.tex.dispose();
        this.cache.delete(i);
      }
    }
  }

  // camera: the scene camera; target: the orbit target (the garden centre); want: shown at all (not while
  // the garden changes song); now: real time, s
  update(t, { camera, target, want = true, now }) {
    const g = this.g;
    const dt = Math.min(0.1, now - (this.lastAt ?? now));
    this.lastAt = now;
    this.fade = Math.min(1, Math.max(0, this.fade + ((want ? 1 : -1) * dt) / g.fade));
    if (!this.geo || this.geo.aspect !== camera.aspect) this.geo = { ...wallGeometry(this.view, camera.fov, camera.aspect, g), aspect: camera.aspect };
    const geo = this.geo;
    // the wall turns after the camera's azimuth
    this.yaw = followYaw(this.yaw, Math.atan2(camera.position.x - target.x, camera.position.z - target.z), dt, g.followTau);
    const pose = wallPose(this.yaw, target, geo, g);
    this.mesh.position.set(...pose.position);
    this.mesh.rotation.y = pose.rotationY;

    for (const p of this.planes) p.mesh.visible = false;
    const gain = this.gain * this.fade;
    if (!this.lyrics || !this.shown || gain <= 0) return;
    const items = wallLines(this.lyrics, t, g);
    this.prune(this.lyrics, items.find((x) => x.slot === 'current')?.index ?? 0);
    items.slice(0, this.planes.length).forEach((it, n) => {
      const p = this.planes[n];
      const e = this.entry(it.index, it.line);
      const size = lineSize(e.w, e.h, e.fontPx, geo, it.slot, g);
      const next = it.slot === 'next';
      p.mesh.scale.set(size.w, size.h, 1);
      const below = next ? -(0.5 + g.next.gap + 0.5 * g.next.scale) * geo.glyph : 0;
      p.mesh.position.set(0, below, 0);
      p.map.value = e.tex;
      p.sung.value = next ? 1 : sungU(e, sungPos(it.line, t));
      p.soft.value = (0.15 * e.fontPx) / e.w;
      p.level.value = it.alpha * gain * g.intensity * (next ? g.next.level : 1);
      p.mesh.visible = true;
    });
  }
}
