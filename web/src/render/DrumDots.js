// Drum layer: every drum-piece onset (DrumSep kick / snare / toms / hh / ride /
// crash) becomes a coloured dot in screen space. Each piece owns a rectangular
// region; its hits follow a bounded random walk inside it (random direction,
// short step, reflected at the edges), so they scatter over the region while
// consecutive hits stay close. Hits closer in time than `bridgeGap` are linked
// by small bridge dots (a short afterglow chain). Positions are precomputed per
// event index and envelopes depend on (t - event time): pause / seek safe.

import * as THREE from 'three';

// main envelope: linear attack, exponential decay; plus a dim long tail
export function dotEnvelope(age, attack, tau, tailAmp = 0, tailTau = 1) {
  if (age < 0) return 0;
  if (age < attack) return age / attack;
  const a = age - attack;
  return (1 - tailAmp) * Math.exp(-a / tau) + tailAmp * Math.exp(-a / tailTau);
}

function hash01(a, b) {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// bounded random walk inside region [x0, x1, y0, y1] (NDC) or [x0, x1, y0, y1, z0, z1]
// (world, 3D garden); `step` is a fraction of the region size. Returns one [x, y(, z)] per hit.
export function regionWalk(count, region, step, seed) {
  const dims = region.length / 2;
  const out = [];
  const u = new Array(dims).fill(0.5);
  const reflect = (x) => (x < 0 ? -x : x > 1 ? 2 - x : x); // reflect at the edges
  for (let n = 0; n < count; n++) {
    if (n > 0) {
      const a = 2 * Math.PI * hash01(seed, n);
      const r = step * (0.6 + 0.4 * hash01(n, seed + 0.5));
      if (dims === 3) {
        const z = 2 * hash01(seed + 0.25, n) - 1; // uniform direction on the sphere
        const s = Math.sqrt(1 - z * z);
        u[0] = reflect(u[0] + r * s * Math.cos(a));
        u[1] = reflect(u[1] + r * s * Math.sin(a));
        u[2] = reflect(u[2] + r * z);
      } else {
        u[0] = reflect(u[0] + r * Math.cos(a));
        u[1] = reflect(u[1] + r * Math.sin(a));
      }
    }
    out.push(u.map((v, d) => region[2 * d] + v * (region[2 * d + 1] - region[2 * d])));
  }
  return out;
}

export class DrumDotTrack {
  // onsets: { kick: [{t, strength}], ... }; pieces: params.drumDots.pieces
  constructor(onsets, pieces, { attack }) {
    this.attack = attack;
    this.events = [];
    Object.entries(pieces).forEach(([name, cfg], pieceIndex) => {
      const hits = (onsets[name] ?? []).filter((e) => e.strength >= cfg.minStrength);
      const xy = regionWalk(hits.length, cfg.region, cfg.step, pieceIndex + 1);
      const life = attack + Math.max(5 * cfg.tau, 3 * cfg.tailTau);
      hits.forEach((e, n) => {
        this.events.push({ t: e.t, strength: e.strength, piece: name, n, x: xy[n][0], y: xy[n][1], z: xy[n][2] ?? 0, life, cfg });
      });
    });
    this.events.sort((a, b) => a.t - b.t);
    this.times = Float64Array.from(this.events, (e) => e.t);
    this.maxLife = Math.max(...this.events.map((e) => e.life), 0);
  }

  countUpTo(t) {
    let lo = 0;
    let hi = this.times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // dots visible at t, oldest first (newest drawn on top)
  active(t, capacity) {
    const out = [];
    for (let i = this.countUpTo(t) - 1; i >= 0 && this.events[i].t > t - this.maxLife && out.length < capacity; i--) {
      const e = this.events[i];
      const age = t - e.t;
      if (age <= e.life) {
        out.push({ ...e, age, env: dotEnvelope(age, this.attack, e.cfg.tau, e.cfg.tailAmp, e.cfg.tailTau) });
      }
    }
    return out.reverse();
  }
}

// visible dots + bridges at song time t
export function layoutDots(track, p, t) {
  const dots = track.active(t, p.capacity).map((d) => {
    const s = Math.min(d.strength, 1.5);
    const pop = 1 + p.pop * Math.exp(-d.age / p.popTau); // percussive overshoot at the hit
    return {
      piece: d.piece, n: d.n, t: d.t, x: d.x, y: d.y, z: d.z, color: d.cfg.color,
      size: d.cfg.size * (0.6 + 0.4 * s) * pop,
      alpha: d.env * Math.min(1, 0.35 + 0.65 * s),
    };
  });
  // bridges between consecutive hits of the same piece that are close in time
  const last = new Map();
  const bridges = [];
  for (const d of dots) {
    const prev = last.get(d.piece);
    if (prev && prev.n === d.n - 1 && d.t - prev.t <= p.bridgeGap) {
      for (let k = 1; k <= p.bridges; k++) {
        const f = k / (p.bridges + 1);
        bridges.push({
          x: prev.x + (d.x - prev.x) * f, y: prev.y + (d.y - prev.y) * f, z: prev.z + (d.z - prev.z) * f, color: d.color,
          size: Math.min(prev.size, d.size) * p.bridgeSize,
          alpha: Math.min(prev.alpha, d.alpha) * p.bridgeAlpha,
        });
      }
    }
    last.set(d.piece, d);
  }
  return bridges.concat(dots); // dots drawn last, on top
}


const VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0); // screen space (NDC), independent of the camera
  gl_PointSize = aSize * uPixelRatio;
  vColor = aColor;
  vAlpha = aAlpha;
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float disc = 1.0 - smoothstep(0.55, 0.75, d);   // solid dot
  float glow = (1.0 - d) * (1.0 - d) * 0.35;      // soft halo
  gl_FragColor = vec4(vColor * vAlpha * (disc + glow), 1.0);
}
`;

export class DrumDots {
  constructor(track, params) {
    this.track = track;
    this.params = params;
    const cap = params.capacity * (1 + params.bridges);
    this.cap = cap;
    this.pos = new Float32Array(cap * 3);
    this.color = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.alpha = new Float32Array(cap);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    this.geometry = geo;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) } },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  update(t) {
    const all = layoutDots(this.track, this.params, t).slice(-this.cap);
    all.forEach((d, i) => {
      this.pos.set([d.x, d.y, 0], i * 3);
      this.color.set(d.color, i * 3);
      this.size[i] = d.size;
      this.alpha[i] = d.alpha;
    });
    this.geometry.setDrawRange(0, all.length);
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) this.geometry.attributes[name].needsUpdate = true;
    return all;
  }
}
