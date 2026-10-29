// WebGPU / TSL port of src/sim/ParticleSim.js + the per-particle part of
// src/render/ParticleView.js.
//   pos = home(stemRole, t) + offset
//   offset'' = F(t) - k * offset - c * offset'       (explicit Euler, as in WebGL2)
// simKernel advances offset/velocity; renderKernel writes each particle's final
// position, sprite size and colour into storage buffers read by ParticleViewGPU.

import {
  Fn, If, Return, cos, cross, dot, float, floor, instanceIndex, instancedArray, int, min, mix, normalize, sign, sin,
  smoothstep, uniform, uniformArray, vec3, vec4,
} from 'three/tsl';
import { ROLE_CORE, ROLE_DISC, THREE, fmod, shaderLib } from './tslCommon.js';

const MAX_STEMS = 8;

export class ParticleSimGPU {
  constructor(renderer, layout, params, U, stems) {
    const size = params.texSize;
    this.count = size * size;
    this.renderer = renderer;
    this.U = U;
    const n = this.count;
    const lib = shaderLib(U);

    this.attrib = instancedArray(layout.attrib, 'vec4');
    this.base = instancedArray(layout.base, 'vec4');
    this.offset = instancedArray(n, 'vec4');
    this.velocity = instancedArray(n, 'vec4');
    this.renderPos = instancedArray(n, 'vec4'); // xyz = world position, w = sprite size
    this.renderCol = instancedArray(n, 'vec4'); // rgb = colour x brightness

    const s = params.spring;
    this.dt = uniform(0);
    const springCore = uniform(new THREE.Vector2(s.core.k, s.core.c));
    const springDisc = uniform(new THREE.Vector2(s.disc.k, s.disc.c));
    const hammerKick = uniform(params.hammerKick);
    const coreKick = uniform(params.coreKick);
    const couple = uniform(params.coupleDrumsToCore);

    this.simKernel = Fn(() => {
      const attr = this.attrib.element(instanceIndex);
      const b4 = this.base.element(instanceIndex);
      const o = this.offset.element(instanceIndex).xyz.toVar();
      const v = this.velocity.element(instanceIndex).xyz.toVar();
      const role = int(attr.x.add(0.5));
      const dir = normalize(b4.xyz.add(1e-5)).toVar();
      const F = float(0).toVar();
      const kc = vec3(0, 1, 0).toVar(); // (k, c)
      If(role.equal(int(ROLE_DISC)), () => {
        // hammer pulses push the struck sector out of the disc plane
        kc.xy.assign(springDisc);
        F.assign(lib.hammerSum(lib.discAngle(b4), b4.y).mul(hammerKick));
        dir.assign(lib.discNormal());
      }).ElseIf(role.equal(int(ROLE_CORE)), () => {
        // coupling W[drums][bass]: kicks push the core outwards; outer core particles move more
        kc.xy.assign(springCore);
        F.assign(couple.mul(coreKick).mul(lib.kickSum()).mul(b4.xyz.length()));
      });
      const acc = dir.mul(F).sub(o.mul(kc.x)).sub(v.mul(kc.y));
      this.offset.element(instanceIndex).assign(vec4(o.add(v.mul(this.dt)), 0));
      this.velocity.element(instanceIndex).assign(vec4(v.add(acc.mul(this.dt)), 0));
    })().compute(n).setName('offsetSim');

    this.resetKernel = Fn(() => {
      this.offset.element(instanceIndex).assign(vec4(0));
      this.velocity.element(instanceIndex).assign(vec4(0));
    })().compute(n).setName('offsetReset');

    // ---- per-particle render data (same formulas as the WebGL2 vertex shader) ----
    const colors = new Array(MAX_STEMS).fill(null).map(() => new THREE.Vector3(1, 1, 1));
    stems.forEach((st, i) => colors[i].fromArray(params.colors[st.id] ?? [1, 1, 1]));
    this.view = {
      stemEnabled: uniformArray(new Array(MAX_STEMS).fill(0), 'float'),
      stemColor: uniformArray(colors, 'vec3'),
      pianoAct: uniformArray(new Array(36).fill(0), 'float'),
      pianoLevel: uniform(0),
      coreLevel: uniform(0),
      coreEnv: uniform(0),
      coreHue: uniform(0),
      sizeK: uniform(0.01), // world sprite size per unit `size` (matches the old point-size formula)
    };
    const V = this.view;

    const hueShift = (c, a) => {
      // rotate around the grey axis
      const k = vec3(0.57735);
      const ca = cos(a);
      return c.mul(ca).add(cross(k, c).mul(sin(a))).add(k.mul(dot(k, c)).mul(ca.oneMinus()));
    };

    this.renderKernel = Fn(() => {
      const attr = this.attrib.element(instanceIndex);
      const b4 = this.base.element(instanceIndex);
      const role = int(attr.x.add(0.5));
      const stem = int(attr.y.add(0.5));
      const seed = attr.z;
      If(V.stemEnabled.element(stem).lessThan(0.5), () => {
        this.renderPos.element(instanceIndex).assign(vec4(0, 0, 0, 0));
        Return();
      });
      const pos = lib.homePosition(role, b4, seed).add(this.offset.element(instanceIndex).xyz);
      const bright = float(0).toVar();
      const size = float(1).toVar();
      const color = V.stemColor.element(stem).toVar();
      If(role.equal(int(ROLE_DISC)), () => {
        // sector brightness: own sector vs nearest neighbour, border softness from |T|
        const a = lib.discAngle(b4);
        const x = lib.fifthsCoord(a);
        const k = floor(x.add(0.5));
        const f = x.sub(k);
        const soft = mix(float(0.45), float(0.05), U.tonalMag);
        const own = float(1).sub(smoothstep(float(0.5).sub(soft), 0.5, f.abs()).mul(0.5));
        const ring = int(b4.y.add(0.5));
        const actOwn = V.pianoAct.element(ring.mul(12).add(int(fmod(k, float(12)))));
        const actNb = V.pianoAct.element(ring.mul(12).add(int(fmod(k.add(sign(f)), float(12)))));
        const act = own.mul(actOwn).add(own.oneMinus().mul(actNb));
        const hammer = lib.hammerSum(a, b4.y);
        const d = lib.angDiff(a, U.tonalAngle).div(U.pointerWidth);
        const pointer = U.tonalMag.mul(d.mul(d).negate().exp());
        bright.assign(float(0.03).add(V.pianoLevel.mul(0.04)).add(act.mul(1.1)).add(min(hammer, 1.5).mul(1.2)).add(pointer.mul(0.25)));
        size.assign(float(0.6).add(act.mul(0.7)).add(min(hammer, 1.0).mul(0.6)));
        // note: TSL's method form t.mix(a, b) means mix(a, b, t), so use the function form
        color.assign(mix(color, vec3(1.0, 0.95, 0.85), min(hammer, 1.0).mul(0.5)));
      }).ElseIf(role.equal(int(ROLE_CORE)), () => {
        const r = b4.xyz.length();
        bright.assign(float(0.1).add(V.coreLevel.mul(0.8).mul(r.mul(0.6).oneMinus())).add(V.coreEnv.mul(0.35)));
        color.assign(hueShift(color, V.coreHue));
        size.assign(float(0.8).add(V.coreLevel.mul(0.6)));
      });
      this.renderPos.element(instanceIndex).assign(vec4(pos, size.mul(V.sizeK)));
      this.renderCol.element(instanceIndex).assign(vec4(color.mul(bright), 1));
    })().compute(n).setName('particleRenderData');

    this.stems = stems;
  }

  setEnabled(stemId, on) {
    const i = this.stems.findIndex((s) => s.id === stemId);
    if (i >= 0) this.view.stemEnabled.array[i] = on ? 1 : 0;
  }

  isEnabled(stemId) {
    const i = this.stems.findIndex((s) => s.id === stemId);
    return i >= 0 && this.view.stemEnabled.array[i] > 0.5;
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

  // max |offset| and |velocity| over all particles (for automated checks)
  async readMax() {
    const res = {};
    for (const [k, buf] of [['offset', this.offset], ['velocity', this.velocity]]) {
      const a = new Float32Array(await this.renderer.getArrayBufferAsync(buf.value));
      let m = 0;
      for (let i = 0; i < a.length; i += 4) m = Math.max(m, Math.hypot(a[i], a[i + 1], a[i + 2]));
      res[k] = m;
    }
    return res;
  }
}

