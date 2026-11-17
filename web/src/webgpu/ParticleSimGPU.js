// Piano ring particles on the GPU (TSL compute):
//   pos = ringPosition(t) + offset
//   offset'' = F(t) - k * offset - c * offset'       (explicit Euler)
// F: hammer pulses of the transcribed notes push the struck sector out of the ring plane.
// simKernel advances offset/velocity; renderKernel writes each particle's final position, sprite size
// and colour into storage buffers read by ParticleViewGPU.

import {
  Fn, float, floor, instanceIndex, instancedArray, int, min, mix, pow, sign, smoothstep, uniform, uniformArray, vec3, vec4,
} from 'three/tsl';
import { Color } from 'three/webgpu';
import { fmod, shaderLib } from './tslCommon.js';

export class ParticleSimGPU {
  // layout: sim/layout.buildRingLayout
  constructor(renderer, layout, params, U) {
    const size = params.texSize;
    this.count = size * size;
    this.renderer = renderer;
    this.U = U;
    const n = this.count;
    const lib = shaderLib(U);

    this.base = instancedArray(layout.base, 'vec4');
    this.offset = instancedArray(n, 'vec4');
    this.velocity = instancedArray(n, 'vec4');
    this.renderPos = instancedArray(n, 'vec4'); // xyz = world position, w = sprite size
    this.renderCol = instancedArray(n, 'vec4'); // rgb = colour x brightness

    this.dt = uniform(0);
    const k = uniform(params.spring.k);
    const c = uniform(params.spring.c);
    const hammerKick = uniform(params.hammerKick);

    this.simKernel = Fn(() => {
      const b4 = this.base.element(instanceIndex);
      const o = this.offset.element(instanceIndex).xyz.toVar();
      const v = this.velocity.element(instanceIndex).xyz.toVar();
      const F = lib.hammerSum(lib.discAngle(b4), b4.y).mul(hammerKick);
      const acc = lib.discNormal().mul(F).sub(o.mul(k)).sub(v.mul(c));
      this.offset.element(instanceIndex).assign(vec4(o.add(v.mul(this.dt)), 0));
      this.velocity.element(instanceIndex).assign(vec4(v.add(acc.mul(this.dt)), 0));
    })().compute(n).setName('offsetSim');

    this.resetKernel = Fn(() => {
      this.offset.element(instanceIndex).assign(vec4(0));
      this.velocity.element(instanceIndex).assign(vec4(0));
    })().compute(n).setName('offsetReset');

    // ---- per-particle render data ----
    this.view = {
      pianoAct: uniformArray(new Array(36).fill(0), 'float'),
      pianoLevel: uniform(0), // (as brightness: through the brightness curve already)
      curve: uniform(1), // the brightness curve (garden/perceive.js), for the sector activation
      sizeK: uniform(0.01), // world sprite size per unit `size`
      pianoColor: uniform(new Color(...params.pianoColor)), // (the Colours panel)
    };
    const V = this.view;
    const baseColor = V.pianoColor;

    this.renderKernel = Fn(() => {
      const b4 = this.base.element(instanceIndex);
      const pos = lib.ringPosition(b4).add(this.offset.element(instanceIndex).xyz);
      // sector brightness: own sector vs nearest neighbour, border softness from |T|
      const a = lib.discAngle(b4);
      const x = lib.fifthsCoord(a);
      const kk = floor(x.add(0.5));
      const f = x.sub(kk);
      const soft = mix(float(0.45), float(0.05), U.tonalMag);
      const own = float(1).sub(smoothstep(float(0.5).sub(soft), 0.5, f.abs()).mul(0.5));
      const ring = int(b4.y.add(0.5));
      const actOwn = V.pianoAct.element(ring.mul(12).add(int(fmod(kk, float(12)))));
      const actNb = V.pianoAct.element(ring.mul(12).add(int(fmod(kk.add(sign(f)), float(12)))));
      const act = own.mul(actOwn).add(own.oneMinus().mul(actNb));
      const both = lib.hammerLight(a, b4.y);
      const hammer = both.x; // (the size, the whitening)
      // brightness: the activation through the brightness curve, and the hammer pulses with their velocities
      // through it (tslCommon.js)
      const actL = V.curve.equal(1).select(act, pow(act.clamp(0, 1), V.curve));
      const hammerL = both.y;
      const d = lib.angDiff(a, U.tonalAngle).div(U.pointerWidth);
      const pointer = U.tonalMag.mul(d.mul(d).negate().exp());
      const bright = float(0.03).add(V.pianoLevel.mul(0.04)).add(actL.mul(1.1)).add(min(hammerL, 1.5).mul(1.2)).add(pointer.mul(0.25));
      const sizeU = float(0.6).add(act.mul(0.7)).add(min(hammer, 1.0).mul(0.6));
      // note: TSL's method form t.mix(a, b) means mix(a, b, t), so use the function form
      const color = mix(baseColor, vec3(1.0, 0.95, 0.85), min(hammer, 1.0).mul(0.5));
      this.renderPos.element(instanceIndex).assign(vec4(pos, sizeU.mul(V.sizeK)));
      this.renderCol.element(instanceIndex).assign(vec4(color.mul(bright), 1));
    })().compute(n).setName('particleRenderData');
  }

  // advance song time t0 -> t1 in substeps no larger than maxStep; forces use each substep's time
  step(t0, t1, maxStep = 1 / 120) {
    const dt = t1 - t0;
    if (dt <= 0) return;
    const n = Math.ceil(dt / maxStep);
    const h = dt / n;
    this.dt.value = h;
    for (let i = 1; i <= n; i++) {
      this.U.time.value = t0 + h * i;
      this.renderer.compute(this.simKernel);
    }
  }

  reset() {
    this.renderer.compute(this.resetKernel);
  }

  updateRenderData() {
    this.renderer.compute(this.renderKernel);
  }
}
