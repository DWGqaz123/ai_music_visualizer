// GPGPU spring-damper simulation of the particle offsets.
//   pos = home(stemRole, t) + offset
//   offset'' = F(t) - k * offset - c * offset'
// home(t) is evaluated analytically in the render shader; only offset and
// velocity are integrated here. Forces are functions of t (recent events),
// so seeking just clears offset/velocity.

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { COMMON, SIMPLEX } from './glsl.js';

const VELOCITY_SHADER = /* glsl */ `
uniform sampler2D tAttrib;
uniform sampler2D tBase;
uniform float uDt;
uniform vec2 uSpringCore;    // (k, c)
uniform vec2 uSpringDisc;
uniform float uHammerKick;
uniform float uCoreKick;
uniform float uCoupleDrumsToCore;
${SIMPLEX}
${COMMON}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 attr = texture2D(tAttrib, uv);
  vec4 b4 = texture2D(tBase, uv);
  vec3 base = b4.xyz;
  vec3 o = texture2D(texOffset, uv).xyz;
  vec3 v = texture2D(texVelocity, uv).xyz;
  int role = int(attr.r + 0.5);
  float seed = attr.b;
  vec3 dir = normalize(base + vec3(1e-5));

  float F = 0.0;
  vec2 kc = vec2(0.0, 1.0);
  if (role == ROLE_DISC) {
    // hammer pulses push the struck sector out of the disc plane
    kc = uSpringDisc;
    float a = discAngle(b4);
    for (int i = 0; i < MAX_NOTES; i++) F += hammerAt(a, b4.y, i);
    F *= uHammerKick;
    dir = discNormal();
  } else if (role == ROLE_CORE) {
    // coupling W[drums][bass]: kicks push the core outwards
    kc = uSpringCore;
    for (int i = 0; i < MAX_EVENTS; i++) {
      F += uCoupleDrumsToCore * uCoreKick * uEvLow[i] * eventEnv(uTime - uEvT[i]);
    }
    F *= length(base); // outer core particles move more
  }
  vec3 acc = dir * F - kc.x * o - kc.y * v;
  gl_FragColor = vec4(v + acc * uDt, 1.0);
}
`;

const OFFSET_SHADER = /* glsl */ `
uniform float uDt;
void main() {
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec3 o = texture2D(texOffset, uv).xyz;
  vec3 v = texture2D(texVelocity, uv).xyz;
  gl_FragColor = vec4(o + v * uDt, 1.0);
}
`;

export function dataTexture(data, size) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  return tex;
}

export class ParticleSim {
  constructor(renderer, layout, params, sharedUniforms) {
    const size = params.texSize;
    this.size = size;
    this.params = params;
    this.renderer = renderer;
    this.gpu = new GPUComputationRenderer(size, size, renderer);
    this.attribTex = dataTexture(layout.attrib, size);
    this.baseTex = dataTexture(layout.base, size);

    const zero = this.gpu.createTexture(); // all zeros
    this.zero = zero;
    this.velVar = this.gpu.addVariable('texVelocity', VELOCITY_SHADER, zero);
    this.offVar = this.gpu.addVariable('texOffset', OFFSET_SHADER, zero);
    this.gpu.setVariableDependencies(this.velVar, [this.velVar, this.offVar]);
    this.gpu.setVariableDependencies(this.offVar, [this.velVar, this.offVar]);

    const s = params.spring;
    Object.assign(this.velVar.material.uniforms, sharedUniforms, {
      tAttrib: { value: this.attribTex },
      tBase: { value: this.baseTex },
      uDt: { value: 0 },
      uSpringCore: { value: new THREE.Vector2(s.core.k, s.core.c) },
      uSpringDisc: { value: new THREE.Vector2(s.disc.k, s.disc.c) },
      uHammerKick: { value: params.hammerKick },
      uCoreKick: { value: params.coreKick },
      uCoupleDrumsToCore: { value: params.coupleDrumsToCore },
    });
    this.offVar.material.uniforms.uDt = { value: 0 };

    const err = this.gpu.init();
    if (err) throw new Error(err);
  }

  get offsetTexture() {
    return this.gpu.getCurrentRenderTarget(this.offVar).texture;
  }

  // advance song time t0 -> t1 in substeps no larger than maxStep; forces are
  // evaluated at each substep's time, and uTime is left at t1 for rendering
  step(t0, t1, maxStep = 1 / 120) {
    const dt = t1 - t0;
    if (dt <= 0) return;
    const n = Math.ceil(dt / maxStep);
    const h = dt / n;
    const uTime = this.velVar.material.uniforms.uTime;
    this.velVar.material.uniforms.uDt.value = h;
    this.offVar.material.uniforms.uDt.value = h;
    for (let i = 1; i <= n; i++) {
      uTime.value = t0 + h * i;
      this.gpu.compute();
    }
  }

  reset() {
    for (const v of [this.velVar, this.offVar]) {
      for (const rt of v.renderTargets) this.gpu.renderTexture(this.zero, rt);
    }
  }

  // max |offset| and |velocity| over all particles (for automated checks)
  async readMax() {
    const n = this.size;
    const buf = new Float32Array(n * n * 4);
    const res = {};
    for (const [k, v] of [['offset', this.offVar], ['velocity', this.velVar]]) {
      this.renderer.readRenderTargetPixels(this.gpu.getCurrentRenderTarget(v), 0, 0, n, n, buf);
      let m = 0;
      for (let i = 0; i < buf.length; i += 4) m = Math.max(m, Math.hypot(buf[i], buf[i + 1], buf[i + 2]));
      res[k] = m;
    }
    return res;
  }
}
