// Instanced sprites for all particles; position, size and colour come from the
// render-data buffers written by ParticleSimGPU.renderKernel. Same soft round
// shape and additive blending as the WebGL2 point sprites.

import * as THREE from 'three/webgpu';
import { Fn, dot, instanceIndex, uniform, uv, varying, vec4 } from 'three/tsl';

export class ParticleViewGPU {
  constructor(sim, params) {
    const exposure = uniform(params.exposure);
    const material = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    material.positionNode = sim.renderPos.element(instanceIndex).xyz;
    material.scaleNode = sim.renderPos.element(instanceIndex).w;
    const rgb = varying(sim.renderCol.element(instanceIndex).xyz); // computed per instance in the vertex stage
    material.colorNode = Fn(() => {
      const d = uv().sub(0.5);
      const r2 = dot(d, d).mul(4);
      const a = r2.oneMinus().max(0);
      return vec4(rgb.mul(a.mul(a)).mul(exposure).mul(0.35), 1);
    })();
    this.sprites = new THREE.Sprite(material);
    this.sprites.count = sim.count;
    this.sprites.frustumCulled = false;
    this.material = material;
    this.exposure = exposure; // brightness, live (garden tuning panel)
  }
}
