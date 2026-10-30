// WebGPU / TSL port of src/sim/glsl.js: uniforms shared by the simulation and
// the render-data kernel, event / piano envelopes, the piano disc helpers and
// the per-role home position home(t). Same maths as the GLSL version so the
// WebGPU picture matches the WebGL2 baseline.

import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, cos, exp, float, floor, int, max, select, sin, uniform, uniformArray, vec3, wgslFn,
} from 'three/tsl';

export const MAX_EVENTS = 8;
export const MAX_NOTES = 16;
export const ROLE_CORE = 0;
export const ROLE_DISC = 2;
const TAU = 2 * Math.PI;
const SECTOR = TAU / 12;

// 3D simplex noise — Ian McEwan, Stefan Gustavson (Ashima Arts), MIT License,
// https://github.com/stegu/webgl-noise — translated from GLSL to WGSL unchanged.
const snoise = wgslFn(`
fn snoise(v: vec3<f32>) -> f32 {
  let C = vec2<f32>(1.0 / 6.0, 1.0 / 3.0);
  let D = vec4<f32>(0.0, 0.5, 1.0, 2.0);
  var i = floor(v + dot(v, C.yyy));
  let x0 = v - i + dot(i, C.xxx);
  let g = step(x0.yzx, x0.xyz);
  let l = vec3<f32>(1.0) - g;
  let i1 = min(g.xyz, l.zxy);
  let i2 = max(g.xyz, l.zxy);
  let x1 = x0 - i1 + C.xxx;
  let x2 = x0 - i2 + C.yyy;
  let x3 = x0 - D.yyy;
  i = i - floor(i * (1.0 / 289.0)) * 289.0;
  var p = i.z + vec4<f32>(0.0, i1.z, i2.z, 1.0);
  p = (((p * 34.0) + 10.0) * p); p = p - floor(p * (1.0 / 289.0)) * 289.0;
  p = p + i.y + vec4<f32>(0.0, i1.y, i2.y, 1.0);
  p = (((p * 34.0) + 10.0) * p); p = p - floor(p * (1.0 / 289.0)) * 289.0;
  p = p + i.x + vec4<f32>(0.0, i1.x, i2.x, 1.0);
  p = (((p * 34.0) + 10.0) * p); p = p - floor(p * (1.0 / 289.0)) * 289.0;
  let n_ = 0.142857142857;
  let ns = n_ * D.wyz - D.xzx;
  let j = p - 49.0 * floor(p * ns.z * ns.z);
  let x_ = floor(j * ns.z);
  let y_ = floor(j - 7.0 * x_);
  let x = x_ * ns.x + ns.yyyy;
  let y = y_ * ns.x + ns.yyyy;
  let h = vec4<f32>(1.0) - abs(x) - abs(y);
  let b0 = vec4<f32>(x.xy, y.xy);
  let b1 = vec4<f32>(x.zw, y.zw);
  let s0 = floor(b0) * 2.0 + 1.0;
  let s1 = floor(b1) * 2.0 + 1.0;
  let sh = -step(h, vec4<f32>(0.0));
  let a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  let a1 = b1.xzyw + s1.xzyw * sh.zzww;
  var p0 = vec3<f32>(a0.xy, h.x);
  var p1 = vec3<f32>(a0.zw, h.y);
  var p2 = vec3<f32>(a1.xy, h.z);
  var p3 = vec3<f32>(a1.zw, h.w);
  let norm = 1.79284291400159 - 0.85373472095314 * vec4<f32>(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3));
  p0 = p0 * norm.x; p1 = p1 * norm.y; p2 = p2 * norm.z; p3 = p3 * norm.w;
  var m = max(vec4<f32>(0.5) - vec4<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f32>(0.0));
  m = m * m;
  return 105.0 * dot(m * m, vec4<f32>(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`);

