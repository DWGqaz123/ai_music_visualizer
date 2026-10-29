// WebGPU version of the drum dot layer. Layout logic is shared with the WebGL2
// version (DrumDotTrack / layoutDots in src/render/DrumDots.js); only the
// rendering changes: instanced quads whose vertex output is written directly in
// clip space (screen space, independent of the camera).

import * as THREE from 'three/webgpu';
import { Fn, dot, instancedBufferAttribute, positionGeometry, uniform, uv, varying, vec2, vec4, smoothstep } from 'three/tsl';
import { layoutDots } from '../render/DrumDots.js';

export class DrumDotsGPU {
  constructor(track, params) {
    this.track = track;
    this.params = params;
    const cap = params.capacity * (1 + params.bridges);
    this.cap = cap;
    this.center = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2);
    this.color = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.size = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    for (const a of [this.center, this.color, this.size, this.alpha]) a.setUsage(THREE.DynamicDrawUsage);

    this.viewport = uniform(new THREE.Vector2(window.innerWidth, window.innerHeight)); // CSS px
    const center = instancedBufferAttribute(this.center);
    const sizePx = instancedBufferAttribute(this.size);
    const material = new THREE.NodeMaterial();
    material.transparent = true;
    material.depthWrite = false;
    material.depthTest = false;
    material.blending = THREE.AdditiveBlending;
    // quad corner (+-0.5) scaled to the dot diameter in NDC
    material.vertexNode = vec4(center.add(positionGeometry.xy.mul(sizePx).mul(vec2(2).div(this.viewport))), 0, 1);
    const rgb = varying(instancedBufferAttribute(this.color));
    const alpha = varying(instancedBufferAttribute(this.alpha));
    material.colorNode = Fn(() => {
      const p = uv().sub(0.5);
      const d = dot(p, p).sqrt().mul(2);
      const disc = smoothstep(0.55, 0.75, d).oneMinus(); // solid dot
      const glow = d.oneMinus().max(0).pow(2).mul(0.35); // soft halo
      return vec4(rgb.mul(alpha).mul(disc.add(glow)).mul(d.lessThan(1).select(1, 0)), 1);
    })();

    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    window.addEventListener('resize', () => this.viewport.value.set(window.innerWidth, window.innerHeight));
  }

  get visible() {
    return this.mesh.visible;
  }

  set visible(v) {
    this.mesh.visible = v;
  }

  update(t) {
    const all = layoutDots(this.track, this.params, t).slice(-this.cap);
    all.forEach((d, i) => {
      this.center.array.set([d.x, d.y], i * 2);
      this.color.array.set(d.color, i * 3);
      this.size.array[i] = d.size;
      this.alpha.array[i] = d.alpha;
    });
    for (const a of [this.center, this.color, this.size, this.alpha]) a.needsUpdate = true;
    this.mesh.count = all.length;
    return all;
  }
}
