// TSL uniforms and helpers of the piano ring particles, shared by the simulation and the
// render-data kernel: hammer envelope, ring geometry, circle-of-fifths sectors.

import { Fn, Loop, cos, exp, float, floor, int, select, sin, uniform, uniformArray, vec2, vec3 } from 'three/tsl';

export const MAX_NOTES = 16;
const TAU = 2 * Math.PI;
const SECTOR = TAU / 12;

// uniforms of the piano rings; per-frame values come from frameState.computePiano
export function createUniforms(params) {
  return {
    time: uniform(0),
    discRadii: uniformArray(params.discRadii, 'float'),
    discWidth: uniform(params.discWidth),
    discThickness: uniform(params.discThickness),
    discTilt: uniform(params.discTilt),
    discLift: uniform(params.discLift), // ring centre height (garden: rings float above the record)
    discSpin: uniform(params.discSpin),
    sectorOffset: uniform(0),
    tonalAngle: uniform(0),
    tonalMag: uniform(0),
    pointerLift: uniform(params.pointerLift),
    pointerWidth: uniform(params.pointerWidth),
    noteT: uniformArray(new Array(MAX_NOTES).fill(-1e4), 'float'),
    noteVel: uniformArray(new Array(MAX_NOTES).fill(0), 'float'),
    noteGlow: uniformArray(new Array(MAX_NOTES).fill(0), 'float'), // the velocities as brightness (the brightness curve)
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
  // hammer pulse envelope: linear attack, exponential decay (course 4.3)
  const pianoEnv = (dt) => select(dt.lessThan(0), float(0),
    select(dt.lessThan(U.pianoAttack), dt.div(U.pianoAttack), exp(dt.sub(U.pianoAttack).negate().div(U.pianoTau))));

  // signed shortest angular difference a - b in (-pi, pi]
  const angDiff = (a, b) => fmod(a.sub(b).add(0.5 * TAU), float(TAU)).sub(0.5 * TAU);

  // particle's current angle: particles drift, sectors stay fixed
  const discAngle = (b4) => b4.x.add(U.discSpin.mul(U.time).mul(b4.y.mul(0.15).add(1)));

  // continuous circle-of-fifths coordinate (0..12) at a ring angle
  const fifthsCoord = (angle) => fmod(angle.sub(U.sectorOffset).div(SECTOR), float(12));

  const discNormal = () => vec3(0, cos(U.discTilt), sin(U.discTilt));

  const tiltDisc = (p) => {
    const c = cos(U.discTilt);
    const s = sin(U.discTilt);
    return vec3(p.x, c.mul(p.y).sub(s.mul(p.z)), s.mul(p.y).add(c.mul(p.z)));
  };

  // sum over recent notes of the hammer pulse weight on a particle (sector + ring proximity)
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

  // the same sum twice in one pass: x with the velocities (the hammer's push, the particles' size), y with
  // the velocities through the brightness curve (their brightness)
  const hammerLight = Fn(([angle, ring]) => {
    const sum = vec2(0).toVar('hammerLight');
    Loop(MAX_NOTES, ({ i }) => {
      const centre = U.sectorOffset.add(U.noteSector.element(i).mul(SECTOR));
      const d = angDiff(angle, centre).div(U.hammerWidth);
      const ringMatch = select(ring.sub(U.noteRing.element(i)).abs().lessThan(0.5), float(1), float(0.12));
      const w = exp(d.mul(d).negate()).mul(ringMatch).mul(pianoEnv(U.time.sub(U.noteT.element(i))));
      sum.addAssign(vec2(w.mul(U.noteVel.element(i)), w.mul(U.noteGlow.element(i))));
    });
    return sum;
  });

  // rest position on its ring (b4 = layout: angle, ring, radial jitter, height jitter), with the
  // bump of the tonal direction
  const ringPosition = Fn(([b4]) => {
    const a = discAngle(b4);
    const r = U.discRadii.element(int(b4.y.add(0.5))).add(b4.z.mul(U.discWidth));
    const d = angDiff(a, U.tonalAngle).div(U.pointerWidth);
    const h = b4.w.mul(U.discThickness).add(U.pointerLift.mul(U.tonalMag).mul(exp(d.mul(d).negate())));
    return tiltDisc(vec3(r.mul(cos(a)), h, r.mul(sin(a)))).add(vec3(0, U.discLift, 0));
  });

  return { angDiff, discAngle, fifthsCoord, discNormal, hammerSum, hammerLight, ringPosition };
}

// copy one frame's piano values (frameState.computePiano) into the uniforms
export function applyPianoUniforms(U, pf) {
  U.sectorOffset.value = pf.sectorOffset;
  U.tonalAngle.value = pf.tonalAngle;
  U.tonalMag.value = pf.tonalMag;
  for (let i = 0; i < MAX_NOTES; i++) {
    U.noteT.array[i] = pf.notes.t[i];
    U.noteVel.array[i] = pf.notes.vel[i];
    U.noteGlow.array[i] = pf.notes.glow[i];
    U.noteSector.array[i] = pf.notes.sector[i];
    U.noteRing.array[i] = pf.notes.ring[i];
  }
}