// curl of a 3-component noise potential (finite differences) -> divergence-free flow
const curlNoise = wgslFn(`
fn curlNoise(p: vec3<f32>) -> vec3<f32> {
  let e = 0.1;
  let dx = vec3<f32>(e, 0.0, 0.0);
  let dy = vec3<f32>(0.0, e, 0.0);
  let dz = vec3<f32>(0.0, 0.0, e);
  let o2 = vec3<f32>(31.4, 17.2, 5.9);
  let o3 = vec3<f32>(-11.7, 43.1, 23.3);
  let a_y = snoise(p + dy) - snoise(p - dy);
  let a_z = snoise(p + dz) - snoise(p - dz);
  let b_x = snoise(p + o2 + dx) - snoise(p + o2 - dx);
  let b_z = snoise(p + o2 + dz) - snoise(p + o2 - dz);
  let c_x = snoise(p + o3 + dx) - snoise(p + o3 - dx);
  let c_y = snoise(p + o3 + dy) - snoise(p + o3 - dy);
  return vec3<f32>(c_y - b_z, a_z - c_x, b_x - a_y) / (2.0 * e);
}
`, [snoise]);

// all uniforms shared by sim and render kernels; values are set from frameState each frame
export function createUniforms(params) {
  return {
    time: uniform(0),
    // kick events (drums -> core coupling)
    evT: uniformArray(new Array(MAX_EVENTS).fill(-1e4), 'float'),
    evLow: uniformArray(new Array(MAX_EVENTS).fill(0), 'float'),
    attack: uniform(params.drumAttack),
    tau: uniform(params.drumTau),
    // bass core
    coreRadius: uniform(params.coreRadius),
    coreScale: uniform(1),
    flowAmp: uniform(params.flowAmp),
    flowFreq: uniform(params.flowFreq),
    flowSpeed: uniform(params.flowSpeed),
    coreLift: uniform(0),
    // piano disc
    discRadii: uniformArray(params.discRadii, 'float'),
    discWidth: uniform(params.discWidth),
    discThickness: uniform(params.discThickness),
    discTilt: uniform(params.discTilt),
    discLift: uniform(params.discLift ?? 0), // disc centre height (garden: rings float above the record)
    discSpin: uniform(params.discSpin),
    sectorOffset: uniform(0),
    tonalAngle: uniform(0),
    tonalMag: uniform(0),
    pointerLift: uniform(params.pointerLift),
    pointerWidth: uniform(params.pointerWidth),
    noteT: uniformArray(new Array(MAX_NOTES).fill(-1e4), 'float'),
    noteVel: uniformArray(new Array(MAX_NOTES).fill(0), 'float'),
    noteSector: uniformArray(new Array(MAX_NOTES).fill(0), 'float'),
    noteRing: uniformArray(new Array(MAX_NOTES).fill(0), 'float'),
    pianoAttack: uniform(params.pianoAttack),
    pianoTau: uniform(params.pianoTau),
    hammerWidth: uniform(params.hammerWidth),
  };
}

// floored modulo (GLSL mod semantics; WGSL % truncates)
export const fmod = (x, y) => x.sub(y.mul(floor(x.div(y))));

export function shaderLib(U) {
  // visual event envelope: linear attack, exponential decay (course 4.3)
  const eventEnv = (dt) => select(dt.lessThan(0), float(0),
    select(dt.lessThan(U.attack), dt.div(U.attack), exp(dt.sub(U.attack).negate().div(U.tau))));

  const pianoEnv = (dt) => select(dt.lessThan(0), float(0),
    select(dt.lessThan(U.pianoAttack), dt.div(U.pianoAttack), exp(dt.sub(U.pianoAttack).negate().div(U.pianoTau))));

  // signed shortest angular difference a - b in (-pi, pi]
  const angDiff = (a, b) => fmod(a.sub(b).add(0.5 * TAU), float(TAU)).sub(0.5 * TAU);

  // disc particle's current angle: particles drift, sectors stay fixed
  const discAngle = (b4) => b4.x.add(U.discSpin.mul(U.time).mul(b4.y.mul(0.15).add(1)));

  // continuous circle-of-fifths coordinate (0..12) at a disc angle
  const fifthsCoord = (angle) => fmod(angle.sub(U.sectorOffset).div(SECTOR), float(12));

  const discNormal = () => vec3(0, cos(U.discTilt), sin(U.discTilt));

  const tiltDisc = (p) => {
    const c = cos(U.discTilt);
    const s = sin(U.discTilt);
    return vec3(p.x, c.mul(p.y).sub(s.mul(p.z)), s.mul(p.y).add(c.mul(p.z)));
  };

  // sum over recent notes of the hammer pulse weight on a disc particle (sector + ring proximity)
  const hammerSum = Fn(([angle, ring]) => {
    const sum = float(0).toVar('hammerSum');
    Loop(MAX_NOTES, ({ i }) => {
      const centre = U.sectorOffset.add(U.noteSector.element(i).mul(SECTOR));
      const d = angDiff(angle, centre).div(U.hammerWidth);
      const ringMatch = select(ring.sub(U.noteRing.element(i)).abs().lessThan(0.5), float(1), float(0.12));
      sum.addAssign(exp(d.mul(d).negate()).mul(ringMatch).mul(pianoEnv(U.time.sub(U.noteT.element(i)))).mul(U.noteVel.element(i)));
    });
    return sum;
  });

  const kickSum = Fn(() => {
    const sum = float(0).toVar('kickSum');
    Loop(MAX_EVENTS, ({ i }) => {
      sum.addAssign(U.evLow.element(i).mul(eventEnv(U.time.sub(U.evT.element(i)))));
    });
    return sum;
  });

  const homePosition = Fn(([role, b4, seed]) => {
    const out = vec3(0).toVar('home');
    If(role.equal(int(ROLE_DISC)), () => {
      const a = discAngle(b4);
      const r = U.discRadii.element(int(b4.y.add(0.5))).add(b4.z.mul(U.discWidth));
      const d = angDiff(a, U.tonalAngle).div(U.pointerWidth);
      const h = b4.w.mul(U.discThickness).add(U.pointerLift.mul(U.tonalMag).mul(exp(d.mul(d).negate())));
      out.assign(tiltDisc(vec3(r.mul(cos(a)), h, r.mul(sin(a)))).add(vec3(0, U.discLift, 0)));
    }).ElseIf(role.equal(int(ROLE_CORE)), () => {
      const base = b4.xyz;
      const p = base.mul(U.coreRadius).mul(U.coreScale).toVar();
      // simplex curl peaks around |curl| ~ 10; soft-normalise to < 1 so flowAmp is a distance
      const c = curlNoise({ p: base.mul(U.flowFreq).add(vec3(0, 0, U.time.mul(U.flowSpeed))).add(seed.mul(0.01)) }).mul(0.25).toVar();
      p.addAssign(c.mul(U.flowAmp).div(c.length().add(1)));
      p.y.addAssign(U.coreLift);
      out.assign(p);
    }).Else(() => {
      out.assign(b4.xyz);
    });
    return out;
  });

  return { eventEnv, pianoEnv, angDiff, discAngle, fifthsCoord, discNormal, tiltDisc, hammerSum, kickSum, homePosition, max };
}

// copy one frame's uniform values (from frameState.computeFrame / computePiano) into the TSL uniforms
export function applyFrameUniforms(U, f, pf) {
  U.coreScale.value = f.coreScale;
  U.flowAmp.value = f.flowAmp;
  U.coreLift.value = f.coreLift;
  for (let i = 0; i < MAX_EVENTS; i++) {
    U.evT.array[i] = f.events.t[i];
    U.evLow.array[i] = f.events.low[i];
  }
  U.sectorOffset.value = pf.sectorOffset;
  U.tonalAngle.value = pf.tonalAngle;
  U.tonalMag.value = pf.tonalMag;
  for (let i = 0; i < MAX_NOTES; i++) {
    U.noteT.array[i] = pf.notes.t[i];
    U.noteVel.array[i] = pf.notes.vel[i];
    U.noteSector.array[i] = pf.notes.sector[i];
    U.noteRing.array[i] = pf.notes.ring[i];
  }
}

export { THREE };
